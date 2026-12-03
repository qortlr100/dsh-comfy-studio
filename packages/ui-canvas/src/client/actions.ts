/**
 * All project mutations, layout persistence, file uploads, and cross-view jumps performed by
 * `@cs/ui-canvas`, routed through `ShellService` (`actions` layer, zero React imports).
 */
import { ASSET_ROUTES } from "@cs/asset/types";
import { CANVAS_OPERATIONS } from "@cs/canvas/types";
import type { RunCall, ShellService } from "@cs/ui-shell/service";
import {
  CANVAS_LAYOUT_ROUTE,
  parseLayoutValue,
  type CanvasViewport,
  type NodeSpot,
} from "../shared.ts";
import type { AddMenuItem } from "./graph.ts";
import { strings } from "./strings.ts";

/** Subset of `ShellService` consumed by canvas actions. */
export type CanvasShell = Pick<
  ShellService,
  "api" | "project" | "reportFailure" | "reportNotice" | "cite" | "openView"
>;

/** Node position/size update sent to `canvas.node_position`. */
export interface NodePositionMove {
  node: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

/** Result of attempting a `gen.run` / generator rerun from the canvas editor. */
export type RerunOutcome = { ok: true; record: string } | { ok: false; problems: string[] };

/** Canvas action surface injected into React components. */
export interface CanvasActions {
  moveNodes(moves: readonly NodePositionMove[], intent: string): Promise<boolean>;
  renameNode(node: string, name: string): Promise<boolean>;
  removeNodes(nodes: readonly string[]): Promise<boolean>;
  placeItem(item: Pick<AddMenuItem, "kind" | "id">, at?: NodeSpot): Promise<boolean>;
  placeAssets(assetIds: readonly string[], at?: NodeSpot): Promise<boolean>;
  uploadFiles(files: readonly File[], at?: NodeSpot): Promise<boolean>;
  acceptStale(recordIds: readonly string[]): Promise<boolean>;
  cancelRun(recordId: string): Promise<boolean>;
  rerun(call: RunCall): Promise<RerunOutcome>;
  loadLayout(projectId: string): Promise<CanvasViewport | null>;
  saveLayout(projectId: string, viewport: CanvasViewport): Promise<void>;
  readDocText(blobId: string): Promise<string | null>;
  citeNode(target: { kind: string; id: string; label: string }): void;
  openScreen(viewId: string, target?: Readonly<Record<string, unknown>>): void;
  notify(message: string): void;
}

function uploadedAssetId(answer: unknown): string | null {
  if (typeof answer !== "object" || answer === null || !("asset" in answer)) return null;
  const asset: unknown = answer.asset;
  return typeof asset === "string" && asset !== "" ? asset : null;
}

function serializeMove(move: NodePositionMove): Record<string, unknown> {
  const params: Record<string, unknown> = { node: move.node };
  if (move.x !== undefined) params["x"] = move.x;
  if (move.y !== undefined) params["y"] = move.y;
  if (move.width !== undefined) params["width"] = move.width;
  if (move.height !== undefined) params["height"] = move.height;
  return params;
}

/**
 * Create canvas actions bound to `shell`.
 */
export function createCanvasActions(shell: CanvasShell): CanvasActions {
  const run = async (call: RunCall): Promise<string | null> => {
    const project = shell.project.getSnapshot().projectId;
    if (project === null) return null;
    try {
      const record = await shell.api.run(call);
      return record.id;
    } catch (error) {
      shell.reportFailure(error);
      return null;
    }
  };

  const moveNodes: CanvasActions["moveNodes"] = async (moves, intent) => {
    if (moves.length === 0) return true;
    const project = shell.project.getSnapshot().projectId;
    if (project === null) return false;
    if (moves.length === 1) {
      const only = moves[0];
      if (only === undefined) return true;
      return (
        (await run({
          operation: CANVAS_OPERATIONS.position,
          params: serializeMove(only),
          intent,
        })) !== null
      );
    }
    return (
      (await run({
        operation: CANVAS_OPERATIONS.position,
        params: { moves: moves.map(serializeMove) },
        intent,
      })) !== null
    );
  };

  const renameNode: CanvasActions["renameNode"] = async (node, name) =>
    (await run({
      operation: CANVAS_OPERATIONS.rename,
      params: { node, name },
      intent: strings.intents.rename,
    })) !== null;

  const removeNodes: CanvasActions["removeNodes"] = async (nodes) => {
    if (nodes.length === 0) return true;
    return (
      (await run({
        operation: CANVAS_OPERATIONS.remove,
        params: { nodes },
        intent: strings.intents.remove,
      })) !== null
    );
  };

  const placeItem: CanvasActions["placeItem"] = async (item, at) => {
    const coords = at === undefined ? {} : { x: at.x, y: at.y };
    if (item.kind === "asset") {
      return placeAssets([item.id], at);
    }
    return (
      (await run({
        operation: CANVAS_OPERATIONS.place,
        params: { kind: item.kind, item: item.id, ...coords },
        intent: strings.intents.place,
      })) !== null
    );
  };

  const placeAssets: CanvasActions["placeAssets"] = async (assetIds, at) => {
    const unique = [...new Set(assetIds.filter((id) => id !== ""))];
    if (unique.length === 0) return true;
    const params: Record<string, unknown> = at === undefined ? {} : { x: at.x, y: at.y };
    return (
      (await run({
        operation: CANVAS_OPERATIONS.place,
        params,
        inputs: unique.map((ref) => ({ role: "asset", ref })),
        intent: strings.intents.place,
      })) !== null
    );
  };

  const uploadFiles: CanvasActions["uploadFiles"] = async (files, at) => {
    const { projectId, sessionId } = shell.project.getSnapshot();
    if (projectId === null || files.length === 0) return false;
    const uploaded: string[] = [];
    for (const file of files) {
      try {
        const answer = await shell.api.upload(
          ASSET_ROUTES.upload,
          {
            project: projectId,
            session: sessionId ?? undefined,
            name: file.name,
            mime: file.type === "" ? "application/octet-stream" : file.type,
          },
          file,
        );
        const assetId = uploadedAssetId(answer);
        if (assetId !== null) uploaded.push(assetId);
      } catch (error) {
        shell.reportFailure(error);
        if (uploaded.length === 0) return false;
      }
    }
    if (uploaded.length === 0 || shell.project.getSnapshot().projectId !== projectId) {
      return false;
    }
    return placeAssets(uploaded, at);
  };

  const acceptStale: CanvasActions["acceptStale"] = async (recordIds) => {
    const unique = [...new Set(recordIds)];
    if (unique.length === 0) return true;
    const project = shell.project.getSnapshot().projectId;
    if (project === null) return false;
    try {
      for (const recordId of unique) {
        if (shell.project.getSnapshot().projectId !== project) return false;
        await shell.api.acceptStale(recordId);
      }
      return true;
    } catch (error) {
      shell.reportFailure(error);
      return false;
    }
  };

  const cancelRun: CanvasActions["cancelRun"] = async (recordId) => {
    try {
      await shell.api.cancelRecord(recordId);
      return true;
    } catch (error) {
      shell.reportFailure(error);
      return false;
    }
  };

  const rerun: CanvasActions["rerun"] = async (call) => {
    const project = shell.project.getSnapshot().projectId;
    if (project === null) return { ok: false, problems: [] };
    try {
      const problems = await shell.api.check(call);
      if (problems.length > 0) return { ok: false, problems };
      if (shell.project.getSnapshot().projectId !== project) {
        return { ok: false, problems: [] };
      }
      const record = await shell.api.run(call);
      return { ok: true, record: record.id };
    } catch (error) {
      shell.reportFailure(error);
      return { ok: false, problems: [] };
    }
  };

  const loadLayout: CanvasActions["loadLayout"] = async (projectId) => {
    try {
      const raw = await shell.api.get(CANVAS_LAYOUT_ROUTE, { project: projectId });
      return parseLayoutValue(raw)?.viewport ?? null;
    } catch {
      return null;
    }
  };

  const saveLayout: CanvasActions["saveLayout"] = async (projectId, viewport) => {
    try {
      await shell.api.post(CANVAS_LAYOUT_ROUTE, { project: projectId, viewport });
    } catch {
      // Layout save is best-effort background UI persistence.
    }
  };

  const readDocText: CanvasActions["readDocText"] = async (blobId) => {
    try {
      return await shell.api.text(ASSET_ROUTES.file, { id: blobId });
    } catch (error) {
      shell.reportFailure(error);
      return null;
    }
  };

  const citeNode: CanvasActions["citeNode"] = (target) => {
    shell.cite(target);
  };

  const openScreen: CanvasActions["openScreen"] = (viewId, target) => {
    shell.openView(viewId, target);
  };

  const notify: CanvasActions["notify"] = (message) => {
    shell.reportNotice(message);
  };

  return {
    moveNodes,
    renameNode,
    removeNodes,
    placeItem,
    placeAssets,
    uploadFiles,
    acceptStale,
    cancelRun,
    rerun,
    loadLayout,
    saveLayout,
    readDocText,
    citeNode,
    openScreen,
    notify,
  };
}
