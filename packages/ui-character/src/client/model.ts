// The character view's reading of the project state and of the other routes' answers: pure
// functions from the wire state to the shapes of contract.ts, and the rules of the profile
// form (what changed, what is too long). No React, no fetch. Spec: docs/archive/PLAN_3-6.md "캐릭터".

import type { WireState } from "@cs/api/wire";
import { kindOfMime } from "@cs/asset/types";
import { CHAR_LIMITS, CHAR_TAG_FIELDS, CHAR_TEXT_FIELDS } from "@cs/character/types";
import type { CharSlice, CharacterItem, CharacterRole } from "@cs/character/types";
import { CHAR_OPERATIONS } from "@cs/character/types";
import type { MediaPickerItem } from "@cs/ui-kit";
import type {
  AssetView,
  CharacterRow,
  ForeignCharacter,
  ProfileChanges,
  ProfileDraft,
  ProfileField,
  ProjectChoice,
  RoleGroup,
} from "./contract.ts";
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
 * @returns whether it has the shape of a character slice: an `items` object and a `roles` list.
 *   The items are the server's own; their members are not checked one by one.
 */
function isCharSlice(value: unknown): value is CharSlice {
  return isRecord(value) && isRecord(value["items"]) && Array.isArray(value["roles"]);
}

/**
 * @param state - the project state; null before the first read.
 * @returns the `char` slice; null while the state is not read or has no character component.
 */
export function charSliceOf(state: WireState | null): CharSlice | null {
  if (state === null) return null;
  const slice: unknown = Reflect.get(state.components, "char");
  return isCharSlice(slice) ? slice : null;
}

/**
 * @param name - a character name.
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
 * @param slice - the characters.
 * @param ref - a character as a call names it: an id or a name; undefined or empty for "the only one".
 * @returns the character's id; null when no character matches.
 */
function resolveCharacter(slice: CharSlice, ref: unknown): string | null {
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
 * The characters an agent's `char.update` proposal waits on.
 * @param state - the project state.
 * @param slice - its `char` slice.
 * @returns the ids of the characters with a pending proposal.
 */
export function proposedCharacters(state: WireState, slice: CharSlice): Set<string> {
  const found = new Set<string>();
  for (const proposal of Object.values(state.components.proj.proposals)) {
    if (proposal.status !== "pending" || proposal.operation !== CHAR_OPERATIONS.update) continue;
    const id = resolveCharacter(slice, proposal.params["character"]);
    if (id !== null) found.add(id);
  }
  return found;
}

/**
 * The list column: every character that matches the search, by name.
 * @param slice - the characters.
 * @param views - the state's asset files.
 * @param proposed - the ids with a pending proposal.
 * @param query - what the user typed; every word must be in the name, the summary or a tag.
 * @returns the rows.
 */
export function characterRows(
  slice: CharSlice,
  views: ReadonlyMap<string, AssetView>,
  proposed: ReadonlySet<string>,
  query: string,
): CharacterRow[] {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "");
  const rows: CharacterRow[] = [];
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
      portrait: item.portrait === null ? null : (views.get(String(item.portrait)) ?? null),
      proposal: proposed.has(item.id),
    });
  }
  return rows;
}

/**
 * @param item - a character.
 * @returns the form's starting values.
 */
export function draftOf(item: CharacterItem): ProfileDraft {
  return {
    name: item.name,
    summary: item.summary,
    appearance: item.appearance,
    personality: item.personality,
    background: item.background,
    speech_style: item.speech_style,
    voice_hint: item.voice_hint,
    restrictions: item.restrictions,
    notes: item.notes,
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

/** The text fields of the form in the order they are drawn, after the name. */
export const FORM_TEXT_FIELDS = CHAR_TEXT_FIELDS;
/** The tag fields of the form. */
export const FORM_TAG_FIELDS = CHAR_TAG_FIELDS;

/**
 * The fields of a draft that differ from the character, each in the form the server keeps.
 * @param item - the character as the state holds it.
 * @param draft - the form's values.
 * @returns the changed fields only; empty when the draft says what the character already does.
 */
export function changesOf(item: CharacterItem, draft: ProfileDraft): ProfileChanges {
  const changes: ProfileChanges = {};
  const name = draft.name.normalize("NFC").trim();
  if (name !== item.name) changes.name = name;
  for (const field of CHAR_TEXT_FIELDS) {
    const value = draft[field].normalize("NFC").trim();
    if (value !== item[field]) changes[field] = value;
  }
  for (const field of CHAR_TAG_FIELDS) {
    const value = cleanTags(draft[field]);
    if (!sameTags(value, item[field])) changes[field] = value;
  }
  return changes;
}

/** What a draft's own save sent, and the character before it, until the save arrives. */
export interface PendingSave {
  readonly sent: ProfileChanges;
  readonly before: CharacterItem;
}

/**
 * @param base - the character a draft is measured against.
 * @param sent - the fields a save wrote.
 * @returns the base after the save: the sent fields are the base's values now.
 */
export function baseAfterSave(base: CharacterItem, sent: ProfileChanges): CharacterItem {
  const draft = applyChanges(draftOf(base), sent);
  return { ...base, ...draft };
}

/**
 * Record one more save of a draft.
 * @param base - the base the draft was measured against when the save was sent.
 * @param pending - the saves that have not arrived yet; null for none.
 * @param sent - the fields this save sent.
 * @returns the pending saves with this one in: the fields it sent, and for each of them the value
 *   it had in `base` (the old value a character that has not received the save still holds).
 */
export function addPending(
  base: CharacterItem,
  pending: PendingSave | null,
  sent: ProfileChanges,
): PendingSave {
  const fromBase = draftOf(base);
  const picked: ProfileChanges = {};
  for (const field of ["name", ...CHAR_TEXT_FIELDS, ...CHAR_TAG_FIELDS] as const) {
    if (field in sent) picked[field] = fromBase[field];
  }
  return {
    sent: { ...pending?.sent, ...sent },
    before: baseAfterSave(pending?.before ?? base, picked),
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
 * @param item - the character now.
 * @param pending - a draft's own save.
 * @returns whether the character holds every value the save sent: the save has arrived.
 */
export function pendingShown(item: CharacterItem, pending: PendingSave): boolean {
  const expected = applyChanges(draftOf(item), pending.sent);
  return Object.keys(changesOf(item, expected)).length === 0;
}

/**
 * The fields someone else changed under a draft: where the character differs from the draft's
 * base, leaving out the fields of the draft's own save that have not arrived yet.
 * @param base - the character the draft is measured against (own saves already applied).
 * @param item - the character now.
 * @param pending - the draft's own save that may not have arrived; null for none.
 * @returns the names of the fields changed from outside.
 */
export function foreignFields(
  base: CharacterItem,
  item: CharacterItem,
  pending: PendingSave | null,
): string[] {
  const differs = Object.keys(changesOf(base, draftOf(item)));
  if (pending === null) return differs;
  const movedFromBefore = changesOf(pending.before, draftOf(item));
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
export function unseenRoles(
  roles: readonly CharacterRole[],
  seen: readonly string[],
): CharacterRole[] {
  const known = new Set(seen);
  return roles.filter((role) => !known.has(role.key));
}

/**
 * @param draft - a draft.
 * @param changes - fields to put into it.
 * @returns a copy of the draft with those fields set.
 */
export function applyChanges(draft: ProfileDraft, changes: ProfileChanges): ProfileDraft {
  const next = { ...draft };
  for (const field of CHAR_TEXT_FIELDS) {
    const value = changes[field];
    if (typeof value === "string") next[field] = value;
  }
  const name = changes.name;
  if (typeof name === "string") next.name = name;
  for (const field of CHAR_TAG_FIELDS) {
    const value = changes[field];
    if (Array.isArray(value)) next[field] = [...value];
  }
  return next;
}

/**
 * @param field - a field of the form.
 * @returns the most characters the field holds (for a tag field, the most in one tag).
 */
export function textLimit(field: ProfileField): number {
  if (field === "name") return CHAR_LIMITS.nameChars;
  if (field === "summary") return CHAR_LIMITS.summaryChars;
  if (field === "notes") return CHAR_LIMITS.notesChars;
  if (field === "prompt_tags" || field === "negative_tags") return CHAR_LIMITS.tagChars;
  return CHAR_LIMITS.proseChars;
}

/**
 * Check a draft against the rules the operation applies, so the reason shows beside the field
 * and not in a toast.
 * @param draft - the form's values.
 * @param slice - the characters, for the name check.
 * @param self - the id of the character being edited.
 * @returns the reason for each field that breaks a rule.
 */
export function draftErrors(
  draft: ProfileDraft,
  slice: CharSlice,
  self: string,
): Partial<Record<ProfileField, string>> {
  const errors: Partial<Record<ProfileField, string>> = {};
  const name = draft.name.normalize("NFC").trim();
  if (name === "") errors.name = strings.profile.errorNameEmpty;
  else if (lengthOf(name) > CHAR_LIMITS.nameChars) {
    errors.name = strings.profile.errorTooLong(CHAR_LIMITS.nameChars);
  } else if (
    Object.values(slice.items).some(
      (other) => other.id !== self && nameKey(other.name) === nameKey(name),
    )
  ) {
    errors.name = strings.profile.errorNameTaken;
  }
  for (const field of CHAR_TEXT_FIELDS) {
    const max = textLimit(field);
    if (lengthOf(draft[field].normalize("NFC").trim()) > max) {
      errors[field] = strings.profile.errorTooLong(max);
    }
  }
  for (const field of CHAR_TAG_FIELDS) {
    const tags = cleanTags(draft[field]);
    if (tags.length > CHAR_LIMITS.tags) {
      errors[field] = strings.profile.errorTooManyTags(CHAR_LIMITS.tags);
    } else if (tags.some((tag) => lengthOf(tag) > CHAR_LIMITS.tagChars)) {
      errors[field] = strings.profile.errorTagTooLong(CHAR_LIMITS.tagChars);
    }
  }
  return errors;
}

/**
 * @param item - a character.
 * @param roles - the project's roles, in order.
 * @param views - the state's asset files.
 * @returns the character's references grouped by role in the order of the roles; the references
 *   of a role the project no longer has come last, one group per such role. Empty groups are left out.
 */
export function roleGroups(
  item: CharacterItem,
  roles: readonly CharacterRole[],
  views: ReadonlyMap<string, AssetView>,
): RoleGroup[] {
  const groups: RoleGroup[] = [];
  const known = new Set(roles.map((role) => role.key));
  const refsOf = (key: string) =>
    item.references
      .filter((reference) => reference.role === key)
      .map((reference) => ({
        asset: String(reference.asset),
        view: views.get(String(reference.asset)) ?? null,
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
 * @param answer - the answer of `GET /api/cs/state` for another project.
 * @returns its characters by name; empty when it has no character component; null when the
 *   answer is not a project state.
 */
export function foreignCharacters(answer: unknown): ForeignCharacter[] | null {
  if (!isRecord(answer) || !isRecord(answer["components"])) return null;
  const slice = answer["components"]["char"];
  if (slice === undefined) return [];
  if (!isRecord(slice) || !isRecord(slice["items"])) return null;
  const found: ForeignCharacter[] = [];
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
