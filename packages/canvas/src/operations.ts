/**
 * The four operations owned by `@cs/canvas`:
 * - `canvas.node_position` (`agent: "run"`): move and/or resize one node.
 * - `canvas.node_rename` (`agent: "run"`): set or clear the custom label of a node.
 * - `canvas.node_remove` (`agent: "propose"`): remove nodes from the canvas without deleting assets or items.
 * - `canvas.place` (`agent: "run"`): place existing assets or project entities (`document`, `character`,
 *   `location`, `style`, `timeline`) onto the canvas.
 *
 * Follows DreamVerse `@dv/canvas` (MIT, commit ec0ac62760) with `agent: "propose"` on removal and
 * unified `canvas.place`; see `THIRD_PARTY_NOTICES.md`.
 *
 * @module @cs/canvas/operations
 */
import { ProjectError, toolNameOf, type OperationSpec } from "@cs/project";
import type {
  AssetId,
  AssetStore,
  OperationResult,
  ProjectRecord,
  ProjectState,
  RecordInputRef,
  RunRequest,
} from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { z as zod } from "zod";
import { emptySlice, nodeName } from "./reducer.ts";
import { OPERATION_LABELS } from "./strings.ts";
import {
  CANVAS_COMPONENT,
  CANVAS_LIMITS,
  CANVAS_OPERATIONS,
  CANVAS_PLACEABLE_KINDS,
  type CanvasState,
  type NodeId,
  type PlaceableSpec,
  type PlacedItemReport,
} from "./types.ts";

/** Host dependencies injected into the canvas operations. */
export interface CanvasOperationDeps {
  /** Lookup the operation that renames items shown by `kind`, or undefined. */
  renameOperation(kind: string): string | undefined;
  /** Lookup a placeable entity resolver by `kind`, or undefined. */
  placeable(kind: string): PlaceableSpec | undefined;
  /** Registered placeable kind names. */
  placeableKinds(): readonly string[];
  /** Asset store access for checking asset existence on `canvas.place`. */
  assets(): Pick<AssetStore, "has" | "path">;
}

const BASE = {
  component: CANVAS_COMPONENT,
  version: "1",
  deterministic: false,
  resource: "none",
} as const;

const singleMoveSchema = zod.object({
  node: zod.string().min(1),
  x: zod.number().finite().optional(),
  y: zod.number().finite().optional(),
  width: zod.number().finite().optional(),
  height: zod.number().finite().optional(),
});

const positionParamsSchema = zod.object({
  node: zod.string().min(1).optional(),
  x: zod.number().finite().optional(),
  y: zod.number().finite().optional(),
  width: zod.number().finite().optional(),
  height: zod.number().finite().optional(),
  moves: zod.array(singleMoveSchema).min(1).max(CANVAS_LIMITS.moveNodes).optional(),
});

const renameParamsSchema = zod.object({
  node: zod.string().min(1),
  name: zod.string().nullable(),
});

const removeParamsSchema = zod.object({
  nodes: zod.array(zod.string().min(1)),
});

const placeParamsSchema = zod.object({
  kind: zod.string().min(1).optional(),
  item: zod.string().min(1).optional(),
  assets: zod.array(zod.string().min(1)).max(CANVAS_LIMITS.placeAssets).optional(),
  x: zod.number().finite().optional(),
  y: zod.number().finite().optional(),
});

function parseParams<T>(schema: zod.ZodType<T>, raw: Record<string, unknown>): T {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : ` (${issue.path.join(".")})`;
  throw new ProjectError(
    "invalid_params",
    `The parameters are not valid${where}${issue === undefined ? "" : `: ${issue.message}`}.`,
  );
}

function sliceOf(state: ProjectState): CanvasState {
  return state.components.canvas ?? emptySlice();
}

function knownNodes(state: ProjectState): string {
  const known = sliceOf(state).order.join(", ");
  return known === "" ? "none" : known;
}

function isInAssetLibrary(state: ProjectState, asset: AssetId): boolean {
  const slice: unknown = Reflect.get(state.components, "asset");
  if (typeof slice !== "object" || slice === null) return true;
  const items: unknown = Reflect.get(slice, "items");
  if (typeof items !== "object" || items === null) return true;
  return Object.hasOwn(items, asset);
}

function unresolvablePlaceInput(): ProjectError {
  return new ProjectError(
    "invalid_inputs",
    "An asset input does not name an asset in this project. Pass asset IDs in `assets` or `inputs.asset`.",
  );
}

function resolvePlaceInputAssets(
  request: Pick<RunRequest, "inputs">,
  state: ProjectState,
  deps: Pick<CanvasOperationDeps, "assets">,
): AssetId[] {
  const store = deps.assets();
  const seen = new Set<AssetId>();
  const resolved: AssetId[] = [];
  for (const input of request.inputs) {
    if (input.role !== "asset") continue;
    const ref = input.ref;
    let asset: AssetId;
    if ("asset" in ref) {
      asset = ref.asset;
    } else if ("record" in ref) {
      const producer = state.components.proj.records.find((record) => record.id === ref.record);
      const output = producer?.outputs[ref.output];
      if (output === undefined) throw unresolvablePlaceInput();
      asset = output;
    } else {
      throw unresolvablePlaceInput();
    }
    if (!store.has(asset)) {
      throw new ProjectError(
        "invalid_inputs",
        `Asset ${String(asset).slice(0, 8)} does not exist.`,
      );
    }
    if (!isInAssetLibrary(state, asset)) {
      throw new ProjectError(
        "invalid_inputs",
        `Asset ${String(asset).slice(0, 8)} is not in this project's asset library.`,
      );
    }
    if (!seen.has(asset)) {
      seen.add(asset);
      resolved.push(asset);
    }
  }
  return resolved;
}

function existingEntityNode(slice: CanvasState, kind: string, itemId: string): NodeId | undefined {
  return slice.order.find((id) => {
    const node = slice.nodes[id];
    return node?.kind === kind && node.item_id === itemId;
  });
}

function existingAssetNode(slice: CanvasState, asset: AssetId): NodeId | undefined {
  if (Object.hasOwn(slice.assets, asset)) return slice.assets[asset];
  return slice.order.find((id) => slice.nodes[id]?.asset === asset);
}

function checkSingleMove(
  move: zod.infer<typeof singleMoveSchema>,
  slice: CanvasState,
  state: ProjectState,
): void {
  if (!Object.hasOwn(slice.nodes, move.node)) {
    throw new ProjectError(
      "invalid_params",
      `The canvas has no node ${move.node}. Its nodes are: ${knownNodes(state)}.`,
    );
  }
  if (
    move.x === undefined &&
    move.y === undefined &&
    move.width === undefined &&
    move.height === undefined
  ) {
    throw new ProjectError("invalid_params", "Give at least one of x, y, width, and height.");
  }
  if (move.width !== undefined && !(move.width > 0)) {
    throw new ProjectError("invalid_params", "width must be more than 0.");
  }
  if (move.height !== undefined && !(move.height > 0)) {
    throw new ProjectError("invalid_params", "height must be more than 0.");
  }
}

function positionOperation(): OperationSpec {
  return {
    ...BASE,
    name: CANVAS_OPERATIONS.position,
    label: OPERATION_LABELS.position,
    description:
      "Move or resize one canvas node (`node` + coordinates) or multiple nodes atomically (`moves` array): give new " +
      "x and y (top-left corner of the node including its 20-unit caption) and/or new frame width and height " +
      "(excluding caption; canvas units, y grows downward). Fields left out keep their current values. Undo reverts it.",
    params: {
      node: {
        type: "string",
        description:
          "The node ID from cs_canvas_read or the project summary (for single-node updates).",
      },
      x: { type: "number", description: "New left edge of the node." },
      y: { type: "number", description: "New top edge of the node." },
      width: { type: "number", description: "New frame width (> 0)." },
      height: { type: "number", description: "New frame height (> 0)." },
      moves: {
        type: "array",
        description:
          "Multiple node position updates applied in one atomic step (cannot be combined with top-level node/x/y/width/height).",
        items: {
          type: "object",
          properties: {
            node: { type: "string", required: true, description: "Target node ID." },
            x: { type: "number", description: "New left edge of the node." },
            y: { type: "number", description: "New top edge of the node." },
            width: { type: "number", description: "New frame width (> 0)." },
            height: { type: "number", description: "New frame height (> 0)." },
          },
          additionalProperties: false,
        },
      },
    },
    inputs: {},
    outputs: [],
    agent: "run",
    summarize: (record) => {
      const rawMoves = record.params["moves"];
      if (Array.isArray(rawMoves) && rawMoves.length !== 1) {
        return `moved ${String(rawMoves.length)} nodes`;
      }
      const target: unknown = Array.isArray(rawMoves) ? rawMoves[0] : record.params;
      const nodeId =
        typeof target === "object" && target !== null && "node" in target
          ? String(target.node)
          : "";
      const resized =
        typeof target === "object" &&
        target !== null &&
        (("width" in target && target.width !== undefined) ||
          ("height" in target && target.height !== undefined));
      return `${resized ? "resized" : "moved"} node ${nodeId}`;
    },
    precondition(request, state) {
      const params = parseParams(positionParamsSchema, request.params);
      const slice = sliceOf(state);
      if (params.moves !== undefined) {
        if (
          params.node !== undefined ||
          params.x !== undefined ||
          params.y !== undefined ||
          params.width !== undefined ||
          params.height !== undefined
        ) {
          throw new ProjectError(
            "invalid_params",
            "Give either `moves` or top-level `node`/coordinates, not both.",
          );
        }
        const seen = new Set<string>();
        for (const move of params.moves) {
          if (seen.has(move.node)) {
            throw new ProjectError("invalid_params", `Duplicate node ${move.node} in \`moves\`.`);
          }
          seen.add(move.node);
          checkSingleMove(move, slice, state);
        }
        return Promise.resolve();
      }
      if (params.node === undefined) {
        throw new ProjectError("invalid_params", "Give `node` or `moves`.");
      }
      checkSingleMove(
        {
          node: params.node,
          x: params.x,
          y: params.y,
          width: params.width,
          height: params.height,
        },
        slice,
        state,
      );
      return Promise.resolve();
    },
    execute: () => Promise.resolve({ outputs: [] }),
  };
}

function renameOperation(deps: Pick<CanvasOperationDeps, "renameOperation">): OperationSpec {
  return {
    ...BASE,
    name: CANVAS_OPERATIONS.rename,
    label: OPERATION_LABELS.rename,
    description:
      `Set or clear the canvas label of one node (at most ${String(CANVAS_LIMITS.nameChars)} characters). ` +
      "Empty or null clears the label back to the default title. Nodes whose underlying item owns its name " +
      "(such as a timeline) cannot be renamed here.",
    params: {
      node: {
        type: "string",
        required: true,
        description: "The node ID from cs_canvas_read or the project summary.",
      },
      name: {
        oneOf: [{ type: "string" }, { type: "null" }],
        required: true,
        description: "The new canvas label; empty string or null clears it.",
      },
    },
    inputs: {},
    outputs: [],
    agent: "run",
    summarize: (record) => {
      const name = nodeName(record.params["name"]);
      return name === null
        ? `cleared the name of node ${String(record.params["node"])}`
        : `renamed node ${String(record.params["node"])} to ${JSON.stringify(name)}`;
    },
    precondition(request, state) {
      const params = parseParams(renameParamsSchema, request.params);
      const slice = sliceOf(state);
      const node = Object.hasOwn(slice.nodes, params.node) ? slice.nodes[params.node] : undefined;
      if (node === undefined) {
        throw new ProjectError(
          "invalid_params",
          `The canvas has no node ${params.node}. Its nodes are: ${knownNodes(state)}.`,
        );
      }
      const name = nodeName(params.name);
      const length = name?.length ?? 0;
      if (length > CANVAS_LIMITS.nameChars) {
        throw new ProjectError(
          "invalid_params",
          `The name can have at most ${String(CANVAS_LIMITS.nameChars)} characters; this one has ${String(length)}.`,
        );
      }
      const itemRename = name === null ? undefined : deps.renameOperation(node.kind);
      if (itemRename !== undefined) {
        throw new ProjectError(
          "invalid_params",
          `Node ${params.node} shows the name of its ${node.kind}; rename the ${node.kind} with ${toolNameOf({ name: itemRename })}.`,
        );
      }
      if (name === node.name) {
        throw new ProjectError(
          "invalid_params",
          name === null ? "The node has no name to clear." : `The node is already named "${name}".`,
        );
      }
      return Promise.resolve();
    },
    execute: () => Promise.resolve({ outputs: [] }),
  };
}

function removeOperation(): OperationSpec {
  return {
    ...BASE,
    name: CANVAS_OPERATIONS.remove,
    label: OPERATION_LABELS.remove,
    description:
      "Remove nodes from the canvas only (underlying assets, documents, characters, locations, styles, and timelines " +
      "stay intact in the project). Agent calls create a proposal requiring user approval; undo restores removed nodes.",
    params: {
      nodes: {
        type: "array",
        required: true,
        items: { type: "string" },
        description: "Node IDs to remove from the canvas.",
      },
    },
    inputs: {},
    outputs: [],
    agent: "propose",
    summarize: (record) => {
      const parsed = removeParamsSchema.safeParse(record.params);
      const names = parsed.success ? parsed.data.nodes.join(", ") : "";
      return `removed node ${names} from the canvas`;
    },
    precondition(request, state) {
      const params = parseParams(removeParamsSchema, request.params);
      if (params.nodes.length === 0) {
        throw new ProjectError("invalid_params", "Name at least one node. Nothing was removed.");
      }
      const slice = sliceOf(state);
      const missing = params.nodes.filter((id) => !Object.hasOwn(slice.nodes, id));
      if (missing.length > 0) {
        throw new ProjectError(
          "invalid_params",
          `The canvas has no node ${missing.join(", ")}; its nodes are: ${knownNodes(state)}. Nothing was removed.`,
        );
      }
      return Promise.resolve();
    },
    execute(context): Promise<OperationResult> {
      const params = parseParams(removeParamsSchema, context.params);
      const slice = sliceOf(context.state);
      const removed: Record<string, unknown> = {};
      for (const id of params.nodes) {
        if (Object.hasOwn(slice.nodes, id)) removed[id] = slice.nodes[id];
      }
      return Promise.resolve({ outputs: [], report: { removed } });
    },
  };
}

function summarizePlace(record: ProjectRecord): string {
  const placed: unknown = record.report?.["placed"];
  if (typeof placed === "object" && placed !== null) {
    const kind: unknown = Reflect.get(placed, "kind");
    const label: unknown = Reflect.get(placed, "label");
    if (typeof kind === "string" && typeof label === "string") {
      return `placed ${kind} ${JSON.stringify(label)} on the canvas`;
    }
  }
  const count = new Set(
    record.inputs
      .filter((input) => input.role === "asset" && input.resolved_asset !== null)
      .map((input) => input.resolved_asset),
  ).size;
  return `placed ${String(count)} asset${count === 1 ? "" : "s"} on the canvas`;
}

function placeOperation(deps: CanvasOperationDeps): OperationSpec {
  const checkPlacement = (
    request: Pick<RunRequest, "params" | "inputs">,
    state: ProjectState,
  ): { kind: "asset"; assets: AssetId[] } | { kind: "entity"; placed: PlacedItemReport } => {
    const params = parseParams(placeParamsSchema, request.params);
    const kind = params.kind ?? "asset";
    const slice = sliceOf(state);
    if (kind === "asset") {
      if (params.item !== undefined) {
        throw new ProjectError(
          "invalid_params",
          "Pass `item` only when `kind` is document, character, location, style, or timeline; for assets pass `assets` or `inputs.asset`.",
        );
      }
      const assets = resolvePlaceInputAssets(request, state, deps);
      if (assets.length === 0) {
        throw new ProjectError(
          "invalid_inputs",
          "Give at least one asset ID in `assets` or `inputs.asset`.",
        );
      }
      if (assets.length > CANVAS_LIMITS.placeAssets) {
        throw new ProjectError(
          "invalid_inputs",
          `Place at most ${String(CANVAS_LIMITS.placeAssets)} assets at once.`,
        );
      }
      const pending = assets.filter((asset) => existingAssetNode(slice, asset) === undefined);
      if (pending.length === 0) {
        const owners = [
          ...new Set(
            assets.flatMap((asset) => {
              const owner = existingAssetNode(slice, asset);
              return owner === undefined ? [] : [owner];
            }),
          ),
        ];
        throw new ProjectError(
          "invalid_params",
          `Already on the canvas as node ${owners.join(", ")}.`,
        );
      }
      return { kind: "asset", assets: pending };
    }

    if (
      (params.assets !== undefined && params.assets.length > 0) ||
      request.inputs.some((input) => input.role === "asset")
    ) {
      throw new ProjectError(
        "invalid_params",
        '`assets` and `asset` inputs apply only when `kind` is "asset".',
      );
    }
    const spec = deps.placeable(kind);
    if (spec === undefined) {
      const supported = ["asset", ...deps.placeableKinds()];
      throw new ProjectError(
        "invalid_params",
        `Unknown canvas item kind ${JSON.stringify(kind)}. Supported kinds: ${supported.join(", ")}.`,
      );
    }
    if (params.item === undefined) {
      throw new ProjectError("invalid_params", `Give \`item\` (ID or name) to place a ${kind}.`);
    }
    const resolved = spec.resolve(state, params.item);
    if (resolved === null) {
      throw new ProjectError("invalid_params", `Unknown ${kind} ${JSON.stringify(params.item)}.`);
    }
    const existing = existingEntityNode(slice, kind, resolved.itemId);
    if (existing !== undefined) {
      throw new ProjectError(
        "invalid_params",
        `${kind} ${JSON.stringify(resolved.label)} (${resolved.itemId}) is already on the canvas as node ${existing}.`,
      );
    }
    return {
      kind: "entity",
      placed: {
        kind,
        item_id: resolved.itemId,
        label: resolved.label,
        record_id: resolved.recordId,
        assets: [...(resolved.assets ?? [])],
      },
    };
  };

  return {
    ...BASE,
    name: CANVAS_OPERATIONS.place,
    label: OPERATION_LABELS.place,
    description:
      "Place an existing asset or project item (document, character, location, style, timeline) onto the canvas as a node. " +
      "For assets, pass `assets` IDs or `inputs.asset`; for other kinds, set `kind` and `item` (ID or name). " +
      "Optionally give `x` and `y` coordinates in canvas units. Refuses if the item is already on the canvas.",
    params: {
      kind: {
        type: "string",
        enum: [...CANVAS_PLACEABLE_KINDS],
        description:
          "What to place (`asset` by default, or document, character, location, style, timeline).",
      },
      item: {
        type: "string",
        description:
          "Entity ID or name when `kind` is document, character, location, style, or timeline.",
      },
      assets: {
        type: "array",
        items: { type: "string" },
        description: "Asset IDs to place when `kind` is asset (or omitted).",
      },
      x: { type: "number", description: "Optional left edge in canvas units." },
      y: { type: "number", description: "Optional top edge in canvas units." },
    },
    inputs: {
      asset: {
        type: "any",
        many: true,
        description: "Assets to place on the canvas when `kind` is asset (or omitted).",
      },
    },
    outputs: [],
    agent: "run",
    summarize: summarizePlace,
    deriveInputs(rawParams, _state, inputs) {
      const parsed = placeParamsSchema.safeParse(rawParams);
      if (!parsed.success) return [];
      const kind = parsed.data.kind ?? "asset";
      if (kind !== "asset" || parsed.data.assets === undefined) return [];
      if (inputs.some((input) => input.role === "asset")) return [];
      return parsed.data.assets.map((asset): { role: string; ref: RecordInputRef } => ({
        role: "asset",
        ref: { asset: brandString<AssetId>(asset) },
      }));
    },
    precondition(request, state) {
      checkPlacement(request, state);
      return Promise.resolve();
    },
    execute(context): Promise<OperationResult> {
      const plan = checkPlacement(
        { params: context.params, inputs: context.inputs },
        context.state,
      );
      if (plan.kind === "asset") return Promise.resolve({ outputs: [] });
      return Promise.resolve({ outputs: [], report: { placed: plan.placed } });
    },
  };
}

/**
 * Create the four operations of `@cs/canvas`.
 * @param deps - registry & asset lookups from `CsCanvas`.
 */
export function canvasOperations(deps: CanvasOperationDeps): OperationSpec[] {
  return [positionOperation(), renameOperation(deps), removeOperation(), placeOperation(deps)];
}
