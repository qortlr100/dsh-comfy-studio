// Pure view-focus resolution for chat result and proposal cards.

import type { WireState } from "@cs/api/wire";
import type {} from "@cs/canvas/types";
import type { ProjectRecord, Proposal, RecordInputRef } from "@cs/project/types";
import { targetReference } from "@cs/review/types";
import type {} from "@cs/timeline/types";
import type { ViewJump } from "./contract.ts";
import {
  CANVAS_VIEW_ID,
  CHARACTER_VIEW_ID,
  DOCUMENT_VIEW_ID,
  GALLERY_VIEW_ID,
  GENERATION_VIEW_ID,
  MANAGE_VIEW_ID,
  TIMELINE_VIEW_ID,
  WORKFLOW_VIEW_ID,
} from "./ids.ts";

const WORKFLOW_CREATE_OPS: ReadonlySet<string> = new Set([
  "workflow.create",
  "workflow.copy",
  "workflow.save_variant",
  "workflow.import_run",
  "workflow.import_saved",
  "workflow.import_shared",
]);

const WORKFLOW_EDIT_OPS: ReadonlySet<string> = new Set([
  "workflow.update",
  "workflow.rename",
  "workflow.expose",
  "workflow.set_defaults",
  "workflow.sync_shared",
]);

/** A reference kind the reference view (`cs-character`) shows in its own sub-tab. */
interface ReferenceKind {
  /** The component key: the prefix of its operations and the key of its state slice. */
  readonly component: string;
  /** The kind of its `cs:<kind>/<id>` citations. */
  readonly mention: string;
  /** The parameter that names an item in its operations. */
  readonly param: string;
  /** The key of the focus request that selects an item of the kind. */
  readonly targetKey: string;
  /** The sub-tab (the `ref` focus key) of the kind. */
  readonly ref: string;
  /** Operations whose record is the new item. */
  readonly create: ReadonlySet<string>;
  /** Operations that change the item their parameter names. */
  readonly edit: ReadonlySet<string>;
}

/**
 * @param component - the component key.
 * @param mention - the citation kind.
 * @param param - the parameter that names an item.
 * @param targetKey - the focus request key.
 * @param ref - the sub-tab.
 * @returns the kind with the operation sets the three reference components share.
 */
function referenceKind(
  component: string,
  mention: string,
  param: string,
  targetKey: string,
  ref: string,
): ReferenceKind {
  return {
    component,
    mention,
    param,
    targetKey,
    ref,
    create: new Set([`${component}.create`, `${component}.copy`, `${component}.import_shared`]),
    edit: new Set([
      `${component}.update`,
      `${component}.set_portrait`,
      `${component}.add_references`,
      `${component}.remove_reference`,
      `${component}.set_reference`,
      `${component}.sync_shared`,
    ]),
  };
}

/** Characters, locations and styles: one view, a sub-tab each. */
const REFERENCE_KINDS: readonly ReferenceKind[] = [
  referenceKind("char", "character", "character", "characterId", "character"),
  referenceKind("loc", "location", "location", "locationId", "location"),
  referenceKind("style", "style", "style", "styleId", "style"),
];

/**
 * @param operation - an operation name.
 * @returns the reference kind whose component owns it; undefined for another component.
 */
function referenceKindOf(operation: string): ReferenceKind | undefined {
  return REFERENCE_KINDS.find((kind) => operation.startsWith(`${kind.component}.`));
}

const DOC_CREATE_OPS: ReadonlySet<string> = new Set(["doc.create", "doc.add_link", "doc.import"]);

const DOC_EDIT_OPS: ReadonlySet<string> = new Set(["doc.update", "doc.edit", "doc.restore"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function paramString(params: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = params[key];
  return typeof value === "string" && value !== "" ? value : null;
}

function paramStringList(params: Readonly<Record<string, unknown>>, key: string): string[] {
  const value = params[key];
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && entry !== "") out.push(entry);
  }
  return out;
}

function itemsOfSlice(state: WireState, sliceName: string): Record<string, unknown> | null {
  const slice: unknown = Reflect.get(state.components, sliceName);
  if (!isPlainObject(slice)) return null;
  const items: unknown = Reflect.get(slice, "items");
  return isPlainObject(items) ? items : null;
}

/**
 * Find the canonical item id inside a component slice by id or display name.
 * @param state - current project state.
 * @param sliceName - component slice name (e.g. `"workflow"`, `"char"`, `"loc"`, `"doc"`).
 * @param idOrName - item id or name parameter value.
 * @returns matching canonical id, or null when missing.
 */
export function resolveNamedItem(
  state: WireState,
  sliceName: string,
  idOrName: string,
): string | null {
  if (idOrName === "") return null;
  const items = itemsOfSlice(state, sliceName);
  if (items === null) return null;
  if (Object.hasOwn(items, idOrName)) return idOrName;
  for (const [key, entry] of Object.entries(items)) {
    if (!isPlainObject(entry)) continue;
    if (Reflect.get(entry, "name") === idOrName) return key;
  }
  return null;
}

/**
 * Whether an asset id is currently present in the project's asset library.
 * @param state - current project state (or null before loading).
 * @param assetId - candidate asset id.
 * @returns true when the asset entry is live in `components.asset.items`.
 */
export function isAssetInLibrary(state: WireState | null, assetId: string): boolean {
  if (state === null || assetId === "") return false;
  const items = state.components.asset?.items;
  return items !== undefined && Object.hasOwn(items, assetId);
}

function firstLiveAssetParam(
  state: WireState,
  params: Readonly<Record<string, unknown>>,
): string | null {
  const single = paramString(params, "asset");
  if (single !== null && isAssetInLibrary(state, single)) return single;
  for (const id of paramStringList(params, "assets")) {
    if (isAssetInLibrary(state, id)) return id;
  }
  return null;
}

function firstLiveAssetInput(
  state: WireState,
  inputs: readonly { readonly ref: RecordInputRef }[],
): string | null {
  for (const { ref } of inputs) {
    let candidate: string | undefined;
    if ("asset" in ref) {
      candidate = ref.asset;
    } else if ("record" in ref && "output" in ref) {
      const producer = state.components.proj.records.find((entry) => entry.id === ref.record);
      candidate = producer?.outputs[ref.output];
    }
    if (candidate !== undefined && isAssetInLibrary(state, candidate)) return candidate;
  }
  return null;
}

function liveCanvasNodeId(
  operation: string,
  params: Readonly<Record<string, unknown>>,
  recordId: string | null,
  state: WireState,
): string | null {
  const nodes = state.components.canvas?.nodes;
  if (nodes === undefined) return null;
  if (operation === "canvas.node_rename") {
    const id = paramString(params, "node");
    return id !== null && Object.hasOwn(nodes, id) ? id : null;
  }
  if (operation === "canvas.node_remove") {
    for (const id of paramStringList(params, "nodes")) {
      if (Object.hasOwn(nodes, id)) return id;
    }
    return null;
  }
  if (operation === "canvas.node_position") {
    const id = paramString(params, "node");
    if (id !== null && Object.hasOwn(nodes, id)) return id;
    const moves = params["moves"];
    if (Array.isArray(moves)) {
      for (const entry of moves) {
        if (typeof entry !== "object" || entry === null) continue;
        const moveId = "node" in entry && typeof entry.node === "string" ? entry.node.trim() : "";
        if (moveId !== "" && Object.hasOwn(nodes, moveId)) return moveId;
      }
    }
    return null;
  }
  if (operation === "canvas.place" && recordId !== null) {
    if (Object.hasOwn(nodes, recordId)) return recordId;
    for (const [id, node] of Object.entries(nodes)) {
      if (node.versions.some((ver) => String(ver) === recordId)) return id;
    }
  }
  return null;
}

function isManageOperation(operation: string): boolean {
  return (
    operation === "proj.settings" ||
    operation === "gen.settings" ||
    operation === "speech.settings" ||
    operation === "image.settings" ||
    operation === "blender.settings" ||
    operation.startsWith("sched.") ||
    operation.startsWith("schedule.")
  );
}

function firstStringProp(
  obj: Readonly<Record<string, unknown>> | undefined,
  key: string,
): string | null {
  if (obj === undefined) return null;
  const value = obj[key];
  if (!Array.isArray(value)) return null;
  const first: unknown = value[0];
  return typeof first === "string" && first !== "" ? first : null;
}

function liveTimelineJump(
  operation: string,
  params: Readonly<Record<string, unknown>>,
  report: Readonly<Record<string, unknown>> | undefined,
  state: WireState,
): ViewJump | null {
  const timelines = state.components.timeline?.timelines ?? [];
  const clipId = paramString(params, "clip") ?? firstStringProp(report, "clips");
  if (clipId !== null) {
    const owner = timelines.find((tl) => tl.clips.some((clip) => clip.id === clipId));
    if (owner !== undefined) {
      return { viewId: TIMELINE_VIEW_ID, target: { timelineId: owner.id, clipId } };
    }
    return operation === "timeline.clip_remove" && timelines.length > 0
      ? { viewId: TIMELINE_VIEW_ID, target: {} }
      : null;
  }

  const soundId = paramString(params, "sound") ?? firstStringProp(report, "sounds");
  if (soundId !== null) {
    const owner = timelines.find((tl) => tl.sounds.some((sound) => sound.id === soundId));
    if (owner !== undefined) {
      return { viewId: TIMELINE_VIEW_ID, target: { timelineId: owner.id, soundId } };
    }
    return operation === "timeline.sound_remove" && timelines.length > 0
      ? { viewId: TIMELINE_VIEW_ID, target: {} }
      : null;
  }

  const explicitTimeline =
    paramString(params, "timeline") ??
    (report !== undefined ? paramString(report, "timeline") : null);
  if (explicitTimeline !== null) {
    if (timelines.some((tl) => tl.id === explicitTimeline)) {
      return { viewId: TIMELINE_VIEW_ID, target: { timelineId: explicitTimeline } };
    }
    return operation === "timeline.delete" ? { viewId: TIMELINE_VIEW_ID, target: {} } : null;
  }

  const fallback = timelines[0];
  return fallback === undefined
    ? null
    : { viewId: TIMELINE_VIEW_ID, target: { timelineId: fallback.id } };
}

/**
 * Resolve the center view focus target for a live project record.
 * @param record - record shown by the card.
 * @param state - current project state, or null before load.
 * @returns view jump target, or null when the target no longer exists or has no view.
 */
export function recordJumpOf(record: ProjectRecord, state: WireState | null): ViewJump | null {
  if (state === null || record.operation === null) return null;
  if (!state.components.proj.records.some((entry) => entry.id === record.id)) return null;

  const { operation, params } = record;
  if (operation === "gen.run") {
    return { viewId: GENERATION_VIEW_ID, target: { recordId: record.id } };
  }
  if (WORKFLOW_CREATE_OPS.has(operation)) {
    const id = resolveNamedItem(state, "workflow", record.id);
    return id === null ? null : { viewId: WORKFLOW_VIEW_ID, target: { workflowId: id } };
  }
  if (WORKFLOW_EDIT_OPS.has(operation)) {
    const raw = paramString(params, "workflow");
    const id = raw === null ? null : resolveNamedItem(state, "workflow", raw);
    return id === null ? null : { viewId: WORKFLOW_VIEW_ID, target: { workflowId: id } };
  }
  const reference = referenceKindOf(operation);
  if (reference !== undefined) {
    if (reference.create.has(operation)) {
      const id = resolveNamedItem(state, reference.component, record.id);
      return id === null
        ? null
        : { viewId: CHARACTER_VIEW_ID, target: { [reference.targetKey]: id } };
    }
    if (reference.edit.has(operation)) {
      const raw = paramString(params, reference.param);
      const id = raw === null ? null : resolveNamedItem(state, reference.component, raw);
      return id === null
        ? null
        : { viewId: CHARACTER_VIEW_ID, target: { [reference.targetKey]: id } };
    }
    if (operation === `${reference.component}.set_roles`) {
      return { viewId: CHARACTER_VIEW_ID, target: { ref: reference.ref } };
    }
  }
  if (DOC_CREATE_OPS.has(operation)) {
    const id = resolveNamedItem(state, "doc", record.id);
    return id === null ? null : { viewId: DOCUMENT_VIEW_ID, target: { documentId: id } };
  }
  if (DOC_EDIT_OPS.has(operation)) {
    const raw = paramString(params, "doc") ?? paramString(params, "document");
    const id = raw === null ? null : resolveNamedItem(state, "doc", raw);
    return id === null ? null : { viewId: DOCUMENT_VIEW_ID, target: { documentId: id } };
  }

  for (const outputId of record.outputs) {
    if (isAssetInLibrary(state, outputId)) {
      return { viewId: GALLERY_VIEW_ID, target: { assetId: outputId } };
    }
  }
  if (operation.startsWith("asset.")) {
    const assetId = firstLiveAssetInput(state, record.inputs) ?? firstLiveAssetParam(state, params);
    if (assetId !== null) return { viewId: GALLERY_VIEW_ID, target: { assetId } };
    if (operation.startsWith("asset.folder_")) {
      return { viewId: GALLERY_VIEW_ID, target: {} };
    }
  }
  if (operation.startsWith("canvas.")) {
    const nodeId = liveCanvasNodeId(operation, params, record.id, state);
    return { viewId: CANVAS_VIEW_ID, target: nodeId === null ? {} : { nodeId } };
  }
  if (operation.startsWith("timeline.")) {
    return liveTimelineJump(operation, params, record.report, state);
  }
  if (isManageOperation(operation)) {
    return { viewId: MANAGE_VIEW_ID, target: {} };
  }
  return null;
}

/**
 * Resolve the center view focus target for a proposal card before (or without) an executed record.
 * @param proposal - proposal entry from state.
 * @param state - current project state, or null before load.
 * @returns view jump target, or null when nothing in state can be focused.
 */
export function proposalJumpOf(proposal: Proposal, state: WireState | null): ViewJump | null {
  if (state === null) return null;
  const { operation, params } = proposal;
  if (operation === "gen.run" || operation.startsWith("workflow.")) {
    const raw = paramString(params, "workflow");
    const id = raw === null ? null : resolveNamedItem(state, "workflow", raw);
    return id === null ? null : { viewId: WORKFLOW_VIEW_ID, target: { workflowId: id } };
  }
  const reference = referenceKindOf(operation);
  if (reference !== undefined) {
    if (operation === `${reference.component}.set_roles`) {
      return { viewId: CHARACTER_VIEW_ID, target: { ref: reference.ref } };
    }
    const raw = paramString(params, reference.param);
    const id = raw === null ? null : resolveNamedItem(state, reference.component, raw);
    return id === null
      ? null
      : { viewId: CHARACTER_VIEW_ID, target: { [reference.targetKey]: id } };
  }
  if (operation.startsWith("doc.")) {
    const raw = paramString(params, "doc") ?? paramString(params, "document");
    const id = raw === null ? null : resolveNamedItem(state, "doc", raw);
    return id === null ? null : { viewId: DOCUMENT_VIEW_ID, target: { documentId: id } };
  }
  if (operation.startsWith("asset.")) {
    const assetId =
      firstLiveAssetInput(state, proposal.inputs) ?? firstLiveAssetParam(state, params);
    if (assetId !== null) return { viewId: GALLERY_VIEW_ID, target: { assetId } };
    if (operation.startsWith("asset.folder_")) {
      return { viewId: GALLERY_VIEW_ID, target: {} };
    }
  }
  if (operation.startsWith("canvas.")) {
    const nodeId = liveCanvasNodeId(operation, params, null, state);
    return { viewId: CANVAS_VIEW_ID, target: nodeId === null ? {} : { nodeId } };
  }
  if (operation.startsWith("timeline.")) {
    return liveTimelineJump(operation, params, undefined, state);
  }
  if (isManageOperation(operation)) {
    return { viewId: MANAGE_VIEW_ID, target: {} };
  }
  return null;
}

/**
 * Resolve the center view focus target of a `cs:<kind>/<id>` reference (a review's target), with the same per-kind
 * rules as the cards: a record jumps where its operation's card jumps, an asset to the gallery, a document, a timeline,
 * a workflow and a character, location or style to their views.
 * @param target - a reference such as `cs:asset/a1`, or any text.
 * @param state - current project state, or null before load.
 * @returns view jump target, or null for plain text, an unknown kind, and a thing the state does not hold.
 */
export function referenceJumpOf(target: string, state: WireState | null): ViewJump | null {
  const reference = targetReference(target);
  if (state === null || reference === null) return null;
  const { kind, id } = reference;
  if (kind === "record") {
    const record = state.components.proj.records.find((entry) => entry.id === id);
    return record === undefined ? null : recordJumpOf(record, state);
  }
  if (kind === "asset") {
    return isAssetInLibrary(state, id)
      ? { viewId: GALLERY_VIEW_ID, target: { assetId: id } }
      : null;
  }
  if (kind === "document") {
    const found = resolveNamedItem(state, "doc", id);
    return found === null ? null : { viewId: DOCUMENT_VIEW_ID, target: { documentId: found } };
  }
  if (kind === "workflow") {
    const found = resolveNamedItem(state, "workflow", id);
    return found === null ? null : { viewId: WORKFLOW_VIEW_ID, target: { workflowId: found } };
  }
  if (kind === "timeline") {
    const timelines = state.components.timeline?.timelines ?? [];
    return timelines.some((timeline) => timeline.id === id)
      ? { viewId: TIMELINE_VIEW_ID, target: { timelineId: id } }
      : null;
  }
  const referenceKindEntry = REFERENCE_KINDS.find((entry) => entry.mention === kind);
  if (referenceKindEntry !== undefined) {
    const found = resolveNamedItem(state, referenceKindEntry.component, id);
    return found === null
      ? null
      : { viewId: CHARACTER_VIEW_ID, target: { [referenceKindEntry.targetKey]: found } };
  }
  return null;
}
