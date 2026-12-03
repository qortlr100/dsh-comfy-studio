/**
 * Pure reducer of the `canvas` slice (`@cs/canvas/reducer`). Replays every record in the project's
 * active history chain, oldest first, applying:
 * 1. Finished entity/asset deletions (removes deleted entity or placed-asset nodes).
 * 2. `based_on` version stacking (appends retakes/revisions onto the existing node in any status).
 * 3. Registered entity update operations (appends revisions to matching `(kind, item_id)` nodes).
 * 4. Registered `NodeMaker` creation operations (creates nodes in the first free cell of `column`).
 * 5. Finished `canvas.place` records (places existing entities or assets idempotently).
 * 6. Finished `canvas.node_remove` records (takes nodes off the canvas without deleting data).
 * 7. Finished `canvas.node_rename` records (sets or clears a custom label).
 * 8. Finished `canvas.node_position` records (updates coordinates and frame size).
 *
 * Follows DreamVerse `@dv/canvas/reducer` (MIT, commit ec0ac62760) adapted for entity `item_id`
 * continuity, unified `canvas.place`, and zero type assertions; see `THIRD_PARTY_NOTICES.md`.
 *
 * @module @cs/canvas/reducer
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import { z as zod } from "zod";
import type { AssetId, ProjectRecord, RecordId, Reducer } from "@cs/project/types";
import {
  CANVAS_LIMITS,
  CANVAS_NODE_KINDS,
  CANVAS_OPERATIONS,
  type CanvasNode,
  type CanvasState,
  type NodeId,
  type NodeMaker,
  type NodePosition,
} from "./types.ts";

/** Width of one layout column in canvas units. */
export const COLUMN = 260;
/** Height of one layout row in canvas units (including caption spacing). */
export const ROW = 210;
/** Rows per column before continuing in the next sub-column to the right. */
const ROWS = 6;
/** Sub-column stride in columns when a column fills beyond `ROWS`. */
const COLUMN_STRIDE = 4;
/** Caption height above a node frame in canvas units. */
const CAPTION = 20;
/** Cascade offset applied when multiple assets are dropped at one explicit spot. */
const MULTI_PLACE_STEP = 32;

const CANVAS_OWN_OPERATIONS: ReadonlySet<string> = new Set([
  CANVAS_OPERATIONS.position,
  CANVAS_OPERATIONS.remove,
  CANVAS_OPERATIONS.rename,
  CANVAS_OPERATIONS.place,
]);

const placedItemSchema = zod.object({
  kind: zod.string().min(1),
  item_id: zod.string().min(1),
  label: zod.string(),
  record_id: zod.string().min(1),
  assets: zod.array(zod.string()),
});

const nodesParamSchema = zod.array(zod.string());

/** Registry queries read by {@link canvasReducer}. */
export interface CanvasRegistrations {
  maker(operation: string): NodeMaker | undefined;
  updater(operation: string): NodeMaker | undefined;
  deleter(operation: string): NodeMaker | undefined;
  isAssetDelete(operation: string): boolean;
  renameOperation(kind: string): string | undefined;
  size(kind: string): NodeMaker["size"];
  placeableColumn(kind: string): number;
}

/** @returns an empty `canvas` slice before any record. */
export function emptySlice(): CanvasState {
  return { nodes: {}, order: [], assets: {} };
}

/**
 * Normalize a canvas node label: collapse line breaks to single spaces and trim; empty/null becomes `null`.
 * @param value - raw `name` parameter.
 */
export function nodeName(value: unknown): string | null {
  const name = typeof value === "string" ? value.replace(/\s*[\r\n]+\s*/gu, " ").trim() : "";
  return name === "" ? null : name;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * First grid cell in `of.column` (spilling into sub-columns `COLUMN_STRIDE` columns right after `ROWS`)
 * that does not overlap any existing node's bounding box (including its 20-unit caption).
 */
export function freeRow(
  slice: CanvasState,
  of: { column: number; kind: string },
  registered: Pick<CanvasRegistrations, "size">,
): NodePosition {
  const box = (
    kind: string,
    width: number | null,
    height: number | null,
  ): { width: number; height: number } => {
    const size = registered.size(kind);
    return {
      width: width ?? size?.width ?? COLUMN,
      height:
        height === null ? (size === undefined ? ROW : size.height + CAPTION) : height + CAPTION,
    };
  };
  const boxes = Object.values(slice.nodes).map(({ kind, position: at }) => ({
    x: at.x,
    y: at.y,
    ...box(kind, at.width, at.height),
  }));
  const own = box(of.kind, null, null);
  const covered = (x: number, y: number): boolean =>
    boxes.some(
      (each) =>
        each.x < x + own.width &&
        x < each.x + each.width &&
        each.y < y + own.height &&
        y < each.y + each.height,
    );
  const startColumn = Math.max(0, Math.floor(of.column));
  for (let x = startColumn * COLUMN; ; x += COLUMN_STRIDE * COLUMN) {
    for (let y = 0; y < ROWS * ROW; y += ROW) {
      if (!covered(x, y)) return { x, y, width: null, height: null };
    }
  }
}

function nodeOfVersion(slice: CanvasState, record: RecordId): NodeId | undefined {
  return slice.order.find((id) => slice.nodes[id]?.versions.includes(record) === true);
}

function nodeOfItem(slice: CanvasState, kind: string, itemId: string): NodeId | undefined {
  return slice.order.find((id) => {
    const node = slice.nodes[id];
    return node?.kind === kind && node.item_id === itemId;
  });
}

function withoutNode(assets: CanvasState["assets"], node: NodeId): CanvasState["assets"] {
  return Object.fromEntries(Object.entries(assets).filter(([, shown]) => shown !== node));
}

function showing(
  assets: CanvasState["assets"],
  node: NodeId,
  shown: readonly AssetId[],
): CanvasState["assets"] {
  const next = withoutNode(assets, node);
  for (const asset of shown) next[asset] = node;
  return next;
}

function added(
  slice: CanvasState,
  id: NodeId,
  node: CanvasNode,
  shown: readonly AssetId[],
): CanvasState {
  return {
    nodes: { ...slice.nodes, [id]: node },
    order: [...slice.order, id],
    assets: showing(slice.assets, id, shown),
  };
}

function removeNodes(slice: CanvasState, removed: ReadonlySet<string>): CanvasState {
  if (removed.size === 0) return slice;
  let assets = slice.assets;
  for (const id of removed) assets = withoutNode(assets, brandString<NodeId>(id));
  const nodes: Record<string, CanvasNode> = {};
  for (const [id, node] of Object.entries(slice.nodes)) {
    if (!removed.has(id)) nodes[id] = node;
  }
  return {
    nodes,
    order: slice.order.filter((id) => !removed.has(id)),
    assets,
  };
}

function inputAssets(record: ProjectRecord): AssetId[] {
  const seen = new Set<AssetId>();
  const out: AssetId[] = [];
  for (const input of record.inputs) {
    if (
      input.role === "asset" &&
      input.resolved_asset !== null &&
      !seen.has(input.resolved_asset)
    ) {
      seen.add(input.resolved_asset);
      out.push(input.resolved_asset);
    }
  }
  return out;
}

function appendVersion(
  slice: CanvasState,
  nodeId: NodeId,
  recordId: RecordId,
  shown: readonly AssetId[],
): CanvasState {
  const existing = slice.nodes[nodeId];
  if (existing === undefined) return slice;
  const versions = existing.versions.includes(recordId)
    ? existing.versions
    : [...existing.versions, recordId];
  const nextAssets = shown.length > 0 ? showing(slice.assets, nodeId, shown) : slice.assets;
  return {
    ...slice,
    nodes: { ...slice.nodes, [nodeId]: { ...existing, versions } },
    assets: nextAssets,
  };
}

function applyDelete(
  slice: CanvasState,
  record: ProjectRecord,
  registered: CanvasRegistrations,
  operation: string,
): CanvasState | null {
  if (record.status !== "done") return null;
  if (registered.isAssetDelete(operation)) {
    const deleted = new Set(inputAssets(record));
    if (deleted.size === 0) return slice;
    const removedNodes = new Set<string>();
    for (const id of slice.order) {
      const node = slice.nodes[id];
      if (
        node?.kind === CANVAS_NODE_KINDS.asset &&
        node.asset !== undefined &&
        deleted.has(node.asset)
      ) {
        removedNodes.add(id);
      }
    }
    const pruned = removeNodes(slice, removedNodes);
    const remainingAssets: Record<string, NodeId> = {};
    for (const [asset, owner] of Object.entries(pruned.assets)) {
      if (!deleted.has(brandString<AssetId>(asset))) remainingAssets[asset] = owner;
    }
    return { ...pruned, assets: remainingAssets };
  }
  const deleter = registered.deleter(operation);
  if (deleter === undefined) return null;
  const ids = deleter.deletedItemIds?.(record) ?? [];
  if (ids.length === 0) return slice;
  const deletedSet = new Set(ids);
  const removedNodes = new Set<string>();
  for (const id of slice.order) {
    const node = slice.nodes[id];
    if (node?.kind === deleter.kind && node.item_id !== undefined && deletedSet.has(node.item_id)) {
      removedNodes.add(id);
    }
  }
  return removeNodes(slice, removedNodes);
}

function applyPlace(
  slice: CanvasState,
  record: ProjectRecord,
  registered: CanvasRegistrations,
): CanvasState {
  const explicitX = finiteNumber(record.params["x"]);
  const explicitY = finiteNumber(record.params["y"]);
  const placedParsed = placedItemSchema.safeParse(record.report?.["placed"]);
  if (placedParsed.success) {
    const placed = placedParsed.data;
    if (nodeOfItem(slice, placed.kind, placed.item_id) !== undefined) return slice;
    const column = registered.placeableColumn(placed.kind);
    const cell = freeRow(slice, { kind: placed.kind, column }, registered);
    const at: NodePosition = {
      x: explicitX ?? cell.x,
      y: explicitY ?? cell.y,
      width: null,
      height: null,
    };
    const node: CanvasNode = {
      kind: placed.kind,
      name: null,
      versions: [brandString<RecordId>(placed.record_id)],
      item_id: placed.item_id,
      position: at,
    };
    return added(
      slice,
      brandString<NodeId>(record.id),
      node,
      placed.assets.map((asset) => brandString<AssetId>(asset)),
    );
  }

  let next = slice;
  let placedIndex = 0;
  for (const asset of inputAssets(record)) {
    const alreadyOwned =
      Object.hasOwn(next.assets, asset) ||
      next.order.some((nodeId) => next.nodes[nodeId]?.asset === asset);
    if (alreadyOwned) continue;
    const count = next.order.filter(
      (id) => String(id) === record.id || String(id).startsWith(`${record.id}.`),
    ).length;
    const id = brandString<NodeId>(count === 0 ? record.id : `${record.id}.${String(count + 1)}`);
    let at: NodePosition;
    if (explicitX !== undefined && explicitY !== undefined) {
      at = {
        x: explicitX + placedIndex * MULTI_PLACE_STEP,
        y: explicitY + placedIndex * MULTI_PLACE_STEP,
        width: null,
        height: null,
      };
    } else {
      const cell = freeRow(next, { kind: CANVAS_NODE_KINDS.asset, column: 1 }, registered);
      at = {
        x: explicitX ?? cell.x,
        y: explicitY ?? cell.y,
        width: null,
        height: null,
      };
    }
    const node: CanvasNode = {
      kind: CANVAS_NODE_KINDS.asset,
      name: null,
      versions: [record.id],
      asset,
      position: at,
    };
    next = added(next, id, node, [asset]);
    placedIndex += 1;
  }
  return next;
}

function applyRemove(slice: CanvasState, record: ProjectRecord): CanvasState {
  const parsed = nodesParamSchema.safeParse(record.params["nodes"]);
  if (!parsed.success) return slice;
  return removeNodes(slice, new Set(parsed.data));
}

function applyPosition(slice: CanvasState, record: ProjectRecord): CanvasState {
  const rawMoves = record.params["moves"];
  const entries: readonly unknown[] = Array.isArray(rawMoves) ? rawMoves : [record.params];
  const nextNodes: Record<string, CanvasNode> = { ...slice.nodes };
  let changed = false;

  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const rawNode = "node" in entry ? entry.node : undefined;
    if (typeof rawNode !== "string" || !Object.hasOwn(nextNodes, rawNode)) continue;
    const node = nextNodes[rawNode];
    if (node === undefined) continue;
    const x = finiteNumber("x" in entry ? entry.x : undefined);
    const y = finiteNumber("y" in entry ? entry.y : undefined);
    const width = finiteNumber("width" in entry ? entry.width : undefined);
    const height = finiteNumber("height" in entry ? entry.height : undefined);
    const at: NodePosition = {
      x: x ?? node.position.x,
      y: y ?? node.position.y,
      width: width !== undefined && width > 0 ? width : node.position.width,
      height: height !== undefined && height > 0 ? height : node.position.height,
    };
    nextNodes[rawNode] = { ...node, position: at };
    changed = true;
  }

  return changed ? { ...slice, nodes: nextNodes } : slice;
}

function applyRename(
  slice: CanvasState,
  record: ProjectRecord,
  registered: CanvasRegistrations,
): CanvasState {
  const rawNode = record.params["node"];
  if (typeof rawNode !== "string" || !Object.hasOwn(slice.nodes, rawNode)) return slice;
  const node = slice.nodes[rawNode];
  if (node === undefined) return slice;
  const name = nodeName(record.params["name"]);
  if (name !== null && registered.renameOperation(node.kind) !== undefined) return slice;
  return { ...slice, nodes: { ...slice.nodes, [rawNode]: { ...node, name } } };
}

/**
 * Build the `canvas` slice reducer against live producer registrations.
 * @param registered - producer makers, updaters, deleters, sizes, and placeable columns.
 */
export function canvasReducer(registered: CanvasRegistrations): Reducer<"canvas"> {
  return {
    initial: emptySlice,
    reduce(slice, record) {
      const current = slice ?? emptySlice();
      const operation = record.operation ?? "";

      const afterDelete = applyDelete(current, record, registered, operation);
      if (afterDelete !== null) return afterDelete;

      const maker = registered.maker(operation);
      const versioned = !CANVAS_OWN_OPERATIONS.has(operation);
      const base =
        versioned && record.based_on !== null ? nodeOfVersion(current, record.based_on) : undefined;
      const baseNode = base === undefined ? undefined : current.nodes[base];
      if (
        base !== undefined &&
        baseNode !== undefined &&
        (maker === undefined || maker.kind === baseNode.kind)
      ) {
        const shown = maker?.outputsOf?.(record) ?? record.outputs;
        return appendVersion(current, base, record.id, shown);
      }

      if (record.status === "done") {
        const updater = registered.updater(operation);
        if (updater !== undefined) {
          const itemId = updater.updatedItemId?.(record) ?? null;
          if (itemId !== null) {
            const targetNode = nodeOfItem(current, updater.kind, itemId);
            if (targetNode !== undefined) {
              const shown = updater.outputsOf?.(record) ?? [];
              return appendVersion(current, targetNode, record.id, shown);
            }
          }
          return current;
        }
      }

      if (maker !== undefined && maker.makes?.(record) !== false) {
        const itemId = maker.itemId?.(record) ?? null;
        if (itemId !== null) {
          const existingNode = nodeOfItem(current, maker.kind, itemId);
          if (existingNode !== undefined) {
            const shown = maker.outputsOf?.(record) ?? record.outputs;
            return appendVersion(current, existingNode, record.id, shown);
          }
        }
        const made: CanvasNode = {
          kind: maker.kind,
          name: null,
          versions: [record.id],
          ...(itemId === null ? {} : { item_id: itemId }),
          position: freeRow(current, maker, registered),
        };
        const shown = maker.outputsOf?.(record) ?? record.outputs;
        return added(current, brandString<NodeId>(record.id), made, shown);
      }

      if (record.status !== "done") return current;
      if (operation === CANVAS_OPERATIONS.place) return applyPlace(current, record, registered);
      if (operation === CANVAS_OPERATIONS.remove) return applyRemove(current, record);
      if (operation === CANVAS_OPERATIONS.rename) return applyRename(current, record, registered);
      return operation === CANVAS_OPERATIONS.position ? applyPosition(current, record) : current;
    },
    mentions(slice) {
      const current = slice ?? emptySlice();
      const assets = new Set<AssetId>();
      for (const id of current.order) {
        const asset = current.nodes[id]?.asset;
        if (asset !== undefined) assets.add(asset);
      }
      return [...assets];
    },
    agentSummary(slice) {
      const current = slice ?? emptySlice();
      if (current.order.length === 0) return {};
      const shownIds = current.order.slice(0, CANVAS_LIMITS.summaryItems);
      const canvas = shownIds.flatMap((id) => {
        const node = current.nodes[id];
        if (node === undefined) return [];
        const { x, y, width, height } = node.position;
        const shown = node.versions.at(-1) ?? null;
        return [
          {
            node: id,
            kind: node.kind,
            name: node.name,
            ...(node.item_id === undefined ? {} : { item_id: node.item_id }),
            shown,
            versions: node.versions.length,
            x,
            y,
            width,
            height,
          },
        ];
      });
      if (canvas.length === 0) return {};
      const more = current.order.length - shownIds.length;
      return {
        canvas,
        ...(more > 0 ? { canvas_more: more } : {}),
      };
    },
  };
}
