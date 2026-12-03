// The workflow view's reading of the project state and the catalog, and its pure rules: what a
// draft is and when it is stale, which problems a field edit has, which form values still fit
// the saved fields, and how a run form becomes a `gen.run` call. No React, no fetch.

import type { WireCatalogEntry, WireState } from "@cs/api/wire";
import { kindOfMime } from "@cs/asset/types";
import type { ParamType, WorkflowParam } from "@cs/comfy/workflow";
import { GEN_LIMITS } from "@cs/generation/types";
import type { MediaPickerItem } from "@cs/ui-kit";
import type { LibraryProjectItem } from "@cs/ui-library";
import { WORKFLOW_LIMITS } from "@cs/workflow/types";
import type { WorkflowSlice } from "@cs/workflow/types";
import type {
  AheadSave,
  AssetView,
  Draft,
  ForeignWorkflow,
  FormState,
  ProjectChoice,
  RunRequest,
  SaveResult,
  TargetChoice,
  TargetKey,
  WorkflowChange,
  WorkflowEntry,
} from "./contract.ts";
import { strings } from "./strings.ts";

/** The largest seed a field takes (ComfyUI takes more, but JSON numbers lose precision). */
export const MAX_SEED = Number.MAX_SAFE_INTEGER;

/** The field types whose value names a file of the server; the run form fills them from assets. */
const MEDIA_TYPES: readonly ParamType[] = ["image", "audio", "video"];

/** What a form starts as, and what "기본값으로" returns to. */
export const EMPTY_FORM: FormState = {
  values: {},
  media: {},
  count: 1,
  label: "",
  target: null,
  started: null,
  problems: [],
};

/**
 * @param value - any value.
 * @returns whether it is a non-null object (not an array), to read members of.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param type - a field type.
 * @returns whether the field takes an asset (an image, an audio clip or a video).
 */
export function isMedia(type: ParamType): type is "image" | "audio" | "video" {
  return MEDIA_TYPES.includes(type);
}

/**
 * @param a - a string.
 * @param b - a string.
 * @returns the code-unit order of the two, as a sort comparison.
 */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * @param text - a text.
 * @returns its length in code points, which is what the server's limits count.
 */
export function lengthOf(text: string): number {
  return Array.from(text).length;
}

// ---------------------------------------------------------------------------------------------
// Reading the state

/**
 * @param state - the project state; null before the first read.
 * @returns the `workflow` slice; null while the state is not read or has no workflow component.
 */
export function workflowSliceOf(state: WireState | null): WorkflowSlice | null {
  const slice = state?.components.workflow;
  return slice !== undefined && isRecord(slice.items) ? slice : null;
}

/**
 * @param slice - the workflow slice; null before the first read.
 * @returns every workflow, the most recently changed first.
 */
export function workflowsOf(slice: WorkflowSlice | null): WorkflowEntry[] {
  if (slice === null) return [];
  const items = Object.values(slice.items);
  const nameOf = new Map(items.map((item) => [String(item.id), item.name]));
  const entries = items.map((item): WorkflowEntry => ({
    id: item.id,
    name: item.name,
    description: item.description,
    nodes: item.nodes,
    fields: item.fields,
    parentId: item.parent === null ? null : String(item.parent),
    parentName: item.parent === null ? null : (nameOf.get(String(item.parent)) ?? null),
    target:
      item.target === null ? null : { provider: item.target.provider, target: item.target.target },
    createdAt: item.created_at,
    updatedAt: item.updated_at,
  }));
  return entries.toSorted(
    (a, b) => compareText(b.updatedAt, a.updatedAt) || compareText(b.id, a.id),
  );
}

/**
 * @param slice - the workflow slice; null before the first read.
 * @returns every workflow as the shared library dialog reads it: its link to a shared item.
 */
export function libraryItemsOf(slice: WorkflowSlice | null): LibraryProjectItem[] {
  if (slice === null) return [];
  const entries = Object.values(slice.items).map((item) => ({
    id: String(item.id),
    name: item.name,
    sharedId: item.shared_id ?? null,
    sharedRev: item.shared_rev ?? null,
    updatedAt: item.updated_at,
  }));
  return entries
    .toSorted((a, b) => compareText(b.updatedAt, a.updatedAt) || compareText(b.id, a.id))
    .map(({ id, name, sharedId, sharedRev }) => ({ id, name, sharedId, sharedRev }));
}

/**
 * @param workflows - workflows.
 * @param query - words typed in the search box.
 * @returns the workflows whose name or description holds every word, ignoring case.
 */
export function filterWorkflows(
  workflows: readonly WorkflowEntry[],
  query: string,
): WorkflowEntry[] {
  const words = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
  if (words.length === 0) return [...workflows];
  return workflows.filter((entry) => {
    const haystack = `${entry.name} ${entry.description}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

// ---------------------------------------------------------------------------------------------
// The catalog's places

/**
 * @param key - a place.
 * @returns the string a `Select` carries for it.
 */
export function targetValue(key: TargetKey): string {
  return JSON.stringify([key.provider, key.target]);
}

/**
 * @param catalog - the catalog's entries; null before the first read.
 * @returns the places a workflow can run on: the `graph` entries, in the catalog's order.
 */
export function targetChoices(catalog: readonly WireCatalogEntry[] | null): TargetChoice[] {
  const choices: TargetChoice[] = [];
  for (const entry of catalog ?? []) {
    if (entry.primitive !== "graph") continue;
    const key: TargetKey = { provider: entry.provider, target: entry.target };
    const label = entry.facts?.label ?? `${entry.provider}/${entry.target}`;
    choices.push({
      value: targetValue(key),
      key,
      label,
      kind: entry.facts !== null && "kind" in entry.facts ? entry.facts.kind : "",
      problem: entry.problem,
    });
  }
  return choices;
}

/**
 * @param choices - the places.
 * @param key - a workflow's default place; null for none.
 * @returns the label to show for the key: the place's label, or the raw key when the catalog has no such entry.
 */
export function targetLabel(choices: readonly TargetChoice[], key: TargetKey | null): string {
  if (key === null) return strings.list.noTarget;
  const found = choices.find((choice) => choice.value === targetValue(key));
  return found === undefined ? `${key.provider}/${key.target}` : found.label;
}

/**
 * The place a run goes to now: the one the user chose in the form, else the workflow's default,
 * else the catalog's only place.
 * @param entry - the workflow.
 * @param form - the run form.
 * @param choices - the places.
 * @returns the place; null when none is chosen or the choice is gone from the catalog.
 */
export function effectiveTarget(
  entry: WorkflowEntry,
  form: FormState,
  choices: readonly TargetChoice[],
): TargetChoice | null {
  const chosen = choices.find((choice) => choice.value === form.target);
  if (chosen !== undefined) return chosen;
  if (entry.target !== null) {
    const wanted = targetValue(entry.target);
    const own = choices.find((choice) => choice.value === wanted);
    if (own !== undefined) return own;
  }
  return choices.length === 1 ? (choices[0] ?? null) : null;
}

// ---------------------------------------------------------------------------------------------
// The information section

/**
 * @param raw - a name as typed.
 * @returns the reason it is refused, or null when it is fine.
 */
export function nameError(raw: string): string | null {
  const name = raw.trim();
  if (name === "") return strings.info.errorNameEmpty;
  if (lengthOf(name) > WORKFLOW_LIMITS.nameChars) {
    return strings.info.errorNameLong(WORKFLOW_LIMITS.nameChars);
  }
  return null;
}

/**
 * @param raw - a description as typed.
 * @returns the reason it is refused, or null when it is fine.
 */
export function descriptionError(raw: string): string | null {
  return lengthOf(raw.trim()) > WORKFLOW_LIMITS.descriptionChars
    ? strings.info.errorDescriptionLong(WORKFLOW_LIMITS.descriptionChars)
    : null;
}

// ---------------------------------------------------------------------------------------------
// Editing the exposed fields

/**
 * @param a - an option list or nothing.
 * @param b - an option list or nothing.
 * @returns whether the two hold the same options in the same order.
 */
function sameOptions(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((option, index) => option === b[index]);
}

/**
 * @param a - a field.
 * @param b - a field.
 * @returns whether the two are the same field with the same settings (key order does not matter).
 */
export function sameField(a: WorkflowParam, b: WorkflowParam): boolean {
  return (
    a.id === b.id &&
    a.nodeId === b.nodeId &&
    a.input === b.input &&
    a.label === b.label &&
    a.type === b.type &&
    a.default === b.default &&
    a.multiline === b.multiline &&
    a.min === b.min &&
    a.max === b.max &&
    a.step === b.step &&
    sameOptions(a.options, b.options)
  );
}

/**
 * @param a - a field list.
 * @param b - a field list.
 * @returns whether the two hold the same fields in the same order.
 */
export function sameFields(a: readonly WorkflowParam[], b: readonly WorkflowParam[]): boolean {
  return a.length === b.length && a.every((field, index) => sameField(field, b[index] ?? field));
}

/**
 * Change one field of a list. The id, the node and the input are never changed: they bind the
 * field to the graph.
 * @param fields - the list.
 * @param id - the field's id.
 * @param change - the replacement of the field.
 * @returns the new list.
 */
export function replaceField(
  fields: readonly WorkflowParam[],
  id: string,
  change: (field: WorkflowParam) => WorkflowParam,
): WorkflowParam[] {
  return fields.map((field) => (field.id === id ? change(field) : field));
}

/** A key of a field that holds a number a user may clear. */
export type NumberKey = "min" | "max" | "step";

/**
 * @param field - a field.
 * @param key - `min`, `max` or `step`.
 * @param value - the number; null removes it.
 * @returns the field with the number set or removed.
 */
export function withNumber(
  field: WorkflowParam,
  key: NumberKey,
  value: number | null,
): WorkflowParam {
  const next: WorkflowParam = { ...field };
  if (value === null) Reflect.deleteProperty(next, key);
  else next[key] = value;
  return next;
}

/**
 * @param field - a field.
 * @param options - the choices; an empty list removes them.
 * @returns the field with its choices set or removed.
 */
export function withOptions(field: WorkflowParam, options: readonly string[]): WorkflowParam {
  const next: WorkflowParam = { ...field };
  if (options.length === 0) Reflect.deleteProperty(next, "options");
  else next.options = [...options];
  return next;
}

/**
 * Add a choice to a select field's choices. A choice goes into the graph as it is written, so
 * the text is taken exactly: nothing is trimmed, split at commas or folded by case.
 * @param options - the choices.
 * @param text - what was typed.
 * @returns the choices with the text at the end; null when the text is empty or is already one
 *   of them, letter for letter.
 */
export function addOption(options: readonly string[], text: string): readonly string[] | null {
  if (text === "" || options.includes(text)) return null;
  return [...options, text];
}

/**
 * @param options - the choices.
 * @param index - the place of the one to take out.
 * @returns the choices without that one; the others, equal text or not, stay.
 */
export function removeOptionAt(options: readonly string[], index: number): readonly string[] {
  return options.filter((_, at) => at !== index);
}

/**
 * @param field - a field.
 * @param multiline - whether the text box has several lines.
 * @returns the field with the flag set; a flag off is removed.
 */
export function withMultiline(field: WorkflowParam, multiline: boolean): WorkflowParam {
  const next: WorkflowParam = { ...field };
  if (multiline) next.multiline = true;
  else Reflect.deleteProperty(next, "multiline");
  return next;
}

/**
 * @param fields - the list.
 * @param id - the id of the field to move.
 * @param by - -1 to move it up, 1 to move it down.
 * @returns the list with the field moved; the same list when it cannot move.
 */
export function moveField(
  fields: readonly WorkflowParam[],
  id: string,
  by: -1 | 1,
): readonly WorkflowParam[] {
  const from = fields.findIndex((field) => field.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= fields.length) return fields;
  const next = [...fields];
  const moved = next[from];
  const other = next[to];
  if (moved === undefined || other === undefined) return fields;
  next[from] = other;
  next[to] = moved;
  return next;
}

/**
 * @param fields - the list.
 * @param id - the id of the field to take out.
 * @returns the list without the field.
 */
export function removeField(fields: readonly WorkflowParam[], id: string): WorkflowParam[] {
  return fields.filter((field) => field.id !== id);
}

/**
 * Check one field the way the server does, so the reason shows beside the field.
 * @param field - the field as edited.
 * @returns the reason the server would refuse it, or null when it is fine.
 */
export function fieldProblem(field: WorkflowParam): string | null {
  const problems = strings.fields.problems;
  const label = field.label.trim();
  if (label === "") return problems.label;
  // The server counts a field label in UTF-16 units (zod `max`).
  if (label.length > 100) return problems.labelLong(100);
  if (field.step !== undefined && !(field.step > 0)) return problems.step;
  if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
    return problems.range;
  }
  if (field.options !== undefined) {
    if (field.options.length > WORKFLOW_LIMITS.fieldOptions) {
      return problems.optionsMany(WORKFLOW_LIMITS.fieldOptions);
    }
    if (field.options.some((option) => option.length > 1000)) return problems.optionLong;
  }
  const value = field.default;
  switch (field.type) {
    case "text":
    case "select":
      if (typeof value === "string" && value.length > WORKFLOW_LIMITS.fieldDefaultChars) {
        return problems.defaultLong(WORKFLOW_LIMITS.fieldDefaultChars);
      }
      return null;
    case "integer":
    case "number":
    case "seed": {
      if (typeof value !== "number" || !Number.isFinite(value)) return problems.defaultInteger;
      if (field.type !== "number" && !Number.isInteger(value)) return problems.defaultInteger;
      if (field.type === "seed" && (value < 0 || value > MAX_SEED)) {
        return problems.defaultSeed(MAX_SEED);
      }
      if (field.min !== undefined && value < field.min) return problems.defaultLow(field.min);
      if (field.max !== undefined && value > field.max) return problems.defaultHigh(field.max);
      return null;
    }
    default:
      return null;
  }
}

/**
 * @param fields - the fields as edited.
 * @returns the first reason the list cannot be saved, or null when it can.
 */
export function listProblem(fields: readonly WorkflowParam[]): string | null {
  if (fields.length > WORKFLOW_LIMITS.fields) {
    return strings.fields.problems.tooMany(WORKFLOW_LIMITS.fields);
  }
  for (const field of fields) {
    const problem = fieldProblem(field);
    if (problem !== null) return `${field.label.trim() || field.id}: ${problem}`;
  }
  return null;
}

/**
 * @param fields - the fields as edited.
 * @returns the list as it is sent: labels trimmed.
 */
export function toSend(fields: readonly WorkflowParam[]): WorkflowParam[] {
  return fields.map((field) => ({ ...field, label: field.label.trim() }));
}

// ---------------------------------------------------------------------------------------------
// Drafts

/** A change the user made to a draft: the whole name, the whole description and/or the whole list. */
export interface DraftEdit {
  readonly name?: string;
  readonly description?: string;
  readonly fields?: readonly WorkflowParam[];
}

/**
 * @param draft - a draft.
 * @returns the draft; null when it holds no change.
 */
export function compactDraft(draft: Draft): Draft | null {
  return draft.name === null && draft.description === null && draft.fields === null ? null : draft;
}

/**
 * Apply an edit to a draft, beginning one (on what the workflow is now) when there is none. A
 * part typed back to what is saved stops being a change.
 * @param draft - the draft so far; null when there is none.
 * @param entry - the workflow as it is now.
 * @param edit - what the user changed.
 * @returns the new draft; null when nothing is left to save.
 */
export function editDraft(
  draft: Draft | null,
  entry: WorkflowEntry,
  edit: DraftEdit,
): Draft | null {
  const start: Draft = draft ?? {
    name: null,
    description: null,
    fields: null,
    baseUpdatedAt: entry.updatedAt,
  };
  const name = edit.name === undefined ? start.name : edit.name === entry.name ? null : edit.name;
  const description =
    edit.description === undefined
      ? start.description
      : edit.description === entry.description
        ? null
        : edit.description;
  const fields =
    edit.fields === undefined
      ? start.fields
      : sameFields(edit.fields, entry.fields)
        ? null
        : edit.fields;
  return compactDraft({ ...start, name, description, fields });
}

/**
 * @param draft - a draft.
 * @param entry - the workflow as it is now.
 * @returns whether the workflow was changed under the draft: it is not the workflow the draft
 *   began from. Older counts as much as newer: an undo under a draft brings an older workflow
 *   back. A state that merely lags behind a save of ours never shows here: until the state knows
 *   that save's record the view passes the workflow as the save left it (`workflowAhead`).
 */
export function isDraftStale(draft: Draft, entry: WorkflowEntry): boolean {
  return entry.updatedAt !== draft.baseUpdatedAt;
}

/**
 * "Keep mine": the draft now begins from the workflow as it is, so the notice goes and the next
 * save overwrites what was changed elsewhere.
 * @param draft - the draft; null when none.
 * @param entry - the workflow as it is now.
 * @returns the draft rebased.
 */
export function keepDraft(draft: Draft | null, entry: WorkflowEntry): Draft | null {
  return draft === null ? null : { ...draft, baseUpdatedAt: entry.updatedAt };
}

/** What `stateKnows` reads of the project state. */
export interface KnownRecords {
  readonly head: string;
  readonly tip: string;
  readonly components: {
    readonly proj: {
      readonly records: readonly { readonly id: string; readonly status: string }[];
    };
  };
}

/**
 * Whether the project state has caught up with a record: the record is one of its records and
 * has finished, or it is no longer among them and the end of the history line is that record
 * (it was undone). A state that knows the record and shows something older has moved back
 * (undo): it is not a state lagging behind. A record still pending or running does not count:
 * the project writes the record, moves to it, and only then runs it, so a state read in between
 * names the record and does not hold its change yet.
 * @param state - the project state; null before the first read.
 * @param record - a record a call of ours wrote.
 * @returns whether the state knows the record.
 */
export function stateKnows(state: KnownRecords | null, record: string): boolean {
  if (state === null) return false;
  const found = state.components.proj.records.find((each) => each.id === record);
  if (found !== undefined) return found.status !== "pending" && found.status !== "running";
  return state.head === record || state.tip === record;
}

/**
 * Drop the saves the state has caught up with: from then on the state is the truth again.
 * @param saves - our last save of each workflow.
 * @param state - the project state.
 * @returns the saves the state does not know yet; `saves` itself when none was dropped.
 */
export function pendingSaves(
  saves: Readonly<Record<string, AheadSave>>,
  state: KnownRecords | null,
): Readonly<Record<string, AheadSave>> {
  const kept = Object.entries(saves).filter(([, save]) => !stateKnows(state, save.record));
  return kept.length === Object.keys(saves).length ? saves : Object.fromEntries(kept);
}

/**
 * Move a draft that began from a workflow older than our own last save onto that save: what we
 * saved is the newest thing we know of, and what was typed was typed on top of it.
 * @param draft - the draft; null when none.
 * @param ahead - our last save of the workflow; null when none.
 * @returns the draft, begun from the save when it began from something older.
 */
export function rebaseDraft(draft: Draft | null, ahead: AheadSave | null): Draft | null {
  // A draft that began from something else than what our save was built on was stale already:
  // the save does not make it current.
  if (draft === null || ahead === null || draft.baseUpdatedAt !== ahead.from) return draft;
  return { ...draft, baseUpdatedAt: ahead.updatedAt };
}

/**
 * The workflow as the view should draw it: the state's, or what a save of ours left when the
 * state has not caught up with that save.
 * @param entry - the workflow in the state.
 * @param ahead - our last save of it; null when none.
 * @returns the workflow to draw.
 */
export function workflowAhead(entry: WorkflowEntry, ahead: AheadSave | null): WorkflowEntry {
  if (ahead === null || entry.updatedAt >= ahead.updatedAt) return entry;
  const { change } = ahead;
  return {
    ...entry,
    name: change.name ?? entry.name,
    description: change.description ?? entry.description,
    fields: change.fields ?? entry.fields,
    target: change.target === undefined ? entry.target : change.target,
    updatedAt: ahead.updatedAt,
  };
}

/**
 * Take in a successful save of ours. A part that still equals what was sent is saved and leaves
 * the draft; one typed since stays. What is left begins from the saved workflow.
 * @param draft - the draft now; null when there is none.
 * @param sent - what was sent: the name and description trimmed, the list as sent.
 * @param saved - what the save left behind.
 * @param from - the workflow's `updatedAt` the save was built on.
 * @returns the draft after; null when nothing is left.
 */
export function absorbSaved(
  draft: Draft | null,
  sent: DraftEdit,
  saved: SaveResult,
  from: string,
): Draft | null {
  if (draft === null) return null;
  const name =
    sent.name !== undefined && draft.name !== null && draft.name.trim() === sent.name
      ? null
      : draft.name;
  const description =
    sent.description !== undefined &&
    draft.description !== null &&
    draft.description.trim() === sent.description
      ? null
      : draft.description;
  const fields =
    sent.fields !== undefined &&
    draft.fields !== null &&
    sameFields(toSend(draft.fields), sent.fields)
      ? null
      : draft.fields;
  // A draft that was stale before the save stays stale: only a draft built on what the save
  // was built on moves onto the save.
  const baseUpdatedAt = draft.baseUpdatedAt === from ? saved.updatedAt : draft.baseUpdatedAt;
  return compactDraft({ name, description, fields, baseUpdatedAt });
}

/**
 * @param draft - the draft; null when none.
 * @param entry - the workflow as it is now.
 * @returns the change the name and description parts of the draft would make, trimmed; empty when
 *   they change nothing.
 */
export function infoChange(draft: Draft | null, entry: WorkflowEntry): WorkflowChange {
  const change: { name?: string; description?: string } = {};
  if (draft?.name != null && draft.name.trim() !== entry.name) change.name = draft.name.trim();
  if (draft?.description != null && draft.description.trim() !== entry.description) {
    change.description = draft.description.trim();
  }
  return change;
}

// ---------------------------------------------------------------------------------------------
// The run form

/**
 * @param field - a field.
 * @param value - a value the user set for it.
 * @returns whether the value still fits the field as it is saved now.
 */
export function fitsField(field: WorkflowParam, value: unknown): boolean {
  switch (field.type) {
    case "text":
      return typeof value === "string";
    case "select":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "integer":
    case "number":
    case "seed": {
      if (typeof value !== "number" || !Number.isFinite(value)) return false;
      if (field.type !== "number" && !Number.isInteger(value)) return false;
      if (field.type === "seed" && (value < 0 || value > MAX_SEED)) return false;
      if (field.min !== undefined && value < field.min) return false;
      if (field.max !== undefined && value > field.max) return false;
      return true;
    }
    default:
      return false;
  }
}

/**
 * Drop what no longer fits the saved fields: a value of a field that is gone or changed its
 * type or range, a pick for a field that is gone or no longer takes media.
 * @param form - the form as the user left it.
 * @param fields - the workflow's saved fields.
 * @returns the form; `form` itself when nothing was dropped.
 */
export function cleanForm(form: FormState, fields: readonly WorkflowParam[]): FormState {
  const byId = new Map(fields.map((field) => [field.id, field]));
  const values = Object.entries(form.values).filter(([id, value]) => {
    const field = byId.get(id);
    return field !== undefined && fitsField(field, value);
  });
  const media = Object.entries(form.media).filter(([id]) => {
    const field = byId.get(id);
    return field !== undefined && isMedia(field.type);
  });
  if (
    values.length === Object.keys(form.values).length &&
    media.length === Object.keys(form.media).length
  ) {
    return form;
  }
  return { ...form, values: Object.fromEntries(values), media: Object.fromEntries(media) };
}

/**
 * @param field - a non-media field.
 * @param form - the form.
 * @returns the value the form shows for the field: the user's, else the field's default.
 */
export function shownValue(field: WorkflowParam, form: FormState): string | number | boolean {
  const set = form.values[field.id];
  return set === undefined ? field.default : set;
}

/**
 * Build the call of a run. Every field that is not a seed or a media field goes in `values`,
 * the ones the user left alone with their default: the server fills a field the request leaves
 * out from the workflow's defaults as they are when it runs, so only a request that names its
 * values can be run again with the same ones after a default was edited. A seed goes only when
 * it is fixed (an absent seed is drawn anew for each run).
 * @param entry - the workflow.
 * @param form - the form, cleaned against the workflow's fields.
 * @param target - the place chosen; null sends none.
 * @param views - the project's assets, to leave out a picked asset that is gone.
 * @returns the call.
 */
export function buildRun(
  entry: WorkflowEntry,
  form: FormState,
  target: TargetKey | null,
  views: ReadonlyMap<string, AssetView>,
): RunRequest {
  const values: Record<string, string | number | boolean> = {};
  const mediaFields: string[] = [];
  const inputs: { role: string; ref: string }[] = [];
  for (const field of entry.fields) {
    if (isMedia(field.type)) {
      const asset = form.media[field.id];
      if (asset !== undefined && views.get(asset)?.kind === field.type) {
        mediaFields.push(field.id);
        inputs.push({ role: "media", ref: asset });
      }
      continue;
    }
    const set = form.values[field.id];
    if (field.type === "seed") {
      if (set !== undefined) values[field.id] = set;
      continue;
    }
    values[field.id] = set === undefined ? field.default : set;
  }
  const params: Record<string, unknown> = { workflow: entry.id };
  if (Object.keys(values).length > 0) params["values"] = values;
  if (mediaFields.length > 0) params["media_fields"] = mediaFields;
  params["count"] = form.count;
  const label = form.label.trim();
  if (label !== "") params["label"] = label;
  if (target !== null) params["target"] = { provider: target.provider, target: target.target };
  return { params, inputs, name: label === "" ? entry.name : label };
}

/** The most runs of one batch. */
export const COUNT_MAX = GEN_LIMITS.count;
/** The longest batch name. */
export const LABEL_MAX = GEN_LIMITS.labelChars;

// ---------------------------------------------------------------------------------------------
// Assets

/**
 * The asset files of the library the user can use, as the view draws them (not the ones that were
 * deleted or set aside).
 * @param state - the project state; null before the first read.
 * @returns id to view.
 */
export function assetViews(state: WireState | null): Map<string, AssetView> {
  const views = new Map<string, AssetView>();
  const library = state?.components.asset?.items;
  for (const file of state?.assets ?? []) {
    // The state lists an asset after it left the library (its import record remains): only an
    // asset the library holds and has not set aside (the picker's own predicate) can be used.
    const entry = library === undefined ? undefined : library[file.id];
    if (entry === undefined || entry.review === "held") continue;
    const kind = kindOfMime(file.mime);
    views.set(String(file.id), {
      id: String(file.id),
      name: file.name,
      kind,
      thumbUrl: file.thumb_url ?? (kind === "image" ? file.url : null),
      durationSec: file.duration_sec ?? null,
    });
  }
  return views;
}

/**
 * The assets of one kind the user can pick: adopted and waiting for review, newest first.
 * @param state - the project state; null before the first read.
 * @param views - the state's asset files, from `assetViews`.
 * @param kind - `image`, `audio` or `video`.
 * @returns the picker's items.
 */
export function pickerItems(
  state: WireState | null,
  views: ReadonlyMap<string, AssetView>,
  kind: "image" | "audio" | "video",
): MediaPickerItem[] {
  const slice = state?.components.asset;
  if (slice === undefined) return [];
  const entries = Object.values(slice.items)
    .filter((entry) => entry.review !== "held")
    .toSorted((a, b) => (a.added_at < b.added_at ? 1 : a.added_at > b.added_at ? -1 : 0));
  const items: MediaPickerItem[] = [];
  for (const entry of entries) {
    const view = views.get(String(entry.id));
    if (view === undefined || view.kind !== kind) continue;
    items.push({
      id: view.id,
      name: view.name,
      kind: view.kind,
      thumbUrl: view.thumbUrl,
      durationSec: view.durationSec,
    });
  }
  return items;
}

// ---------------------------------------------------------------------------------------------
// Other projects

/**
 * @param answer - the answer of `GET /api/cs/projects`.
 * @param current - the open project, which is left out.
 * @returns the other projects, as listed; null when the answer is not a list of projects.
 */
export function projectChoices(answer: unknown, current: string | null): ProjectChoice[] | null {
  if (!Array.isArray(answer)) return null;
  const choices: ProjectChoice[] = [];
  const list: unknown[] = answer;
  for (const entry of list) {
    if (!isRecord(entry)) return null;
    const id = entry["id"];
    const title = entry["title"];
    if (typeof id !== "string" || typeof title !== "string") return null;
    if (id !== current) choices.push({ id, title });
  }
  return choices;
}

/** The name order: Korean collation with numbers by value. */
const NAME_ORDER = new Intl.Collator("ko", { numeric: true });

/**
 * @param answer - the answer of `GET /api/cs/state` for another project.
 * @returns its workflows by name; empty when it has no workflow component; null when the answer
 *   is not a project state.
 */
export function foreignWorkflows(answer: unknown): ForeignWorkflow[] | null {
  if (!isRecord(answer) || !isRecord(answer["components"])) return null;
  const slice = answer["components"]["workflow"];
  if (slice === undefined) return [];
  if (!isRecord(slice) || !isRecord(slice["items"])) return null;
  const found: ForeignWorkflow[] = [];
  for (const entry of Object.values(slice["items"])) {
    if (!isRecord(entry)) continue;
    const id = entry["id"];
    const name = entry["name"];
    const description = entry["description"];
    const fields = entry["fields"];
    if (typeof id !== "string" || typeof name !== "string") continue;
    const nodes = entry["nodes"];
    const summary = [
      typeof nodes === "number" ? strings.list.nodes(nodes) : null,
      Array.isArray(fields) ? strings.list.fields(fields.length) : null,
      typeof description === "string" && description !== "" ? description : null,
    ]
      .filter((part) => part !== null)
      .join(" · ");
    found.push({ id, name, summary });
  }
  return found.toSorted((a, b) => NAME_ORDER.compare(a.name, b.name));
}

/**
 * @param entry - the workflow.
 * @param form - the form.
 * @param views - the usable assets.
 * @returns the media fields whose pick can no longer be used (the asset is gone or of another kind).
 */
export function unusablePicks(
  entry: WorkflowEntry,
  form: FormState,
  views: ReadonlyMap<string, AssetView>,
): WorkflowParam[] {
  return entry.fields.filter((field) => {
    const asset = form.media[field.id];
    return isMedia(field.type) && asset !== undefined && views.get(asset)?.kind !== field.type;
  });
}
