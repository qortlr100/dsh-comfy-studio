/**
 * Main interactive canvas view (`cs-canvas`): pan/zoom infinite surface, SVG dependency edges,
 * single & marquee node selection, drag move + 8-handle resize (single Undo step per gesture),
 * desktop right-sidebar asset/OS-file drop, "+ 추가" menu, floating NodeEditor inspector,
 * ConfirmDialog removal, mobile single-finger touch pan / pinch zoom, and `cs_canvas_read` bridge.
 */
import type { WireState } from "@cs/api/wire";
import { CANVAS_LIMITS } from "@cs/canvas/types";
import type { RecordId } from "@cs/project/types";
import { ConfirmDialog, EmptyState, cx } from "@cs/ui-kit";
import type {} from "@cs/ui-shell/center-view";
import { CS_ASSET_DRAG_MIME } from "@cs/ui-shell/center-view";
import type { Observable, OperationInfo, ProgressMap, ProjectFeed } from "@cs/ui-shell/service";
import { Button, IconPlusOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import type {
  CSSProperties,
  DragEvent as ReactDragEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CanvasActions, NodePositionMove } from "./actions.ts";
import { AddMenu } from "./AddMenu.tsx";
import type { CanvasAgentBridge } from "./agent-bridge.ts";
import styles from "./CanvasView.module.css";
import {
  boxOf,
  buildAddMenuSections,
  buildCanvasCards,
  buildCanvasGraph,
  clampZoom,
  cubicEdgePath,
  fitViewport,
  isFinishedWithOutputs,
  settledAt,
  targetForNode,
  wheelZoomFactor,
  type AddMenuItem,
  type CanvasNodeView,
} from "./graph.ts";
import { SEEN_STORAGE_PREFIX } from "./ids.ts";
import { NodeCard } from "./NodeCard.tsx";
import { NodeEditor } from "./NodeEditor.tsx";
import { buildRerunPlan, isRerunnableOperation } from "./rerun.ts";
import { resizedBox, type EditorArea, type ResizeHandle } from "./resize.ts";
import { strings } from "./strings.ts";
import type { CanvasViewport, NodeBox, NodeSpot } from "../shared.ts";

export interface CanvasInjected {
  actions: CanvasActions;
  agentBridge: CanvasAgentBridge;
  hooks: {
    project: Observable<ProjectFeed>;
    progress: Observable<ProgressMap>;
    operations: Observable<readonly OperationInfo[]>;
  };
}

export type CanvasViewProps = PropsRuntime<"cs.center.view"> & InjectFace<CanvasInjected>;

interface ContextMenuState {
  nodeId: string;
  x: number;
  y: number;
}

interface MarqueeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const DEFAULT_VIEWPORT: CanvasViewport = { x: 40, y: 40, zoom: 1 };
const SAVE_LAYOUT_DEBOUNCE_MS = 120;
const ZOOM_STEP = 1.2;

function readSeenMap(projectId: string): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(`${SEEN_STORAGE_PREFIX}${projectId}`);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function writeSeenMap(projectId: string, map: Readonly<Record<string, string>>): void {
  try {
    window.localStorage.setItem(`${SEEN_STORAGE_PREFIX}${projectId}`, JSON.stringify(map));
  } catch {
    // Best-effort local storage persistence only.
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function zoomAtCenter(current: CanvasViewport, nextZoom: number, area: EditorArea): CanvasViewport {
  const clamped = clampZoom(nextZoom);
  const cxPoint = area.width > 0 ? area.width / 2 : 300;
  const cyPoint = area.height > 0 ? area.height / 2 : 200;
  const x = Math.round(cxPoint - ((cxPoint - current.x) / current.zoom) * clamped);
  const y = Math.round(cyPoint - ((cyPoint - current.y) / current.zoom) * clamped);
  return { x, y, zoom: clamped };
}

export function CanvasView(props: CanvasViewProps) {
  return <CanvasBody key={props.projectId} {...props} />;
}

function CanvasBody({
  projectId,
  request,
  actions,
  agentBridge,
  useProject,
  useProgress,
  useOperations,
}: CanvasViewProps) {
  const feed = useProject((value) => value);
  const progressMap = useProgress((value) => value);
  const operations = useOperations((value) => value);
  const state: WireState | null = feed.projectId === projectId ? feed.state : null;

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [area, setArea] = useState<EditorArea>({ width: 800, height: 600 });
  const [userViewport, setUserViewport] = useState<CanvasViewport | null>(null);
  const [loadedViewport, setLoadedViewport] = useState<CanvasViewport | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [draftBoxes, setDraftBoxes] = useState<ReadonlyMap<string, NodeBox>>(() => new Map());
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);
  const [editorNodeId, setEditorNodeId] = useState<string | null>(null);
  const [renamingNodeId, setRenamingNodeId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [confirmRemoveIds, setConfirmRemoveIds] = useState<readonly string[] | null>(null);
  const [removing, setRemoving] = useState(false);
  const [dropHover, setDropHover] = useState(false);
  const [seenMap, setSeenMap] = useState<Record<string, string>>(() => readSeenMap(projectId));
  const [handledReqSeq, setHandledReqSeq] = useState<number | null>(null);

  // Measure surface area continuously so fit/zoom/editor clamping always use live pixels.
  useEffect(() => {
    const el = surfaceRef.current;
    if (el === null) return undefined;
    const measure = (): void => {
      setArea({ width: el.clientWidth, height: el.clientHeight });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const graph = useMemo(
    () => (state === null ? null : buildCanvasGraph(state, operations)),
    [state, operations],
  );

  const addMenuSections = useMemo(
    () => (state === null || graph === null ? [] : buildAddMenuSections(state, graph)),
    [state, graph],
  );

  // Derive active viewport cleanly without effects triggering extra renders.
  const viewport = useMemo(() => {
    if (userViewport !== null) return userViewport;
    if (loadedViewport !== null) return loadedViewport;
    if (graph !== null && graph.nodes.length > 0 && area.width > 0 && area.height > 0) {
      return fitViewport(graph.nodes.map(boxOf), area);
    }
    return DEFAULT_VIEWPORT;
  }, [userViewport, loadedViewport, graph, area]);

  // Load persisted viewport for `projectId` on open.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const saved = await actions.loadLayout(projectId);
      if (!cancelled && saved !== null) {
        setLoadedViewport(saved);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, actions]);

  // Debounced background save of user pan/zoom state.
  const latestViewportRef = useRef(viewport);
  const graphRef = useRef(graph);
  const boxFor = useCallback(
    (node: CanvasNodeView): NodeBox => draftBoxes.get(node.id) ?? boxOf(node),
    [draftBoxes],
  );
  const boxForRef = useRef(boxFor);

  useEffect(() => {
    latestViewportRef.current = viewport;
    graphRef.current = graph;
    boxForRef.current = boxFor;
  }, [viewport, graph, boxFor]);

  const saveTimerRef = useRef<number | null>(null);

  const commitViewportChange = useCallback(
    (updater: (prev: CanvasViewport) => CanvasViewport) => {
      const next = updater(latestViewportRef.current);
      latestViewportRef.current = next;
      setUserViewport(next);
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void actions.saveLayout(projectId, next);
      }, SAVE_LAYOUT_DEBOUNCE_MS);
    },
    [actions, projectId],
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        void actions.saveLayout(projectId, latestViewportRef.current);
      }
    };
  }, [actions, projectId]);

  // Answer host `cs_canvas_read` queries while this CanvasView is open.
  useEffect(() => {
    return agentBridge.setProvider(() => {
      const currentGraph = graphRef.current;
      return {
        projectId,
        viewport: latestViewportRef.current,
        cards:
          currentGraph === null
            ? []
            : buildCanvasCards(currentGraph.nodes, (n) => boxForRef.current(n)),
      };
    });
  }, [agentBridge, projectId]);

  // Handle one-shot focus requests from chat cards / history / cross-view jumps.
  if (
    request !== null &&
    request !== undefined &&
    graph !== null &&
    handledReqSeq !== request.seq
  ) {
    const rawId = request.target["nodeId"];
    if (typeof rawId !== "string" || rawId === "") {
      setHandledReqSeq(request.seq);
    } else {
      const targetNode = graph.byId.get(rawId);
      if (targetNode !== undefined) {
        setHandledReqSeq(request.seq);
        setSelectedIds(new Set([rawId]));
        const box = boxOf(targetNode);
        const focused: CanvasViewport = {
          ...viewport,
          x: Math.round(area.width / 2 - (box.x + box.width / 2) * viewport.zoom),
          y: Math.round(area.height / 2 - (box.y + box.height / 2) * viewport.zoom),
        };
        setUserViewport(focused);
      }
    }
  }

  const markNodeSeen = useCallback(
    (node: CanvasNodeView) => {
      if (!isFinishedWithOutputs(node)) return;
      const stamp = settledAt(node.record);
      setSeenMap((prev) => {
        if (prev[node.id] === stamp) return prev;
        const next = { ...prev, [node.id]: stamp };
        writeSeenMap(projectId, next);
        return next;
      });
    },
    [projectId],
  );

  const editorNode = editorNodeId === null ? null : (graph?.byId.get(editorNodeId) ?? null);
  useEffect(() => {
    if (editorNode !== null && isFinishedWithOutputs(editorNode)) {
      const stamp = settledAt(editorNode.record);
      if (seenMap[editorNode.id] !== stamp) {
        writeSeenMap(projectId, { ...seenMap, [editorNode.id]: stamp });
      }
    }
  }, [editorNode, projectId, seenMap]);

  // Non-passive wheel zoom around pointer cursor.
  useEffect(() => {
    const surface = surfaceRef.current;
    if (surface === null) return undefined;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = surface.getBoundingClientRect();
      const cxCursor = event.clientX - rect.left;
      const cyCursor = event.clientY - rect.top;
      const factor = wheelZoomFactor(event);
      commitViewportChange((prev) => {
        const nextZoom = clampZoom(prev.zoom * factor);
        return {
          zoom: nextZoom,
          x: Math.round(cxCursor - ((cxCursor - prev.x) / prev.zoom) * nextZoom),
          y: Math.round(cyCursor - ((cyCursor - prev.y) / prev.zoom) * nextZoom),
        };
      });
    };
    surface.addEventListener("wheel", onWheel, { passive: false });
    return () => surface.removeEventListener("wheel", onWheel);
  }, [commitViewportChange]);

  // Keyboard Delete/Backspace opens confirmation for selected nodes; Escape closes overlays.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setContextMenu(null);
        setAddOpen(false);
        return;
      }
      if (confirmRemoveIds !== null || renamingNodeId !== null) return;
      if (isEditableElement(event.target)) return;
      if ((event.key === "Delete" || event.key === "Backspace") && selectedIds.size > 0) {
        event.preventDefault();
        setConfirmRemoveIds([...selectedIds]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmRemoveIds, renamingNodeId, selectedIds]);

  // Dismiss context menu on outside click.
  useEffect(() => {
    if (contextMenu === null) return undefined;
    const close = (): void => setContextMenu(null);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [contextMenu]);

  // Highlight set when one or more nodes are selected (selected + transitive upstream + direct downstream).
  const activeChain = useMemo(() => {
    if (graph === null || selectedIds.size === 0) return null;
    const keep = new Set<string>(selectedIds);
    const queue = [...selectedIds];
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) break;
      for (const upstream of graph.usedNodes[current] ?? []) {
        if (!keep.has(upstream)) {
          keep.add(upstream);
          queue.push(upstream);
        }
      }
    }
    for (const edge of graph.edges) {
      if (selectedIds.has(edge.from)) {
        keep.add(edge.to);
      }
    }
    return keep;
  }, [graph, selectedIds]);

  // Track multi-touch pinch gestures alongside single-pointer background pan/marquee.
  const activeTouches = useRef(new Map<number, { x: number; y: number }>());
  const cancelSinglePanRef = useRef<(() => void) | null>(null);
  const cancelPinchRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const onTouchRelease = (ev: PointerEvent): void => {
      if (ev.pointerType !== "touch") return;
      activeTouches.current.delete(ev.pointerId);
      if (activeTouches.current.size < 2) {
        cancelPinchRef.current?.();
      }
    };
    const clearAllTouches = (): void => {
      activeTouches.current.clear();
      cancelPinchRef.current?.();
      cancelSinglePanRef.current?.();
    };
    window.addEventListener("pointerup", onTouchRelease);
    window.addEventListener("pointercancel", onTouchRelease);
    window.addEventListener("blur", clearAllTouches);
    return () => {
      window.removeEventListener("pointerup", onTouchRelease);
      window.removeEventListener("pointercancel", onTouchRelease);
      window.removeEventListener("blur", clearAllTouches);
      clearAllTouches();
    };
  }, []);

  const handleSurfacePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    setContextMenu(null);
    setAddOpen(false);
    const pointerId = event.pointerId;

    if (event.pointerType === "touch") {
      activeTouches.current.set(pointerId, { x: event.clientX, y: event.clientY });
      if (activeTouches.current.size > 2) {
        return;
      }
      if (activeTouches.current.size === 2) {
        cancelSinglePanRef.current?.();
        cancelPinchRef.current?.();
        const pts = [...activeTouches.current.values()];
        const a = pts[0];
        const b = pts[1];
        if (a === undefined || b === undefined) return;
        let prevDist = Math.hypot(b.x - a.x, b.y - a.y);
        let prevMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };

        const onPinchMove = (ev: PointerEvent): void => {
          if (!activeTouches.current.has(ev.pointerId)) return;
          activeTouches.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
          const nextPts = [...activeTouches.current.values()];
          const p0 = nextPts[0];
          const p1 = nextPts[1];
          if (p0 === undefined || p1 === undefined) return;
          const dist = Math.max(10, Math.hypot(p1.x - p0.x, p1.y - p0.y));
          const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
          const surface = surfaceRef.current;
          const rect = surface?.getBoundingClientRect();
          const localX = rect === undefined ? mid.x : mid.x - rect.left;
          const localY = rect === undefined ? mid.y : mid.y - rect.top;
          const ratio = prevDist > 0 ? dist / prevDist : 1;
          const panDx = mid.x - prevMid.x;
          const panDy = mid.y - prevMid.y;
          prevDist = dist;
          prevMid = mid;
          commitViewportChange((prev) => {
            const nextZoom = clampZoom(prev.zoom * ratio);
            return {
              zoom: nextZoom,
              x: Math.round(localX - ((localX - prev.x) / prev.zoom) * nextZoom + panDx),
              y: Math.round(localY - ((localY - prev.y) / prev.zoom) * nextZoom + panDy),
            };
          });
        };
        window.addEventListener("pointermove", onPinchMove);
        cancelPinchRef.current = () => {
          window.removeEventListener("pointermove", onPinchMove);
          cancelPinchRef.current = null;
        };
        return;
      }
    }

    if (event.pointerType === "mouse" && event.button !== 0 && event.button !== 1) return;

    const surface = surfaceRef.current;
    const rect = surface?.getBoundingClientRect();
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const isMarquee = event.shiftKey && event.button === 0 && event.pointerType !== "touch";
    const startViewport = latestViewportRef.current;
    let moved = false;

    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      if (event.pointerType === "touch" && activeTouches.current.size > 1) return;
      const dx = ev.clientX - startClientX;
      const dy = ev.clientY - startClientY;
      if (Math.hypot(dx, dy) >= 3) moved = true;

      if (isMarquee && rect !== undefined) {
        const sx = startClientX - rect.left;
        const sy = startClientY - rect.top;
        const ex = ev.clientX - rect.left;
        const ey = ev.clientY - rect.top;
        setMarquee({
          x: Math.min(sx, ex),
          y: Math.min(sy, ey),
          width: Math.abs(ex - sx),
          height: Math.abs(ey - sy),
        });
      } else {
        commitViewportChange(() => ({
          ...startViewport,
          x: Math.round(startViewport.x + dx),
          y: Math.round(startViewport.y + dy),
        }));
      }
    };

    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      activeTouches.current.delete(ev.pointerId);
      cancelSinglePanRef.current?.();

      if (isMarquee && rect !== undefined) {
        const sx = startClientX - rect.left;
        const sy = startClientY - rect.top;
        const ex = ev.clientX - rect.left;
        const ey = ev.clientY - rect.top;
        const vp = latestViewportRef.current;
        const left = (Math.min(sx, ex) - vp.x) / vp.zoom;
        const top = (Math.min(sy, ey) - vp.y) / vp.zoom;
        const right = (Math.max(sx, ex) - vp.x) / vp.zoom;
        const bottom = (Math.max(sy, ey) - vp.y) / vp.zoom;
        const hits = new Set<string>();
        for (const node of graphRef.current?.nodes ?? []) {
          const b = boxForRef.current(node);
          if (b.x < right && b.x + b.width > left && b.y < bottom && b.y + b.height > top) {
            hits.add(node.id);
          }
        }
        setSelectedIds(hits);
        setMarquee(null);
        return;
      }

      if (!moved) {
        setSelectedIds(new Set());
      }
    };

    cancelSinglePanRef.current?.();
    cancelSinglePanRef.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      cancelSinglePanRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const handleStartNodeDrag = (nodeId: string, event: ReactPointerEvent<HTMLElement>): void => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.stopPropagation();
    setContextMenu(null);
    setAddOpen(false);

    if (event.shiftKey) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(nodeId)) next.delete(nodeId);
        else next.add(nodeId);
        return next;
      });
      return;
    }

    const activeSelection = selectedIds.has(nodeId) ? selectedIds : new Set([nodeId]);
    if (!selectedIds.has(nodeId)) {
      setSelectedIds(activeSelection);
    }

    const currentGraph = graphRef.current;
    if (currentGraph === null) return;
    const origins = new Map<string, NodeBox>();
    for (const id of activeSelection) {
      const node = currentGraph.byId.get(id);
      if (node !== undefined) origins.set(id, boxOf(node));
    }

    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    let latestDraft = new Map<string, NodeBox>();

    const onMove = (ev: PointerEvent): void => {
      const zoom = latestViewportRef.current.zoom;
      const dx = Math.round((ev.clientX - startX) / zoom);
      const dy = Math.round((ev.clientY - startY) / zoom);
      if (Math.abs(ev.clientX - startX) >= 3 || Math.abs(ev.clientY - startY) >= 3) {
        moved = true;
      }
      if (!moved) return;
      const nextDraft = new Map<string, NodeBox>();
      for (const [id, origin] of origins) {
        nextDraft.set(id, { ...origin, x: origin.x + dx, y: origin.y + dy });
      }
      latestDraft = nextDraft;
      setDraftBoxes(nextDraft);
    };

    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!moved || latestDraft.size === 0) {
        setDraftBoxes(new Map());
        return;
      }
      const moves: NodePositionMove[] = [];
      for (const [id, box] of latestDraft) {
        moves.push({ node: id, x: box.x, y: box.y });
      }
      void (async () => {
        try {
          await actions.moveNodes(moves, strings.intents.move);
        } finally {
          setDraftBoxes(new Map());
        }
      })();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const handleStartResize = (
    nodeId: string,
    handle: ResizeHandle,
    event: ReactPointerEvent<HTMLElement>,
  ): void => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.stopPropagation();
    const node = graphRef.current?.byId.get(nodeId);
    if (node === undefined) return;
    const origin = boxOf(node);
    const startX = event.clientX;
    const startY = event.clientY;
    let latest: NodeBox = origin;
    let changed = false;

    const onMove = (ev: PointerEvent): void => {
      const zoom = latestViewportRef.current.zoom;
      const dx = (ev.clientX - startX) / zoom;
      const dy = (ev.clientY - startY) / zoom;
      latest = resizedBox(origin, handle, dx, dy, node.sizing.minSize);
      changed =
        latest.x !== origin.x ||
        latest.y !== origin.y ||
        latest.width !== origin.width ||
        latest.height !== origin.height;
      setDraftBoxes(new Map([[nodeId, latest]]));
    };

    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!changed) {
        setDraftBoxes(new Map());
        return;
      }
      void (async () => {
        try {
          await actions.moveNodes(
            [
              {
                node: nodeId,
                x: latest.x,
                y: latest.y,
                width: latest.width,
                height: latest.height,
              },
            ],
            strings.intents.resize,
          );
        } finally {
          setDraftBoxes(new Map());
        }
      })();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const screenToCanvasSpot = (clientX: number, clientY: number): NodeSpot => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    const vp = latestViewportRef.current;
    if (rect === undefined) return { x: 40, y: 20 };
    return {
      x: Math.round((clientX - rect.left - vp.x) / vp.zoom),
      y: Math.round((clientY - rect.top - vp.y) / vp.zoom),
    };
  };

  const handleDragOver = (event: ReactDragEvent<HTMLDivElement>): void => {
    const types = Array.from(event.dataTransfer.types);
    if (types.includes(CS_ASSET_DRAG_MIME) || types.includes("Files")) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDropHover(true);
    }
  };

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDropHover(false);
    const spot = screenToCanvasSpot(event.clientX, event.clientY);
    const assetId = event.dataTransfer.getData(CS_ASSET_DRAG_MIME);
    if (assetId !== "") {
      void actions.placeAssets([assetId], spot);
      return;
    }
    if (event.dataTransfer.files.length > 0) {
      void actions.uploadFiles(Array.from(event.dataTransfer.files), spot);
    }
  };

  const handlePickAddItem = (item: AddMenuItem): void => {
    if (item.nodeId !== null && graph !== null) {
      const existing = graph.byId.get(item.nodeId);
      setSelectedIds(new Set([item.nodeId]));
      if (existing !== undefined) {
        const box = boxOf(existing);
        commitViewportChange((prev) => ({
          ...prev,
          x: Math.round(area.width / 2 - (box.x + box.width / 2) * prev.zoom),
          y: Math.round(area.height / 2 - (box.y + box.height / 2) * prev.zoom),
        }));
      }
      actions.notify(strings.notices.alreadyPlaced(item.label));
      return;
    }
    void actions.placeItem(item);
  };

  const handleConfirmRemove = (): void => {
    if (confirmRemoveIds === null || removing) return;
    setRemoving(true);
    const removingIds = [...confirmRemoveIds];
    void (async () => {
      const ok = await actions.removeNodes(removingIds);
      setRemoving(false);
      if (ok) {
        setConfirmRemoveIds(null);
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of removingIds) next.delete(id);
          return next;
        });
        if (editorNodeId !== null && removingIds.includes(editorNodeId)) {
          setEditorNodeId(null);
        }
      }
    })();
  };

  const confirmRemoveTitles = useMemo(() => {
    if (confirmRemoveIds === null || graph === null) return [];
    return confirmRemoveIds.map((id) => graph.byId.get(id)?.title ?? id);
  }, [confirmRemoveIds, graph]);

  const contextNode = contextMenu === null ? null : (graph?.byId.get(contextMenu.nodeId) ?? null);
  const contextTarget = contextNode === null ? null : targetForNode(contextNode);
  const contextRerun =
    contextNode !== null && state !== null && isRerunnableOperation(contextNode.record.operation)
      ? buildRerunPlan(contextNode.record, state)
      : null;

  const nodes = graph?.nodes ?? [];
  const edges = graph?.edges ?? [];

  const stageTransformStyle: CSSProperties = {
    transform: `translate(${String(viewport.x)}px, ${String(viewport.y)}px) scale(${String(viewport.zoom)})`,
  };

  return (
    <div className={styles.root} data-cs-canvas={projectId}>
      <div className={styles.toolbar}>
        <div className={styles.toolbarGroup}>
          <Button
            size="sm"
            variant="outline"
            icon={<IconPlusOutlineRegular size={14} />}
            data-cs-canvas-add=""
            onClick={(event) => {
              event.stopPropagation();
              setAddOpen((open) => !open);
            }}
          >
            {strings.toolbar.add}
          </Button>
        </div>

        <div className={styles.toolbarGroup} data-cs-canvas-zoom-controls="">
          <button
            type="button"
            className={styles.zoomBtn}
            aria-label={strings.toolbar.zoomOut}
            data-cs-canvas-zoom-out=""
            onClick={() =>
              commitViewportChange((prev) => zoomAtCenter(prev, prev.zoom / ZOOM_STEP, area))
            }
          >
            -
          </button>
          <button
            type="button"
            className={styles.zoomBtn}
            title={strings.toolbar.zoomReset}
            data-cs-canvas-zoom-reset=""
            onClick={() => commitViewportChange((prev) => zoomAtCenter(prev, 1, area))}
          >
            {strings.toolbar.zoomPercent(viewport.zoom)}
          </button>
          <button
            type="button"
            className={styles.zoomBtn}
            aria-label={strings.toolbar.zoomIn}
            data-cs-canvas-zoom-in=""
            onClick={() =>
              commitViewportChange((prev) => zoomAtCenter(prev, prev.zoom * ZOOM_STEP, area))
            }
          >
            +
          </button>
          <button
            type="button"
            className={styles.zoomBtn}
            data-cs-canvas-fit=""
            onClick={() => commitViewportChange(() => fitViewport(nodes.map(boxOf), area))}
          >
            {strings.toolbar.fit}
          </button>
        </div>
      </div>

      {addOpen && (
        <AddMenu
          sections={addMenuSections}
          onPickItem={handlePickAddItem}
          onUploadFiles={(files) => {
            void actions.uploadFiles(Array.from(files));
          }}
          onClose={() => setAddOpen(false)}
        />
      )}

      <div
        ref={surfaceRef}
        className={cx(styles.surface, dropHover && styles.dropActive)}
        data-cs-canvas-surface=""
        data-cs-canvas-viewport={`${String(viewport.x)},${String(viewport.y)},${String(viewport.zoom)}`}
        aria-label={strings.canvasLabel}
        onPointerDown={handleSurfacePointerDown}
        onDragOver={handleDragOver}
        onDragLeave={() => setDropHover(false)}
        onDrop={handleDrop}
      >
        <div className={styles.stage} style={stageTransformStyle}>
          <svg className={styles.edgesSvg} aria-hidden="true" data-cs-canvas-edges="">
            {edges.map((edge) => {
              const fromNode = graph?.byId.get(edge.from);
              const toNode = graph?.byId.get(edge.to);
              if (fromNode === undefined || toNode === undefined) return null;
              const edgeActive =
                activeChain !== null && activeChain.has(edge.from) && activeChain.has(edge.to);
              const edgeDimmed = activeChain !== null && !edgeActive;
              return (
                <path
                  key={`${edge.from}>${edge.to}`}
                  data-cs-canvas-edge={`${edge.from}>${edge.to}`}
                  d={cubicEdgePath(boxFor(fromNode), boxFor(toNode), viewport.zoom)}
                  className={cx(
                    styles.edgePath,
                    edgeActive && styles.edgeActive,
                    edgeDimmed && styles.edgeDimmed,
                  )}
                />
              );
            })}
          </svg>

          {nodes.map((node) => {
            const box = boxFor(node);
            const selected = selectedIds.has(node.id);
            const highlighted = activeChain !== null && activeChain.has(node.id);
            const dimmed = activeChain !== null && !highlighted;
            const unseen =
              editorNodeId !== node.id &&
              isFinishedWithOutputs(node) &&
              seenMap[node.id] !== settledAt(node.record);
            return (
              <NodeCard
                key={node.id}
                node={node}
                box={box}
                assetById={graph?.assetById ?? new Map()}
                zoom={viewport.zoom}
                progress={progressMap[node.record.id]}
                selected={selected}
                highlighted={highlighted}
                dimmed={dimmed}
                unseen={unseen}
                renaming={renamingNodeId === node.id}
                onStartDrag={handleStartNodeDrag}
                onStartResize={handleStartResize}
                onOpenEditor={(targetNode) => {
                  markNodeSeen(targetNode);
                  setSelectedIds(new Set([targetNode.id]));
                  setEditorNodeId(targetNode.id);
                }}
                onOpenMenu={(targetNode, x, y) => {
                  setSelectedIds(new Set([targetNode.id]));
                  setContextMenu({ nodeId: targetNode.id, x, y });
                }}
                onCommitRename={(targetId, nextName) => {
                  setRenamingNodeId(null);
                  const clipped = nextName.trim().slice(0, CANVAS_LIMITS.nameChars);
                  void actions.renameNode(targetId, clipped);
                }}
                onCancelRename={() => setRenamingNodeId(null)}
                onAcceptStale={(recordIds: readonly RecordId[]) => {
                  void actions.acceptStale(recordIds);
                }}
              />
            );
          })}
        </div>

        {marquee !== null && (
          <div
            className={styles.marquee}
            style={{
              left: `${String(marquee.x)}px`,
              top: `${String(marquee.y)}px`,
              width: `${String(marquee.width)}px`,
              height: `${String(marquee.height)}px`,
            }}
          />
        )}

        {nodes.length === 0 && (
          <div className={styles.emptyOverlay}>
            <EmptyState title={strings.emptyTitle} description={strings.emptyDescription} />
          </div>
        )}

        {dropHover && <div className={styles.dropHint}>{strings.node.dropHere}</div>}
      </div>

      {editorNode !== null && graph !== null && state !== null && (
        <NodeEditor
          node={editorNode}
          graph={graph}
          state={state}
          area={area}
          actions={actions}
          onClose={() => {
            markNodeSeen(editorNode);
            setEditorNodeId(null);
          }}
          onRequestRemove={(ids) => setConfirmRemoveIds(ids)}
        />
      )}

      {contextMenu !== null && contextNode !== null && (
        <div
          className={styles.contextMenu}
          role="menu"
          data-cs-canvas-context-menu={contextNode.id}
          style={{
            left: `${String(Math.min(contextMenu.x, Math.max(12, area.width - 190)))}px`,
            top: `${String(Math.min(contextMenu.y, Math.max(12, area.height - 220)))}px`,
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            className={styles.contextItem}
            onClick={() => {
              setContextMenu(null);
              markNodeSeen(contextNode);
              setEditorNodeId(contextNode.id);
            }}
          >
            {strings.actions.openEditor}
          </button>
          {contextTarget?.screen !== null && contextTarget?.screen !== undefined && (
            <button
              type="button"
              className={styles.contextItem}
              onClick={() => {
                setContextMenu(null);
                if (contextTarget.screen !== null) {
                  actions.openScreen(contextTarget.screen.viewId, contextTarget.screen.target);
                }
              }}
            >
              {strings.actions.openInScreen}
            </button>
          )}
          {contextTarget?.cite !== null && contextTarget?.cite !== undefined && (
            <button
              type="button"
              className={styles.contextItem}
              onClick={() => {
                setContextMenu(null);
                if (contextTarget.cite !== null) actions.citeNode(contextTarget.cite);
              }}
            >
              {strings.actions.cite}
            </button>
          )}
          {contextNode.canRenameOnCanvas && (
            <button
              type="button"
              className={styles.contextItem}
              onClick={() => {
                setContextMenu(null);
                setRenamingNodeId(contextNode.id);
              }}
            >
              {strings.actions.rename}
            </button>
          )}
          {contextNode.flags.stale && contextNode.acceptStaleIds.length > 0 && (
            <button
              type="button"
              className={styles.contextItem}
              onClick={() => {
                setContextMenu(null);
                void actions.acceptStale(contextNode.acceptStaleIds);
              }}
            >
              {strings.actions.acceptStale}
            </button>
          )}
          {contextRerun?.call !== null && contextRerun?.call !== undefined && (
            <button
              type="button"
              className={styles.contextItem}
              disabled={contextNode.flags.rendering}
              onClick={() => {
                setContextMenu(null);
                if (contextRerun.call !== null) void actions.rerun(contextRerun.call);
              }}
            >
              {strings.actions.rerun}
            </button>
          )}
          <button
            type="button"
            className={cx(styles.contextItem, styles.contextDanger)}
            data-cs-canvas-context-remove=""
            onClick={() => {
              setContextMenu(null);
              setConfirmRemoveIds([contextNode.id]);
            }}
          >
            {strings.actions.remove}
          </button>
        </div>
      )}

      <ConfirmDialog
        open={confirmRemoveIds !== null}
        danger
        busy={removing}
        title={strings.confirmRemove.title}
        description={strings.confirmRemove.description(confirmRemoveTitles)}
        confirmLabel={strings.confirmRemove.confirm}
        onCancel={() => {
          if (!removing) setConfirmRemoveIds(null);
        }}
        onConfirm={handleConfirmRemove}
      />
    </div>
  );
}
