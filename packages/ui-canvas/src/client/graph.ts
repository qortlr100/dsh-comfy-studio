/**
 * Pure canvas graph builder derived from `WireState` and `WireOperation[]`. Computes rendered nodes,
 * default sizes, previews, lineage/usage edges, upstream highlighting maps, SVG edge paths, zoom
 * helpers, AddMenu candidates, and `cs_canvas_read` card snapshots.
 */
import type { ProjectAsset, WireState } from "@cs/api/wire";
import type {} from "@cs/asset/types";
import { CANVAS_NODE_KINDS, type CanvasNode } from "@cs/canvas/types";
import type {} from "@cs/character/types";
import type {} from "@cs/document/types";
import type {} from "@cs/location/types";
import type { AssetId, ProjectRecord, RecordId } from "@cs/project/types";
import type {} from "@cs/style/types";
import { clipProducerId, clipStaleBy, soundStaleBy } from "@cs/timeline/types";
import type { WorkflowItem } from "@cs/workflow/types";
import { CAPTION_HEIGHT, type CanvasCard, type CanvasViewport, type NodeBox } from "../shared.ts";
import {
  CHARACTER_VIEW_ID,
  DOCUMENT_VIEW_ID,
  GALLERY_VIEW_ID,
  GENERATION_VIEW_ID,
  TIMELINE_VIEW_ID,
} from "./ids.ts";
import { strings } from "./strings.ts";

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2;

const READABLE_ZOOM = 0.8;
const MAX_TEXT_SCALE = 2.6;
const MAX_CAPTION_SCALE = 1.4;
const WHEEL_ZOOM_RATE = 0.0015;
const PINCH_ZOOM_RATE = 0.01;
const LINE_HEIGHT_PX = 16;

/** Render sizing spec per canvas node kind. */
export interface KindSizing {
  defaultSize: { width: number; height: number };
  minSize: { width: number; height: number };
}

const DEFAULT_SIZING: KindSizing = {
  defaultSize: { width: 208, height: 124 },
  minSize: { width: 120, height: 80 },
};

const KIND_SIZING: Readonly<Record<string, KindSizing>> = {
  [CANVAS_NODE_KINDS.document]: {
    defaultSize: { width: 220, height: 140 },
    minSize: { width: 150, height: 96 },
  },
  [CANVAS_NODE_KINDS.character]: {
    defaultSize: { width: 196, height: 156 },
    minSize: { width: 140, height: 112 },
  },
  [CANVAS_NODE_KINDS.location]: {
    defaultSize: { width: 196, height: 156 },
    minSize: { width: 140, height: 112 },
  },
  [CANVAS_NODE_KINDS.style]: {
    defaultSize: { width: 196, height: 156 },
    minSize: { width: 140, height: 112 },
  },
  [CANVAS_NODE_KINDS.asset]: {
    defaultSize: { width: 208, height: 132 },
    minSize: { width: 120, height: 84 },
  },
  [CANVAS_NODE_KINDS.generation]: {
    defaultSize: { width: 224, height: 140 },
    minSize: { width: 140, height: 90 },
  },
  [CANVAS_NODE_KINDS.image]: {
    defaultSize: { width: 224, height: 140 },
    minSize: { width: 140, height: 90 },
  },
  [CANVAS_NODE_KINDS.blender]: {
    defaultSize: { width: 224, height: 140 },
    minSize: { width: 140, height: 90 },
  },
  [CANVAS_NODE_KINDS.speech]: {
    defaultSize: { width: 224, height: 108 },
    minSize: { width: 150, height: 80 },
  },
  [CANVAS_NODE_KINDS.timeline]: {
    defaultSize: { width: 640, height: 360 },
    minSize: { width: 320, height: 180 },
  },
};

/** Status flags derived from project history & stale tracking for a rendered canvas node. */
export interface NodeFlags {
  stale: boolean;
  rendering: boolean;
  failed: boolean;
  superseded: boolean;
}

/** View-level representation of one canvas node. */
export interface CanvasNodeView {
  id: string;
  kind: string;
  title: string;
  meta: string | null;
  summaryText: string | null;
  /** Whether clicking double-click opens its floating editor (`true` for all Studio nodes). */
  canRenameOnCanvas: boolean;
  node: CanvasNode;
  record: ProjectRecord;
  versions: readonly RecordId[];
  /** Asset IDs owned or displayed by this version for upstream/downstream matching. */
  assets: readonly AssetId[];
  /** Primary preview asset ID for thumbnail rendering, or null. */
  preview: AssetId | null;
  sizing: KindSizing;
  flags: NodeFlags;
  /** Direct stale record IDs acceptable via `proj.stale_accept` for this node. */
  acceptStaleIds: readonly RecordId[];
  /** Underlying entity ID (e.g. doc/character/location/style/timeline ID), or null. */
  itemId: string | null;
  /** Document content blob ID if this is a markdown/text document. */
  docBlobId: string | null;
  /** Document link URL if this is a link document. */
  linkUrl: string | null;
  /** Timeline info summary if `kind === "timeline"`. */
  timelineClips: ReadonlyArray<{
    id: string;
    asset: AssetId | null;
    rendering: boolean;
    stale: boolean;
  }>;
  timelineSoundCount: number;
  timelineSubtitleCount: number;
}

/** Lineage or dependency edge between two canvas nodes. */
export interface CanvasEdge {
  from: string;
  to: string;
  role: string;
}

/** Full derived canvas graph for one `WireState`. */
export interface CanvasGraph {
  nodes: CanvasNodeView[];
  byId: ReadonlyMap<string, CanvasNodeView>;
  edges: CanvasEdge[];
  /** For each node ID, upstream source node IDs that feed into it. */
  usedNodes: Readonly<Record<string, readonly string[]>>;
  /** Asset ID -> owning canvas node ID. */
  assetNodes: Readonly<Record<string, string>>;
  /** Entity key (`kind:itemId`) -> owning canvas node ID. */
  entityNodes: ReadonlyMap<string, string>;
  /** Asset metadata map from `state.assets` for card/editor thumbnails and media players. */
  assetById: ReadonlyMap<AssetId, ProjectAsset>;
  /** Resolve a node at one of its earlier `versions` record IDs (for the floating editor version strip). */
  atVersion(node: CanvasNodeView, recordId: RecordId): CanvasNodeView;
}

/** Clamp zoom inside supported bounds. */
export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** Node text enlargement factor below `READABLE_ZOOM`. */
export function textScaleAt(zoom: number): number {
  return Math.min(MAX_TEXT_SCALE, Math.max(1, READABLE_ZOOM / zoom));
}

/** Node caption enlargement factor below `READABLE_ZOOM`. */
export function captionScaleAt(zoom: number): number {
  return Math.min(MAX_CAPTION_SCALE, textScaleAt(zoom));
}

/** Zoom multiplier computed from one wheel/trackpad pinch event. */
export function wheelZoomFactor(
  event: Pick<WheelEvent, "deltaY" | "deltaMode" | "ctrlKey">,
): number {
  const pixels = event.deltaMode === 1 ? event.deltaY * LINE_HEIGHT_PX : event.deltaY;
  return Math.exp(-pixels * (event.ctrlKey ? PINCH_ZOOM_RATE : WHEEL_ZOOM_RATE));
}

/** Bounding frame box (`x`, `y`, resolved `width`, `height`) of a node view in canvas units. */
export function boxOf(node: Pick<CanvasNodeView, "node" | "sizing">): NodeBox {
  const { x, y, width, height } = node.node.position;
  return {
    x,
    y,
    width: width ?? node.sizing.defaultSize.width,
    height: height ?? node.sizing.defaultSize.height,
  };
}

/** Vertical edge anchor offset from node `y` (top of caption). */
export function edgeAnchorY(box: Pick<NodeBox, "height">, zoom: number): number {
  return Math.round(CAPTION_HEIGHT * captionScaleAt(zoom)) + box.height / 2;
}

/** Smooth cubic Bézier SVG path joining source and target node boxes. */
export function cubicEdgePath(fromBox: NodeBox, toBox: NodeBox, zoom: number): string {
  const sy = fromBox.y + edgeAnchorY(fromBox, zoom);
  const ty = toBox.y + edgeAnchorY(toBox, zoom);
  const rightToLeft = fromBox.x + fromBox.width <= toBox.x;
  const sx = rightToLeft ? fromBox.x + fromBox.width : fromBox.x;
  const tx = rightToLeft ? toBox.x : toBox.x + toBox.width;
  const span = Math.max(48, Math.abs(tx - sx) * 0.45);
  const cx1 = rightToLeft ? sx + span : sx - span;
  const cx2 = rightToLeft ? tx - span : tx + span;
  return `M ${String(Math.round(sx))} ${String(Math.round(sy))} C ${String(Math.round(cx1))} ${String(Math.round(sy))}, ${String(Math.round(cx2))} ${String(Math.round(ty))}, ${String(Math.round(tx))} ${String(Math.round(ty))}`;
}

/** Compute a viewport fitting all nodes comfortably inside `area`. */
export function fitViewport(
  boxes: readonly NodeBox[],
  area: { width: number; height: number },
  padding = 48,
): CanvasViewport {
  if (boxes.length === 0 || area.width <= 0 || area.height <= 0) {
    return { x: 40, y: 40, zoom: 1 };
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const box of boxes) {
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    maxX = Math.max(maxX, box.x + box.width);
    maxY = Math.max(maxY, box.y + box.height + CAPTION_HEIGHT);
  }
  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);
  const availW = Math.max(120, area.width - padding * 2);
  const availH = Math.max(120, area.height - padding * 2);
  const zoom = clampZoom(Math.min(1, availW / contentW, availH / contentH));
  const x = Math.round((area.width - contentW * zoom) / 2 - minX * zoom);
  const y = Math.round((area.height - contentH * zoom) / 2 - minY * zoom);
  return { x, y, zoom };
}

/** Record timestamp string used to compare unseen results. */
export function settledAt(record: ProjectRecord): string {
  return record.finished_at ?? record.created_at;
}

/** Whether a node has finished producing outputs and qualifies for an unseen indicator. */
export function isFinishedWithOutputs(node: Pick<CanvasNodeView, "flags" | "assets">): boolean {
  return !node.flags.rendering && !node.flags.failed && node.assets.length > 0;
}

/** Parse version reference object locally without importing host modules. */
function versionRefOf(
  ref: ProjectRecord["inputs"][number]["ref"],
): { kind: string; id: string; version: number } | null {
  if ("asset" in ref || "record" in ref) return null;
  const fields: Record<string, string | number> = ref;
  const kind = Object.keys(fields).find((key) => key !== "version");
  return kind === undefined
    ? null
    : { kind, id: String(fields[kind]), version: Number(fields["version"]) };
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function assetByIdMap(assets: readonly ProjectAsset[]): ReadonlyMap<AssetId, ProjectAsset> {
  return new Map(assets.map((asset) => [asset.id, asset]));
}

function safeHttpUrl(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? raw : null;
  } catch {
    return null;
  }
}

interface DocSnapshot {
  kind: "markdown" | "text" | "link";
  docName: string | null;
  blobId: string | null;
  chars: number | null;
  rawUrl: string | null;
}

function docKindOrNull(value: unknown): "markdown" | "text" | "link" | null {
  if (value === "markdown" || value === "text" || value === "link") return value;
  return null;
}

function readDocMadeReport(report: Record<string, unknown> | undefined) {
  const rawDoc = report?.["document"];
  if (typeof rawDoc !== "object" || rawDoc === null) return null;
  const kind = "kind" in rawDoc ? docKindOrNull(rawDoc.kind) : null;
  const name = "name" in rawDoc ? nonEmptyString(rawDoc.name) : null;
  const contentRaw = "content" in rawDoc ? rawDoc.content : undefined;
  const content = typeof contentRaw === "string" && contentRaw !== "" ? contentRaw : null;
  const charsRaw = "chars" in rawDoc ? rawDoc.chars : undefined;
  const chars = typeof charsRaw === "number" ? charsRaw : null;
  const urlRaw = "url" in rawDoc ? rawDoc.url : undefined;
  const url = typeof urlRaw === "string" && urlRaw !== "" ? urlRaw : null;
  return { kind, name, content, chars, url };
}

function readDocChangedReport(report: Record<string, unknown> | undefined) {
  if (typeof report?.["document"] !== "string") return null;
  const name = nonEmptyString(report["name"]);
  const contentRaw = report["content"];
  const hasContent = typeof contentRaw === "string";
  const content = hasContent && contentRaw !== "" ? contentRaw : null;
  const charsRaw = report["chars"];
  const chars = typeof charsRaw === "number" ? charsRaw : null;
  return { name, hasContent, content, chars };
}

function resolveDocEntry(
  state: WireState,
  node: CanvasNode,
  record: ProjectRecord,
  fallbackTitle: string,
) {
  const itemId = node.item_id ?? record.id;
  const doc = state.components.doc?.items[itemId];
  const revisions = state.components.doc?.revisions?.[itemId];
  const isLatest = record.id === node.versions.at(-1);

  let snapshot: DocSnapshot | null = null;
  if (isLatest && doc !== undefined) {
    snapshot = {
      kind: doc.kind,
      docName: doc.name,
      blobId: doc.content,
      chars: doc.chars,
      rawUrl: doc.url,
    };
  }
  if (snapshot === null && doc !== undefined) {
    const idx = node.versions.indexOf(record.id);
    if (idx >= 0) {
      for (let i = idx + 1; i < node.versions.length; i += 1) {
        const verId = node.versions[i];
        const replaced =
          verId === undefined ? undefined : doc.versions.find((v) => v.record === verId);
        if (replaced !== undefined) {
          snapshot = {
            kind: doc.kind,
            docName: replaced.name,
            blobId: replaced.content,
            chars: replaced.chars,
            rawUrl: doc.url,
          };
          break;
        }
      }
    }
  }
  if (snapshot === null) {
    const rev = revisions?.find((r) => r.record === record.id);
    const made = readDocMadeReport(record.report);
    if (made !== null) {
      snapshot = {
        kind: made.kind ?? doc?.kind ?? "markdown",
        docName: made.name,
        blobId: rev?.content ?? made.content,
        chars: made.chars,
        rawUrl: made.url,
      };
    } else {
      const changed = readDocChangedReport(record.report);
      if (changed !== null) {
        const kind = doc?.kind ?? (changed.hasContent ? "markdown" : "link");
        snapshot = {
          kind,
          docName: changed.name,
          blobId: kind === "link" ? null : (rev?.content ?? changed.content),
          chars: kind === "link" ? 0 : changed.chars,
          rawUrl: kind === "link" ? (doc?.url ?? nonEmptyString(record.params["url"])) : null,
        };
      } else {
        const paramUrl = nonEmptyString(record.params["url"]);
        const kind = doc?.kind ?? (paramUrl !== null ? "link" : "markdown");
        snapshot = {
          kind,
          docName: nonEmptyString(record.params["name"]) ?? (isLatest ? (doc?.name ?? null) : null),
          blobId: rev !== undefined ? rev.content : isLatest ? (doc?.content ?? null) : null,
          chars: isLatest && doc !== undefined ? doc.chars : null,
          rawUrl: kind === "link" ? (paramUrl ?? doc?.url ?? null) : null,
        };
      }
    }
  }

  const title =
    node.name ??
    snapshot.docName ??
    nonEmptyString(record.params["name"]) ??
    doc?.name ??
    fallbackTitle;
  const meta =
    snapshot.kind === "link"
      ? strings.node.linkKind
      : snapshot.chars !== null
        ? strings.node.charsCount(snapshot.chars)
        : null;
  const linkUrl = snapshot.kind === "link" ? safeHttpUrl(snapshot.rawUrl) : null;
  const summaryText =
    snapshot.kind === "link"
      ? (linkUrl ?? snapshot.rawUrl)
      : nonEmptyString(record.params["content"]);
  const emptyAssets: readonly AssetId[] = [];
  return {
    title,
    meta,
    summaryText,
    assets: emptyAssets,
    preview: null,
    docBlobId: snapshot.kind === "link" ? null : snapshot.blobId,
    linkUrl,
  };
}

interface RefEntityItem {
  name: string;
  summary: string;
  portrait: AssetId | null;
  references: ReadonlyArray<{ asset: AssetId }>;
}

interface RefEntityRevision {
  record: RecordId;
  assets: readonly AssetId[];
}

interface RefEntitySlice {
  items: Readonly<Record<string, RefEntityItem>>;
  revisions?: Readonly<Record<string, readonly RefEntityRevision[]>>;
}

function collectSliceAssets(
  target: Map<string, AssetId>,
  items: Readonly<Record<string, RefEntityItem>> | undefined,
): void {
  if (items === undefined) return;
  for (const entry of Object.values(items)) {
    if (entry.portrait !== null) target.set(String(entry.portrait), entry.portrait);
    for (const ref of entry.references) target.set(String(ref.asset), ref.asset);
  }
}

function stringListProp(obj: object, key: string): string[] | null {
  if (!(key in obj)) return null;
  const raw: unknown = Reflect.get(obj, key);
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item !== "") out.push(item);
  }
  return out;
}

function refAssetListProp(obj: object): string[] | null {
  if (!("references" in obj)) return null;
  const raw: unknown = Reflect.get(obj, "references");
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "object" && entry !== null && "asset" in entry) {
      const asset: unknown = Reflect.get(entry, "asset");
      if (typeof asset === "string" && asset !== "") out.push(asset);
    }
  }
  return out;
}

function resolveRefEntity(
  slice: RefEntitySlice | undefined,
  reportKey: "character" | "location" | "style",
  node: CanvasNode,
  record: ProjectRecord,
  recordMap: ReadonlyMap<RecordId, ProjectRecord>,
  assetByStringId: ReadonlyMap<string, AssetId>,
  fallbackTitle: string,
) {
  const itemId = node.item_id ?? record.id;
  const item = slice?.items[itemId];
  const isLatest = record.id === node.versions.at(-1);

  if (isLatest && item !== undefined) {
    const title = node.name ?? item.name ?? nonEmptyString(record.params["name"]) ?? fallbackTitle;
    const meta = item.references.length > 0 ? strings.node.refsCount(item.references.length) : null;
    const summaryText = item.summary ? item.summary : nonEmptyString(record.params["summary"]);
    const galleryAssets: AssetId[] = [];
    if (item.portrait !== null) galleryAssets.push(item.portrait);
    for (const ref of item.references) {
      if (!galleryAssets.includes(ref.asset)) galleryAssets.push(ref.asset);
    }
    return {
      title,
      meta,
      summaryText,
      assets: galleryAssets,
      preview: galleryAssets[0] ?? null,
    };
  }

  let replayedName: string | null = null;
  let replayedSummary: string | null = null;
  let replayedPortrait: string | null = null;
  let replayedRefs: string[] = [];
  let sawReport = false;

  const idx = node.versions.indexOf(record.id);
  const upTo = idx >= 0 ? node.versions.slice(0, idx + 1) : [record.id];
  for (const verId of upTo) {
    const verRecord = verId === record.id ? record : recordMap.get(verId);
    const report = verRecord?.report;
    if (report === undefined) continue;

    const made: unknown = Reflect.get(report, reportKey);
    if (typeof made === "object" && made !== null) {
      sawReport = true;
      replayedName = "name" in made ? nonEmptyString(Reflect.get(made, "name")) : replayedName;
      if ("summary" in made && typeof Reflect.get(made, "summary") === "string") {
        replayedSummary = String(Reflect.get(made, "summary"));
      }
      if ("portrait" in made) {
        const p: unknown = Reflect.get(made, "portrait");
        replayedPortrait = typeof p === "string" && p !== "" ? p : null;
      }
      const refs = refAssetListProp(made);
      if (refs !== null) replayedRefs = refs;
      continue;
    }

    const changed: unknown = Reflect.get(report, "changed");
    if (typeof changed === "object" && changed !== null) {
      sawReport = true;
      if ("name" in changed) {
        replayedName = nonEmptyString(Reflect.get(changed, "name")) ?? replayedName;
      }
      if ("summary" in changed && typeof Reflect.get(changed, "summary") === "string") {
        replayedSummary = String(Reflect.get(changed, "summary"));
      }
      if ("portrait" in changed) {
        const p: unknown = Reflect.get(changed, "portrait");
        replayedPortrait = typeof p === "string" && p !== "" ? p : null;
      }
      continue;
    }

    const addedList = stringListProp(report, "added");
    const movedList = stringListProp(report, "moved");
    if (addedList !== null && movedList !== null) {
      sawReport = true;
      const movedSet = new Set(movedList);
      const nextRefs: string[] = [];
      for (const existing of replayedRefs) {
        if (!movedSet.has(existing)) nextRefs.push(existing);
      }
      const seenRefs = new Set(nextRefs);
      for (const id of [...addedList, ...movedList]) {
        if (!seenRefs.has(id)) {
          seenRefs.add(id);
          nextRefs.push(id);
        }
      }
      replayedRefs = nextRefs;
      continue;
    }

    const removedList = stringListProp(report, "removed");
    if (removedList !== null) {
      sawReport = true;
      const removedSet = new Set(removedList);
      const nextRefs: string[] = [];
      for (const existing of replayedRefs) {
        if (!removedSet.has(existing)) nextRefs.push(existing);
      }
      replayedRefs = nextRefs;
    }
  }

  const rev = slice?.revisions?.[itemId]?.find((entry) => entry.record === record.id);
  const galleryAssets: AssetId[] = [];
  if (rev !== undefined) {
    galleryAssets.push(...rev.assets);
  } else if (sawReport) {
    const rawOrder = replayedPortrait !== null ? [replayedPortrait, ...replayedRefs] : replayedRefs;
    for (const rawId of rawOrder) {
      const asset = assetByStringId.get(rawId);
      if (asset !== undefined && !galleryAssets.includes(asset)) galleryAssets.push(asset);
    }
  } else {
    for (const input of record.inputs) {
      if (input.resolved_asset !== null && !galleryAssets.includes(input.resolved_asset)) {
        galleryAssets.push(input.resolved_asset);
      }
    }
  }

  const title =
    node.name ??
    replayedName ??
    nonEmptyString(record.params["name"]) ??
    item?.name ??
    fallbackTitle;
  const summaryText =
    replayedSummary !== null
      ? replayedSummary.trim() !== ""
        ? replayedSummary.trim()
        : null
      : nonEmptyString(record.params["summary"]);
  const refCount = sawReport ? replayedRefs.length : galleryAssets.length;
  const meta = refCount > 0 ? strings.node.refsCount(refCount) : null;
  return {
    title,
    meta,
    summaryText,
    assets: galleryAssets,
    preview: galleryAssets[0] ?? null,
  };
}

function describeNodeVersion(
  id: string,
  node: CanvasNode,
  record: ProjectRecord,
  state: WireState,
  opLabels: ReadonlyMap<string, string>,
  assetMap: ReadonlyMap<AssetId, ProjectAsset>,
  recordMap: ReadonlyMap<RecordId, ProjectRecord>,
  assetByStringId: ReadonlyMap<string, AssetId>,
): CanvasNodeView {
  const proj = state.components.proj;
  const sizing = KIND_SIZING[node.kind] ?? DEFAULT_SIZING;
  const op = record.operation ?? "";
  const opLabel = opLabels.get(op) ?? strings.kinds[node.kind] ?? op;
  const baseFlags: NodeFlags = {
    stale: Object.hasOwn(proj.stale, record.id),
    rendering: record.status === "pending" || record.status === "running",
    failed: record.status === "failed",
    superseded: Object.hasOwn(proj.superseded, record.id),
  };

  let title = node.name ?? opLabel;
  let meta: string | null = null;
  let summaryText: string | null = null;
  let assets: readonly AssetId[] = record.outputs;
  let preview: AssetId | null = record.outputs[0] ?? null;
  let docBlobId: string | null = null;
  let linkUrl: string | null = null;
  let canRenameOnCanvas = true;
  let itemId: string | null = node.item_id ?? null;
  const acceptStaleIds: RecordId[] = Object.hasOwn(proj.stale, record.id) ? [record.id] : [];
  let timelineClips: CanvasNodeView["timelineClips"] = [];
  let timelineSoundCount = 0;
  let timelineSubtitleCount = 0;

  if (node.kind === CANVAS_NODE_KINDS.document) {
    canRenameOnCanvas = false;
    const resolved = resolveDocEntry(state, node, record, opLabel);
    title = resolved.title;
    meta = resolved.meta;
    summaryText = resolved.summaryText;
    assets = resolved.assets;
    preview = resolved.preview;
    docBlobId = resolved.docBlobId;
    linkUrl = resolved.linkUrl;
    itemId = node.item_id ?? record.id;
  } else if (node.kind === CANVAS_NODE_KINDS.character) {
    canRenameOnCanvas = false;
    const resolved = resolveRefEntity(
      state.components.char,
      "character",
      node,
      record,
      recordMap,
      assetByStringId,
      opLabel,
    );
    title = resolved.title;
    meta = resolved.meta;
    summaryText = resolved.summaryText;
    assets = resolved.assets;
    preview = resolved.preview;
    itemId = node.item_id ?? record.id;
  } else if (node.kind === CANVAS_NODE_KINDS.location) {
    canRenameOnCanvas = false;
    const resolved = resolveRefEntity(
      state.components.loc,
      "location",
      node,
      record,
      recordMap,
      assetByStringId,
      opLabel,
    );
    title = resolved.title;
    meta = resolved.meta;
    summaryText = resolved.summaryText;
    assets = resolved.assets;
    preview = resolved.preview;
    itemId = node.item_id ?? record.id;
  } else if (node.kind === CANVAS_NODE_KINDS.style) {
    canRenameOnCanvas = false;
    const resolved = resolveRefEntity(
      state.components.style,
      "style",
      node,
      record,
      recordMap,
      assetByStringId,
      opLabel,
    );
    title = resolved.title;
    meta = resolved.meta;
    summaryText = resolved.summaryText;
    assets = resolved.assets;
    preview = resolved.preview;
    itemId = node.item_id ?? record.id;
  } else if (node.kind === CANVAS_NODE_KINDS.asset && node.asset !== undefined) {
    const file = assetMap.get(node.asset);
    title = node.name ?? file?.name ?? String(node.asset).slice(0, 8);
    meta = file?.mime.split("/")[0] ?? null;
    assets = [node.asset];
    preview = node.asset;
  } else {
    const workflowMap = new Map<string, WorkflowItem>(
      Object.entries(state.components.workflow?.items ?? {}),
    );
    if (node.kind === CANVAS_NODE_KINDS.generation) {
      const workflowId = nonEmptyString(record.params["workflow"]);
      const workflowName = workflowId === null ? null : (workflowMap.get(workflowId)?.name ?? null);
      title = node.name ?? nonEmptyString(record.params["label"]) ?? workflowName ?? opLabel;
      meta = workflowName;
    } else if (node.kind === CANVAS_NODE_KINDS.image) {
      title = node.name ?? nonEmptyString(record.params["label"]) ?? opLabel;
      meta = nonEmptyString(record.params["model"]);
      summaryText = nonEmptyString(record.params["prompt"]);
    } else if (node.kind === CANVAS_NODE_KINDS.speech) {
      title = node.name ?? nonEmptyString(record.params["label"]) ?? opLabel;
      meta = nonEmptyString(record.params["voice"]);
      summaryText = nonEmptyString(record.params["text"]);
    } else if (node.kind === CANVAS_NODE_KINDS.blender) {
      title = node.name ?? nonEmptyString(record.params["label"]) ?? opLabel;
      meta = nonEmptyString(record.params["engine"]);
    } else if (node.kind === CANVAS_NODE_KINDS.timeline) {
      canRenameOnCanvas = false;
      const tlId = node.item_id ?? nonEmptyString(record.params["timeline"]) ?? "t1";
      itemId = tlId;
      const timeline = state.components.timeline?.timelines.find((t) => t.id === tlId);
      if (timeline !== undefined) {
        title = timeline.name.trim() !== "" ? timeline.name : strings.node.untitledTimeline(tlId);
        meta = strings.node.timelineCounts(timeline.clips.length, timeline.sounds.length);
        timelineSoundCount = timeline.sounds.length;
        timelineSubtitleCount = timeline.subtitles.length;
        let anyStale = baseFlags.stale;
        timelineClips = timeline.clips.map((clip) => {
          const staleBy = clipStaleBy(clip, proj);
          if (staleBy !== null) {
            anyStale = true;
            const producer = clipProducerId(clip, proj.created_by);
            if (
              producer !== null &&
              Object.hasOwn(proj.stale, producer) &&
              !acceptStaleIds.includes(producer)
            ) {
              acceptStaleIds.push(producer);
            }
          }
          const sourceRec =
            clip.source === null
              ? undefined
              : proj.records.find((r) => r.id === clip.source?.record);
          const rendering =
            clip.asset === null &&
            (sourceRec?.status === "pending" || sourceRec?.status === "running");
          return {
            id: clip.id,
            asset: clip.asset,
            rendering,
            stale: staleBy !== null,
          };
        });
        for (const sound of timeline.sounds) {
          if (soundStaleBy(sound, proj) !== null) {
            anyStale = true;
            const producer = Object.hasOwn(proj.created_by, sound.asset)
              ? proj.created_by[sound.asset]
              : undefined;
            if (
              producer !== undefined &&
              Object.hasOwn(proj.stale, producer) &&
              !acceptStaleIds.includes(producer)
            ) {
              acceptStaleIds.push(producer);
            }
          }
        }
        baseFlags.stale = anyStale;
        preview = timeline.clips.find((c) => c.asset !== null)?.asset ?? null;
      } else {
        title = nonEmptyString(record.params["name"]) ?? strings.node.untitledTimeline(tlId);
      }
      // Timeline nodes link to upstream generators via `usedNodes` rather than claiming ownership of clip assets.
      assets = [];
    }
  }

  return {
    id,
    kind: node.kind,
    title,
    meta,
    summaryText,
    canRenameOnCanvas,
    node,
    record,
    versions: node.versions,
    assets,
    preview,
    sizing,
    flags: baseFlags,
    acceptStaleIds,
    itemId,
    docBlobId,
    linkUrl,
    timelineClips,
    timelineSoundCount,
    timelineSubtitleCount,
  };
}

/**
 * Derive canvas node views, SVG edges, upstream highlighting maps, and version resolvers from `state`.
 */
export function buildCanvasGraph(
  state: WireState,
  operations: ReadonlyArray<{ name: string; label?: string | null }>,
): CanvasGraph {
  const proj = state.components.proj;
  const canvas = state.components.canvas;
  const recordMap = new Map(proj.records.map((r) => [r.id, r]));
  const opLabels = new Map(
    operations.flatMap((op) => (op.label ? [[op.name, op.label] as const] : [])),
  );
  const assetMap = assetByIdMap(state.assets);
  const assetByStringId = new Map<string, AssetId>();
  for (const file of state.assets) {
    assetByStringId.set(String(file.id), file.id);
  }
  for (const rec of proj.records) {
    for (const output of rec.outputs) assetByStringId.set(String(output), output);
    for (const input of rec.inputs) {
      if (input.resolved_asset !== null) {
        assetByStringId.set(String(input.resolved_asset), input.resolved_asset);
      }
    }
  }
  collectSliceAssets(assetByStringId, state.components.char?.items);
  collectSliceAssets(assetByStringId, state.components.loc?.items);
  collectSliceAssets(assetByStringId, state.components.style?.items);

  const nodes: CanvasNodeView[] = [];
  if (canvas !== undefined) {
    for (const id of canvas.order) {
      const node = canvas.nodes[id];
      const recordId = node?.versions.at(-1);
      const record = recordId === undefined ? undefined : recordMap.get(recordId);
      if (node === undefined || record === undefined) continue;
      nodes.push(
        describeNodeVersion(
          id,
          node,
          record,
          state,
          opLabels,
          assetMap,
          recordMap,
          assetByStringId,
        ),
      );
    }
  }

  const byId = new Map(nodes.map((entry) => [entry.id, entry]));
  const entityNodes = new Map<string, string>();
  const owner = new Map<string, string>();
  const recordNode = new Map<string, string>();

  for (const entry of nodes) {
    if (entry.itemId !== null) {
      entityNodes.set(`${entry.kind}:${entry.itemId}`, entry.id);
    }
    if (entry.node.asset !== undefined && !owner.has(entry.node.asset)) {
      owner.set(entry.node.asset, entry.id);
    }
    for (const asset of entry.assets) {
      if (!owner.has(asset)) owner.set(asset, entry.id);
    }
    for (const version of entry.versions) {
      recordNode.set(version, entry.id);
      for (const asset of recordMap.get(version)?.outputs ?? []) {
        if (!owner.has(asset)) owner.set(asset, entry.id);
      }
    }
  }

  const nodeOfAsset = (assetId: AssetId | null, depth = 0): string | null => {
    if (assetId === null) return null;
    const direct = owner.get(assetId);
    if (direct !== undefined) return direct;
    const producer = Object.hasOwn(proj.created_by, assetId) ? proj.created_by[assetId] : undefined;
    if (producer === undefined || depth > 16) return null;
    const shown = recordNode.get(producer);
    if (shown !== undefined) return shown;
    const nextAsset =
      recordMap.get(producer)?.inputs.find((input) => input.resolved_asset !== null)
        ?.resolved_asset ?? null;
    return nextAsset === null ? null : nodeOfAsset(nextAsset, depth + 1);
  };

  const edges: CanvasEdge[] = [];
  const usedNodes: Record<string, string[]> = {};
  const seenEdge = new Set<string>();

  const linkSource = (
    targetId: string,
    sourceId: string | null | undefined,
    role: string,
  ): void => {
    if (sourceId === null || sourceId === undefined || sourceId === targetId) return;
    if (!byId.has(sourceId)) return;
    const existingUses = usedNodes[targetId] ?? [];
    if (!existingUses.includes(sourceId)) {
      usedNodes[targetId] = [...existingUses, sourceId];
    }
    const edgeKey = `${sourceId}>${targetId}`;
    if (seenEdge.has(edgeKey)) return;
    seenEdge.add(edgeKey);
    edges.push({ from: sourceId, to: targetId, role });
  };

  for (const target of nodes) {
    for (const input of target.record.inputs) {
      const refVersion = versionRefOf(input.ref);
      if (refVersion !== null) {
        const entityOwner = entityNodes.get(`${refVersion.kind}:${refVersion.id}`);
        if (entityOwner !== undefined) {
          linkSource(target.id, entityOwner, input.role);
          continue;
        }
      }
      if ("record" in input.ref) {
        const producerNode = recordNode.get(input.ref.record);
        if (producerNode !== undefined) {
          linkSource(target.id, producerNode, input.role);
          continue;
        }
      }
      linkSource(target.id, nodeOfAsset(input.resolved_asset), input.role);
    }

    if (target.kind === CANVAS_NODE_KINDS.timeline && target.itemId !== null) {
      const timeline = state.components.timeline?.timelines.find((t) => t.id === target.itemId);
      if (timeline !== undefined) {
        for (const clip of timeline.clips) {
          if (clip.source !== null) {
            const byRec = recordNode.get(clip.source.record);
            if (byRec !== undefined) {
              linkSource(target.id, byRec, "clip");
              continue;
            }
          }
          linkSource(target.id, nodeOfAsset(clip.asset), "clip");
        }
        for (const sound of timeline.sounds) {
          linkSource(target.id, nodeOfAsset(sound.asset), "sound");
        }
      }
    }
  }

  const assetNodes: Record<string, string> = {};
  for (const file of state.assets) {
    const fromSlice =
      canvas !== undefined && Object.hasOwn(canvas.assets, file.id)
        ? canvas.assets[file.id]
        : undefined;
    const shown = fromSlice ?? owner.get(file.id) ?? null;
    if (shown !== null && byId.has(shown)) assetNodes[file.id] = shown;
  }

  const atVersion = (entry: CanvasNodeView, versionId: RecordId): CanvasNodeView => {
    if (!entry.versions.includes(versionId) || versionId === entry.record.id) return entry;
    const versionRecord = recordMap.get(versionId);
    if (versionRecord === undefined) return entry;
    const view = describeNodeVersion(
      entry.id,
      entry.node,
      versionRecord,
      state,
      opLabels,
      assetMap,
      recordMap,
      assetByStringId,
    );
    return {
      ...view,
      acceptStaleIds: entry.acceptStaleIds,
      flags: {
        ...view.flags,
        stale: entry.flags.stale,
      },
    };
  };

  return { nodes, byId, edges, usedNodes, assetNodes, entityNodes, assetById: assetMap, atVersion };
}

/** Convert current graph nodes (plus any in-flight drag boxes) into `cs_canvas_read` cards. */
export function buildCanvasCards(
  nodes: readonly CanvasNodeView[],
  boxFor: (node: CanvasNodeView) => NodeBox,
): CanvasCard[] {
  return nodes.map((node) => ({
    id: node.id,
    type: node.kind,
    title: node.title,
    shown: node.record.id,
    versions: node.versions.length,
    ...boxFor(node),
    rendering: node.flags.rendering,
    stale: node.flags.stale,
  }));
}

/** Item offered inside the canvas `+ 추가` menu. */
export interface AddMenuItem {
  key: string;
  kind: "asset" | "document" | "character" | "location" | "style" | "timeline";
  id: string;
  label: string;
  /** Existing canvas node ID if already placed, else `null`. */
  nodeId: string | null;
}

/** Section inside the canvas `+ 추가` menu. */
export interface AddMenuSection {
  id: string;
  label: string;
  items: AddMenuItem[];
}

/** Build AddMenu sections from the current project state and canvas graph. */
export function buildAddMenuSections(state: WireState, graph: CanvasGraph): AddMenuSection[] {
  const docs = Object.values(state.components.doc?.items ?? {}).map((doc): AddMenuItem => ({
    key: `document:${doc.id}`,
    kind: "document",
    id: doc.id,
    label: doc.name,
    nodeId: graph.entityNodes.get(`document:${doc.id}`) ?? null,
  }));
  const characters = Object.values(state.components.char?.items ?? {}).map((char): AddMenuItem => ({
    key: `character:${char.id}`,
    kind: "character",
    id: char.id,
    label: char.name,
    nodeId: graph.entityNodes.get(`character:${char.id}`) ?? null,
  }));
  const locations = Object.values(state.components.loc?.items ?? {}).map((loc): AddMenuItem => ({
    key: `location:${loc.id}`,
    kind: "location",
    id: loc.id,
    label: loc.name,
    nodeId: graph.entityNodes.get(`location:${loc.id}`) ?? null,
  }));
  const styles = Object.values(state.components.style?.items ?? {}).map((style): AddMenuItem => ({
    key: `style:${style.id}`,
    kind: "style",
    id: style.id,
    label: style.name,
    nodeId: graph.entityNodes.get(`style:${style.id}`) ?? null,
  }));
  const timelines = (state.components.timeline?.timelines ?? []).map((tl): AddMenuItem => ({
    key: `timeline:${tl.id}`,
    kind: "timeline",
    id: tl.id,
    label: tl.name.trim() !== "" ? tl.name : strings.node.untitledTimeline(tl.id),
    nodeId: graph.entityNodes.get(`timeline:${tl.id}`) ?? null,
  }));
  const assetMetaByKey = new Map<string, ProjectAsset>(
    state.assets.map((asset) => [String(asset.id), asset]),
  );
  const assets = Object.entries(state.components.asset?.items ?? {}).map(
    ([assetId]): AddMenuItem => {
      const file = assetMetaByKey.get(assetId);
      return {
        key: `asset:${assetId}`,
        kind: "asset",
        id: assetId,
        label: file?.name ?? assetId.slice(0, 8),
        nodeId: Object.hasOwn(graph.assetNodes, assetId)
          ? (graph.assetNodes[assetId] ?? null)
          : null,
      };
    },
  );
  return [
    { id: "documents", label: strings.addMenu.sections.documents, items: docs },
    { id: "characters", label: strings.addMenu.sections.characters, items: characters },
    { id: "locations", label: strings.addMenu.sections.locations, items: locations },
    { id: "styles", label: strings.addMenu.sections.styles, items: styles },
    { id: "timelines", label: strings.addMenu.sections.timelines, items: timelines },
    { id: "assets", label: strings.addMenu.sections.assets, items: assets },
  ].filter((section) => section.items.length > 0);
}

/** Check whether a canvas node shows a timeline (`timeline.create` records lack an editor target unless opened in timeline screen). */
export function isTimelineRenameBlocked(kind: string): boolean {
  return kind === CANVAS_NODE_KINDS.timeline;
}

/** Target view navigation metadata for `"화면에서 열기"` & `"채팅에 인용"`. */
export function targetForNode(
  node: Pick<CanvasNodeView, "kind" | "itemId" | "record" | "node" | "assets" | "title">,
): {
  cite: { kind: string; id: string; label: string } | null;
  screen: { viewId: string; target?: Readonly<Record<string, unknown>> } | null;
} {
  if (node.kind === CANVAS_NODE_KINDS.document && node.itemId !== null) {
    return {
      cite: { kind: "document", id: node.itemId, label: node.title },
      screen: { viewId: DOCUMENT_VIEW_ID, target: { documentId: node.itemId } },
    };
  }
  if (node.kind === CANVAS_NODE_KINDS.character && node.itemId !== null) {
    return {
      cite: { kind: "character", id: node.itemId, label: node.title },
      screen: { viewId: CHARACTER_VIEW_ID, target: { characterId: node.itemId } },
    };
  }
  if (node.kind === CANVAS_NODE_KINDS.location && node.itemId !== null) {
    const preview = node.assets[0];
    return {
      cite: { kind: "location", id: node.itemId, label: node.title },
      screen:
        preview === undefined ? null : { viewId: GALLERY_VIEW_ID, target: { assetId: preview } },
    };
  }
  if (node.kind === CANVAS_NODE_KINDS.style && node.itemId !== null) {
    const preview = node.assets[0];
    return {
      cite: { kind: "style", id: node.itemId, label: node.title },
      screen:
        preview === undefined ? null : { viewId: GALLERY_VIEW_ID, target: { assetId: preview } },
    };
  }
  if (node.kind === CANVAS_NODE_KINDS.asset && node.node.asset !== undefined) {
    return {
      cite: { kind: "asset", id: node.node.asset, label: node.title },
      screen: { viewId: GALLERY_VIEW_ID, target: { assetId: node.node.asset } },
    };
  }
  if (node.kind === CANVAS_NODE_KINDS.generation) {
    return {
      cite: { kind: "record", id: node.record.id, label: node.title },
      screen: { viewId: GENERATION_VIEW_ID, target: { recordId: node.record.id } },
    };
  }
  if (node.kind === CANVAS_NODE_KINDS.timeline && node.itemId !== null) {
    return {
      cite: { kind: "timeline", id: node.itemId, label: node.title },
      screen: { viewId: TIMELINE_VIEW_ID, target: { timelineId: node.itemId } },
    };
  }
  const output = node.assets[0];
  return {
    cite: { kind: "record", id: node.record.id, label: node.title },
    screen: output === undefined ? null : { viewId: "cs-gallery", target: { assetId: output } },
  };
}
