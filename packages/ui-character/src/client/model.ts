// The reference view's reading of the project state and of the other routes' answers: pure
// functions from the wire state to the shapes of contract.ts, and the rules of the profile
// form (what changed, what is too long). One set of rules for the three kinds; the descriptor
// (kinds.ts) says where they differ. No React, no fetch.
// Spec: docs/archive/PLAN_3-6.md "캐릭터", docs/archive/PLAN_7-4.md "③ 레퍼런스 화면".

import type { WireState } from "@cs/api/wire";
import { kindOfMime } from "@cs/asset/types";
import type { MediaPickerItem } from "@cs/ui-kit";
import type { LibraryProjectItem } from "@cs/ui-library";
import type {
  AssetView,
  ForeignItem,
  ItemRow,
  ProfileChanges,
  ProfileDraft,
  ProfileField,
  ProjectChoice,
  RefItem,
  RefRole,
  RefSlice,
  RoleGroup,
} from "./contract.ts";
import type { KindDescriptor, RefKind } from "./kinds.ts";
import { KINDS, REF_KINDS, TAG_FIELDS, refKindOf } from "./kinds.ts";
import { strings } from "./strings.ts";

/** The name order: Korean collation with numbers by value. */
const NAME_ORDER = new Intl.Collator("ko", { numeric: true });

/**
 * @param value - any value.
 * @returns whether it is a non-null object (not an array), to read members of.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param value - any value.
 * @returns whether it has the shape of a reference slice: an `items` object and a `roles` list.
 *   The items are the server's own; their members are not checked one by one.
 */
function isRefSlice(value: unknown): value is RefSlice {
  return isRecord(value) && isRecord(value["items"]) && Array.isArray(value["roles"]);
}

/**
 * @param kind - the kind.
 * @param state - the project state; null before the first read.
 * @returns the kind's slice; null while the state is not read or has no such component.
 */
export function refSliceOf(kind: KindDescriptor, state: WireState | null): RefSlice | null {
  if (state === null) return null;
  const slice: unknown = Reflect.get(state.components, kind.component);
  return isRefSlice(slice) ? slice : null;
}

/**
 * @param state - the project state; null before the first read.
 * @returns the kinds whose component the project has, in the order of the sub-tabs.
 */
export function availableKinds(state: WireState | null): RefKind[] {
  return REF_KINDS.filter((kind) => refSliceOf(KINDS[kind], state) !== null);
}

/**
 * @param name - an item name.
 * @returns the key names are compared by: normal form C, trimmed, lower case (the server's rule).
 */
export function nameKey(name: string): string {
  return name.normalize("NFC").trim().toLowerCase();
}

/**
 * @param text - a text.
 * @returns its length in code points, which is what the server's limits count.
 */
export function lengthOf(text: string): number {
  return Array.from(text).length;
}

/**
 * @param item - an item of any kind.
 * @param field - a text field of its kind.
 * @returns the field's value; empty when the item does not hold a text there.
 */
export function textOf(item: RefItem, field: string): string {
  const value: unknown = Reflect.get(item, field);
  return typeof value === "string" ? value : "";
}

/**
 * Every asset file the state lists, as the view draws it.
 * @param state - the project state; null before the first read.
 * @returns id to view.
 */
export function assetViews(state: WireState | null): Map<string, AssetView> {
  const views = new Map<string, AssetView>();
  for (const file of state?.assets ?? []) {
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
 * The image assets of the library the user can pick: adopted and waiting for review, newest first.
 * @param state - the project state; null before the first read.
 * @param views - the state's asset files, from `assetViews`.
 * @returns the picker's items.
 */
export function pickerItems(
  state: WireState | null,
  views: ReadonlyMap<string, AssetView>,
): MediaPickerItem[] {
  const slice = state?.components.asset;
  if (slice === undefined) return [];
  const entries = Object.values(slice.items)
    .filter((entry) => entry.review !== "held")
    .toSorted((a, b) => (a.added_at < b.added_at ? 1 : a.added_at > b.added_at ? -1 : 0));
  const items: MediaPickerItem[] = [];
  for (const entry of entries) {
    const view = views.get(String(entry.id));
    if (view === undefined || view.kind !== "image") continue;
    items.push({ id: view.id, name: view.name, kind: view.kind, thumbUrl: view.thumbUrl });
  }
  return items;
}

/**
 * @param slice - the items of a kind.
 * @param ref - an item as a call names it: an id or a name; undefined or empty for "the only one".
 * @returns the item's id; null when no item matches.
 */
function resolveItem(slice: RefSlice, ref: unknown): string | null {
  const items = Object.values(slice.items);
  if (ref === undefined || (typeof ref === "string" && ref.trim() === "")) {
    const only = items.length === 1 ? items[0] : undefined;
    return only === undefined ? null : only.id;
  }
  if (typeof ref !== "string") return null;
  const byId = items.find((item) => item.id === ref);
  if (byId !== undefined) return byId.id;
  const key = nameKey(ref);
  const byName = items.find((item) => nameKey(item.name) === key);
  return byName === undefined ? null : byName.id;
}

/**
 * The items an agent's `<component>.update` proposal waits on.
 * @param kind - the kind.
 * @param state - the project state.
 * @param slice - its slice of the kind.
 * @returns the ids of the items with a pending proposal.
 */
export function proposedItems(
  kind: KindDescriptor,
  state: WireState,
  slice: RefSlice,
): Set<string> {
  const found = new Set<string>();
  for (const proposal of Object.values(state.components.proj.proposals)) {
    if (proposal.status !== "pending" || proposal.operation !== kind.operations.update) continue;
    const id = resolveItem(slice, proposal.params[kind.idParam]);
    if (id !== null) found.add(id);
  }
  return found;
}

/**
 * The list column: every item that matches the search, by name.
 * @param slice - the items of a kind.
 * @param views - the state's asset files.
 * @param proposed - the ids with a pending proposal.
 * @param query - what the user typed; every word must be in the name, the summary or a tag.
 * @returns the rows.
 */
export function itemRows(
  slice: RefSlice,
  views: ReadonlyMap<string, AssetView>,
  proposed: ReadonlySet<string>,
  query: string,
): ItemRow[] {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "");
  const rows: ItemRow[] = [];
  const items = Object.values(slice.items).toSorted((a, b) => NAME_ORDER.compare(a.name, b.name));
  for (const item of items) {
    const haystack = [item.name, item.summary, ...item.prompt_tags, ...item.negative_tags]
      .join("\n")
      .toLowerCase();
    if (!words.every((word) => haystack.includes(word))) continue;
    rows.push({
      id: item.id,
      name: item.name,
      summary: item.summary,
      portrait: item.portrait === null ? null : (views.get(item.portrait) ?? null),
      proposal: proposed.has(item.id),
    });
  }
  return rows;
}

/**
 * @param slice - the items of a kind.
 * @returns them as the shared library dialog lists the project's items, by name.
 */
export function libraryItems(slice: RefSlice): LibraryProjectItem[] {
  return Object.values(slice.items)
    .toSorted((a, b) => NAME_ORDER.compare(a.name, b.name))
    .map((item) => ({
      id: item.id,
      name: item.name,
      sharedId: item.shared_id ?? null,
      sharedRev: item.shared_rev ?? null,
    }));
}

/**
 * @param kind - the kind of the item.
 * @param item - an item.
 * @returns the form's starting values.
 */
export function draftOf(kind: KindDescriptor, item: RefItem): ProfileDraft {
  const text: Record<string, string> = {};
  for (const field of kind.textFields) text[field] = textOf(item, field);
  return {
    name: item.name,
    text,
    prompt_tags: [...item.prompt_tags],
    negative_tags: [...item.negative_tags],
  };
}

/**
 * @param tags - tags as typed.
 * @returns the list the server would keep: trimmed, empty ones and exact repeats dropped.
 */
function cleanTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.normalize("NFC").trim();
    if (tag === "" || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

/**
 * @param a - a tag list.
 * @param b - a tag list.
 * @returns whether they hold the same tags in the same order.
 */
function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((tag, index) => tag === b[index]);
}

/**
 * @param kind - the kind.
 * @returns every field of the form, in the order a save names them.
 */
function formFields(kind: KindDescriptor): string[] {
  return ["name", ...kind.textFields, ...TAG_FIELDS];
}

/**
 * The fields of a draft that differ from the item, each in the form the server keeps.
 * @param kind - the kind of the item.
 * @param item - the item as the state holds it.
 * @param draft - the form's values.
 * @returns the changed fields only; empty when the draft says what the item already does.
 */
export function changesOf(
  kind: KindDescriptor,
  item: RefItem,
  draft: ProfileDraft,
): ProfileChanges {
  const changes: ProfileChanges = {};
  const name = draft.name.normalize("NFC").trim();
  if (name !== item.name) changes["name"] = name;
  for (const field of kind.textFields) {
    const value = (draft.text[field] ?? "").normalize("NFC").trim();
    if (value !== textOf(item, field)) changes[field] = value;
  }
  for (const field of TAG_FIELDS) {
    const value = cleanTags(draft[field]);
    if (!sameTags(value, item[field])) changes[field] = value;
  }
  return changes;
}

/**
 * @param kind - the kind of the draft.
 * @param draft - a draft.
 * @param changes - fields to put into it.
 * @returns a copy of the draft with those fields set.
 */
export function applyChanges(
  kind: KindDescriptor,
  draft: ProfileDraft,
  changes: ProfileChanges,
): ProfileDraft {
  const next: ProfileDraft = { ...draft, text: { ...draft.text } };
  for (const field of kind.textFields) {
    const value = changes[field];
    if (typeof value === "string") next.text[field] = value;
  }
  const name = changes["name"];
  if (typeof name === "string") next.name = name;
  for (const field of TAG_FIELDS) {
    const value = changes[field];
    if (Array.isArray(value)) next[field] = [...value];
  }
  return next;
}

/**
 * @param draft - a draft.
 * @returns its fields flat, by field name, as an item and a save name them.
 */
function flatOf(draft: ProfileDraft): Record<string, string | string[]> {
  return {
    ...draft.text,
    name: draft.name,
    prompt_tags: draft.prompt_tags,
    negative_tags: draft.negative_tags,
  };
}

/** What a draft's own save sent, and the item before it, until the save arrives. */
export interface PendingSave {
  readonly sent: ProfileChanges;
  readonly before: RefItem;
}

/**
 * @param kind - the kind of the item.
 * @param base - the item a draft is measured against.
 * @param sent - the fields a save wrote.
 * @returns the base after the save: the sent fields are the base's values now.
 */
export function baseAfterSave(kind: KindDescriptor, base: RefItem, sent: ProfileChanges): RefItem {
  const draft = applyChanges(kind, draftOf(kind, base), sent);
  return {
    ...base,
    ...draft.text,
    name: draft.name,
    prompt_tags: draft.prompt_tags,
    negative_tags: draft.negative_tags,
  };
}

/**
 * Record one more save of a draft.
 * @param kind - the kind of the item.
 * @param base - the base the draft was measured against when the save was sent.
 * @param pending - the saves that have not arrived yet; null for none.
 * @param sent - the fields this save sent.
 * @returns the pending saves with this one in: the fields it sent, and for each of them the value
 *   it had in `base` (the old value an item that has not received the save still holds).
 */
export function addPending(
  kind: KindDescriptor,
  base: RefItem,
  pending: PendingSave | null,
  sent: ProfileChanges,
): PendingSave {
  const fromBase = flatOf(draftOf(kind, base));
  const picked: ProfileChanges = {};
  for (const field of formFields(kind)) {
    if (field in sent) picked[field] = fromBase[field];
  }
  return {
    sent: { ...pending?.sent, ...sent },
    before: baseAfterSave(kind, pending?.before ?? base, picked),
  };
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
 * @param kind - the kind of the item.
 * @param item - the item now.
 * @param pending - a draft's own save.
 * @returns whether the item holds every value the save sent: the save has arrived.
 */
export function pendingShown(kind: KindDescriptor, item: RefItem, pending: PendingSave): boolean {
  const expected = applyChanges(kind, draftOf(kind, item), pending.sent);
  return Object.keys(changesOf(kind, item, expected)).length === 0;
}

/**
 * The fields someone else changed under a draft: where the item differs from the draft's base,
 * leaving out the fields of the draft's own save that have not arrived yet.
 * @param kind - the kind of the item.
 * @param base - the item the draft is measured against (own saves already applied).
 * @param item - the item now.
 * @param pending - the draft's own save that may not have arrived; null for none.
 * @returns the names of the fields changed from outside.
 */
export function foreignFields(
  kind: KindDescriptor,
  base: RefItem,
  item: RefItem,
  pending: PendingSave | null,
): string[] {
  const differs = Object.keys(changesOf(kind, base, draftOf(kind, item)));
  if (pending === null) return differs;
  const movedFromBefore = changesOf(kind, pending.before, draftOf(kind, item));
  return differs.filter((field) => !(field in pending.sent) || field in movedFromBefore);
}

/** A note field: what the user typed, and the note that was sent and is not yet seen stored. */
export interface NoteField {
  /** What the user typed; null while the field follows the stored note. */
  readonly draft: string | null;
  /** The note last sent; null once it is seen stored, or when none was sent. */
  readonly sent: string | null;
}

/** A note field nobody has typed in. */
export const NOTE_FIELD: NoteField = { draft: null, sent: null };

/**
 * @param field - a note field.
 * @param stored - the stored note as the field sees it.
 * @returns the note to send, or null when there is nothing new: the text equals the note last
 *   sent, or the stored note when none is on its way. The stored note lags behind a save for a
 *   moment, so comparing with it alone would skip a change made right after another.
 */
export function noteToSend(field: NoteField, stored: string): string | null {
  if (field.draft === null) return null;
  const typed = field.draft.trim();
  return typed === (field.sent ?? stored) ? null : typed;
}

/**
 * The field after the stored note moved under it. While a note of ours is on its way, the stored
 * note that arrives is that note or a state from before it: the field waits for ours, then
 * follows it unless more was typed since. With none on its way the change was made elsewhere: a
 * field with nothing typed follows it, what was typed stays.
 * @param field - the field.
 * @param before - the stored note before it moved.
 * @param now - the stored note now.
 * @returns the field after.
 */
export function noteFieldAfter(field: NoteField, before: string, now: string): NoteField {
  const typed = field.draft === null ? null : field.draft.trim();
  if (field.sent !== null) {
    if (now !== field.sent) return field;
    return { draft: typed === now ? null : field.draft, sent: null };
  }
  return { draft: typed === before ? null : field.draft, sent: null };
}

/**
 * @param roles - the project's roles now.
 * @param seen - the keys of the roles a roles editor already knows (it opened with them, or merged them).
 * @returns the roles that are new to the editor, in the project's order.
 */
export function unseenRoles(roles: readonly RefRole[], seen: readonly string[]): RefRole[] {
  const known = new Set(seen);
  return roles.filter((role) => !known.has(role.key));
}

/**
 * @param kind - the kind.
 * @param field - a field of the form.
 * @returns the most characters the field holds (for a tag field, the most in one tag).
 */
export function textLimit(kind: KindDescriptor, field: ProfileField): number {
  if (field === "name") return kind.limits.nameChars;
  if (field === "summary") return kind.limits.summaryChars;
  if (field === "notes") return kind.limits.notesChars;
  if (field === "prompt_tags" || field === "negative_tags") return kind.limits.tagChars;
  return kind.limits.proseChars;
}

/**
 * Check a draft against the rules the operation applies, so the reason shows beside the field
 * and not in a toast.
 * @param kind - the kind of the item.
 * @param draft - the form's values.
 * @param slice - the items of the kind, for the name check.
 * @param self - the id of the item being edited.
 * @returns the reason for each field that breaks a rule.
 */
export function draftErrors(
  kind: KindDescriptor,
  draft: ProfileDraft,
  slice: RefSlice,
  self: string,
): Partial<Record<ProfileField, string>> {
  const errors: Partial<Record<ProfileField, string>> = {};
  const name = draft.name.normalize("NFC").trim();
  if (name === "") errors["name"] = strings.profile.errorNameEmpty;
  else if (lengthOf(name) > kind.limits.nameChars) {
    errors["name"] = strings.profile.errorTooLong(kind.limits.nameChars);
  } else if (
    Object.values(slice.items).some(
      (other) => other.id !== self && nameKey(other.name) === nameKey(name),
    )
  ) {
    errors["name"] = kind.strings.errorNameTaken;
  }
  for (const field of kind.textFields) {
    const max = textLimit(kind, field);
    if (lengthOf((draft.text[field] ?? "").normalize("NFC").trim()) > max) {
      errors[field] = strings.profile.errorTooLong(max);
    }
  }
  for (const field of TAG_FIELDS) {
    const tags = cleanTags(draft[field]);
    if (tags.length > kind.limits.tags) {
      errors[field] = strings.profile.errorTooManyTags(kind.limits.tags);
    } else if (tags.some((tag) => lengthOf(tag) > kind.limits.tagChars)) {
      errors[field] = strings.profile.errorTagTooLong(kind.limits.tagChars);
    }
  }
  return errors;
}

/**
 * @param item - an item.
 * @param roles - the project's roles of its kind, in order.
 * @param views - the state's asset files.
 * @returns the item's references grouped by role in the order of the roles; the references of a
 *   role the project no longer has come last, one group per such role. Empty groups are left out.
 */
export function roleGroups(
  item: RefItem,
  roles: readonly RefRole[],
  views: ReadonlyMap<string, AssetView>,
): RoleGroup[] {
  const groups: RoleGroup[] = [];
  const known = new Set(roles.map((role) => role.key));
  const refsOf = (key: string) =>
    item.references
      .filter((reference) => reference.role === key)
      .map((reference) => ({
        asset: reference.asset,
        view: views.get(reference.asset) ?? null,
        note: reference.note,
        role: reference.role,
      }));
  for (const role of roles) {
    const references = refsOf(role.key);
    if (references.length > 0)
      groups.push({ key: role.key, label: role.label, known: true, references });
  }
  const orphans = [
    ...new Set(item.references.map((reference) => reference.role).filter((key) => !known.has(key))),
  ];
  for (const key of orphans) {
    groups.push({ key, label: key, known: false, references: refsOf(key) });
  }
  return groups;
}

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

/**
 * @param kind - the kind to read.
 * @param answer - the answer of `GET /api/cs/state` for another project.
 * @returns its items of the kind by name; empty when it has no such component; null when the
 *   answer is not a project state.
 */
export function foreignItems(kind: KindDescriptor, answer: unknown): ForeignItem[] | null {
  if (!isRecord(answer) || !isRecord(answer["components"])) return null;
  const slice = answer["components"][kind.component];
  if (slice === undefined) return [];
  if (!isRecord(slice) || !isRecord(slice["items"])) return null;
  const found: ForeignItem[] = [];
  for (const entry of Object.values(slice["items"])) {
    if (!isRecord(entry)) continue;
    const id = entry["id"];
    const name = entry["name"];
    const summary = entry["summary"];
    if (typeof id !== "string" || typeof name !== "string") continue;
    found.push({ id, name, summary: typeof summary === "string" ? summary : "" });
  }
  return found.toSorted((a, b) => NAME_ORDER.compare(a.name, b.name));
}

/** What a focus request (`csShell.openView`) asks of this view: a sub-tab, and an item in it. */
export interface RefFocus {
  readonly kind: RefKind;
  /** The item to select; null to only show the sub-tab. */
  readonly id: string | null;
}

/**
 * @param target - the target of a focus request.
 * @returns what it asks: `{ characterId }`, `{ locationId }` or `{ styleId }` name an item,
 *   `{ ref: "<kind>" }` a sub-tab; null when it asks neither.
 */
export function focusOf(target: Readonly<Record<string, unknown>>): RefFocus | null {
  for (const kind of REF_KINDS) {
    const id = target[KINDS[kind].requestKey];
    if (typeof id === "string" && id !== "") return { kind, id };
  }
  const kind = refKindOf(target["ref"]);
  return kind === null ? null : { kind, id: null };
}
