/**
 * Client-safe types of the Canvas feature component (`@cs/canvas/types`): the `canvas` state slice,
 * producer registrations (`NodeMaker`, `PlaceableSpec`), operation constants, and `@cs/project/types`
 * slice augmentation. Imports no host modules so browser bundles can read it safely.
 *
 * Follows DreamVerse `@dv/canvas/types` (MIT, commit ec0ac62760) with entity `item_id` tracking and
 * unified `canvas.place`; see `THIRD_PARTY_NOTICES.md`.
 *
 * @module @cs/canvas/types
 */
import type { Branded } from "@deepseek-ai/dsh-brand";
import type { AssetId, ProjectRecord, ProjectState, RecordId } from "@cs/project/types";

/** The component key, operation prefix, and state slice key under `ProjectState.components`. */
export const CANVAS_COMPONENT = "canvas";

/** All operations owned by `@cs/canvas`. */
export const CANVAS_OPERATIONS = {
  position: "canvas.node_position",
  remove: "canvas.node_remove",
  rename: "canvas.node_rename",
  place: "canvas.place",
} as const;

/** Canonical canvas node kinds registered by built-in Studio components. */
export const CANVAS_NODE_KINDS = {
  document: "document",
  character: "character",
  location: "location",
  style: "style",
  asset: "asset",
  generation: "generation",
  image: "image",
  blender: "blender",
  speech: "speech",
  timeline: "timeline",
} as const;

/** Node kinds that `canvas.place` can accept via `kind` + `item`. */
export const CANVAS_PLACEABLE_KINDS = [
  "asset",
  "document",
  "character",
  "location",
  "style",
  "timeline",
] as const;

/** Limits enforced on canvas parameters and agent summaries. */
export const CANVAS_LIMITS = {
  /** Maximum characters of a user-assigned canvas node label (`canvas.node_rename`). */
  nameChars: 80,
  /** Maximum nodes listed directly in `agentSummary`. */
  summaryItems: 40,
  /** Maximum distinct assets placed by a single `canvas.place` call. */
  placeAssets: 24,
  /** Maximum node position entries in one atomic `canvas.node_position` batch call. */
  moveNodes: 500,
} as const;

/** Identifier of a node in `CanvasState`. */
export type NodeId = Branded<"CsCanvasNodeId">;

/** Position and frame size in canvas units (`y` grows downward, `width`/`height` exclude the 20-unit caption). */
export interface NodePosition {
  x: number;
  y: number;
  width: number | null;
  height: number | null;
}

/** One node on the project canvas. */
export interface CanvasNode {
  /** Renderer kind key (e.g. `document`, `character`, `generation`, `asset`, `timeline`). */
  kind: string;
  /** Optional custom label; null lets the view display the item/operation title. */
  name: string | null;
  /** Records belonging to this node, oldest first; the newest is rendered on the card face. */
  versions: RecordId[];
  /** Canonical item ID for stateful entities (`doc`, `char`, `loc`, `style`, `timeline`) so edits join this node. */
  item_id?: string;
  /** Placed asset ID for `kind === "asset"` placement nodes. */
  asset?: AssetId;
  position: NodePosition;
}

/** State slice stored under `ProjectState.components.canvas`. */
export interface CanvasState {
  nodes: Record<string, CanvasNode>;
  /** Node IDs in creation order. */
  order: NodeId[];
  /** Asset ID -> owning node ID (either `node.asset` or newest version's output asset). */
  assets: Record<string, NodeId>;
}

/**
 * Producer declaration for operations whose records automatically create/update/delete canvas nodes.
 */
export interface NodeMaker {
  /** Operation names whose records create a node of `kind` when not already versioned onto a node. */
  operations: readonly string[];
  kind: string;
  /** Initial auto-layout column (0 leftmost). */
  column: number;
  /** Default frame size (excluding caption) avoided by `freeRow`. */
  size?: { width: number; height: number };
  /** Whether a creation record makes a node; absent creates on any status. */
  makes?(record: ProjectRecord): boolean;
  /** Extract canonical item ID from a creation record so subsequent updates/deletes target the same node. */
  itemId?(record: ProjectRecord): string | null;
  /** Additional operations that append a revision to an existing node matching `(kind, updatedItemId)`. */
  updateOperations?: readonly string[];
  /** Extract canonical item ID from an update record's report/params. */
  updatedItemId?(record: ProjectRecord): string | null;
  /** Operations whose finished record removes the canvas node matching `(kind, deletedItemIds)`. */
  deleteOperations?: readonly string[];
  /** Extract deleted item IDs from a delete record. */
  deletedItemIds?(record: ProjectRecord): readonly string[];
  /** Custom asset outputs attached to a record for `slice.assets`; defaults to `record.outputs`. */
  outputsOf?(record: ProjectRecord): readonly AssetId[];
  /** Operation that renames the underlying item (e.g. `timeline.rename`); blocks `canvas.node_rename`. */
  renameOperation?: string;
}

/**
 * Declaration for an entity kind (`document`, `character`, `location`, `style`, `timeline`) that can be
 * placed back onto the canvas by `canvas.place`.
 */
export interface PlaceableSpec {
  kind: string;
  column: number;
  size?: { width: number; height: number };
  renameOperation?: string;
  /** Resolve an ID or name in `state` to the canonical item metadata needed to create a canvas node. */
  resolve(
    state: ProjectState,
    idOrName: string,
  ): {
    itemId: string;
    label: string;
    recordId: RecordId;
    assets?: readonly AssetId[];
  } | null;
}

/** Report stored on a `canvas.place` record when placing a non-asset project entity. */
export interface PlacedItemReport {
  kind: string;
  item_id: string;
  label: string;
  record_id: RecordId;
  assets: AssetId[];
}

declare module "@cs/project/types" {
  interface ComponentStates {
    /** Nodes, order, and shown-asset mapping of the project canvas (`@cs/canvas`). */
    canvas?: CanvasState;
  }
}
