/**
 * The reducer of the character component: it turns the done records of the `char.*` operations into the `char` state
 * slice (a project's characters and the reference roles). The rules are in `docs/archive/PLAN_2-3e.md` ("데이터").
 *
 * The reducer is pure and never throws. The `report` of a record is outside data to it: a record whose report does not
 * parse is skipped. The operations resolve every name to an ID before they write the report, so the reducer never
 * reads a record's params. The profile is not versioned here: the project's history is the version store, so an undo
 * of a step brings the earlier profile back.
 *
 * @module @cs/character/reducer
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import { z as zod } from "zod";
import type {
  AssetId,
  ProjectId,
  ProjectRecord,
  Reducer,
  RecordId,
  ReferenceKindSpec,
} from "@cs/project/types";
import { ellipsize, nameKey } from "./fields.ts";
import { DEFAULT_ROLES } from "./strings.ts";
import {
  CHAR_COMPONENT,
  CHAR_LIMITS,
  CHAR_OPERATIONS,
  CHARACTER_REFERENCE_KIND,
  type CharField,
  type CharFieldValue,
  type CharRevision,
  type CharSlice,
  type CharacterItem,
  type CharacterReference,
  type CharacterRole,
} from "./types.ts";

/** The report of `char.delete`: the character that went. `name` is for the summary line. */
export interface CharDeleteReport {
  character: RecordId;
  name: string;
}

/** The report of `char.remove_reference`: the images that stopped being references of the character. */
export interface CharRemoveReport {
  character: RecordId;
  name: string;
  removed: AssetId[];
}

/** The report of `char.set_reference`: what to change about one reference; null means the call left it alone. */
export interface CharSetReferenceReport {
  character: RecordId;
  name: string;
  asset: AssetId;
  /** The role key the reference has afterwards. */
  role: string;
  note: string | null;
  /** The index among the references of the role, from 0; the reducer clamps it to the end. */
  position: number | null;
}

/** The report of `char.set_roles`: the whole new list. */
export interface CharSetRolesReport {
  roles: CharacterRole[];
}

const roleSchema = zod.object({ key: zod.string(), label: zod.string() });
const referenceSchema = zod.object({ asset: zod.string(), role: zod.string(), note: zod.string() });
const itemSchema = zod.object({
  id: zod.string(),
  name: zod.string(),
  summary: zod.string(),
  appearance: zod.string(),
  personality: zod.string(),
  background: zod.string(),
  speech_style: zod.string(),
  // Optional default preserves replay compatibility with records created before stage 6-1.
  voice_hint: zod.string().default(""),
  restrictions: zod.string(),
  prompt_tags: zod.array(zod.string()),
  negative_tags: zod.array(zod.string()),
  notes: zod.string(),
  portrait: zod.string().nullable(),
  references: zod.array(referenceSchema),
  created_at: zod.string(),
  updated_at: zod.string(),
  copied_from: zod.object({ project: zod.string(), character: zod.string() }).optional(),
  shared_id: zod.string().min(1).optional(),
  shared_rev: zod.number().int().positive().optional(),
});
const madeSchema = zod.object({ character: itemSchema, new_roles: zod.array(roleSchema) });
const updateSchema = zod.object({
  character: zod.string(),
  changed: zod.object({
    name: zod.string().optional(),
    summary: zod.string().optional(),
    appearance: zod.string().optional(),
    personality: zod.string().optional(),
    background: zod.string().optional(),
    speech_style: zod.string().optional(),
    voice_hint: zod.string().optional(),
    restrictions: zod.string().optional(),
    notes: zod.string().optional(),
    prompt_tags: zod.array(zod.string()).optional(),
    negative_tags: zod.array(zod.string()).optional(),
    portrait: zod.string().nullable().optional(),
  }),
});
const referencesSchema = zod.object({
  character: zod.string(),
  role: zod.string(),
  note: zod.string(),
  added: zod.array(zod.string()),
  moved: zod.array(zod.string()),
  kept: zod.array(zod.string()),
  new_role: roleSchema.nullable(),
});
const removeSchema = zod.object({ character: zod.string(), removed: zod.array(zod.string()) });
const setReferenceSchema = zod.object({
  character: zod.string(),
  asset: zod.string(),
  role: zod.string(),
  note: zod.string().nullable(),
  position: zod.number().int().nonnegative().nullable(),
});
const setRolesSchema = zod.object({ roles: zod.array(roleSchema) });
const deleteSchema = zod.object({ character: zod.string() });

/** @returns the slice before any record: no characters and the default roles. */
export function initialSlice(): CharSlice {
  return { items: {}, roles: DEFAULT_ROLES.map((role) => ({ ...role })) };
}

/**
 * @param slice - the slice.
 * @param id - a character ID as text.
 * @returns the character, or undefined for none (an own key only).
 */
function find(slice: CharSlice, id: string): CharacterItem | undefined {
  return Object.hasOwn(slice.items, id) ? slice.items[brandString<RecordId>(id)] : undefined;
}

/**
 * @param item - a character.
 * @returns distinct portrait and reference assets in order.
 */
function characterAssets(item: CharacterItem): AssetId[] {
  const assets = new Set<AssetId>();
  if (item.portrait !== null) assets.add(item.portrait);
  for (const reference of item.references) assets.add(reference.asset);
  return [...assets];
}

/**
 * Existing revision list for `item`, seeded from its creation record if absent.
 * @param slice - the character slice.
 * @param item - the current character.
 * @returns revisions oldest first.
 */
function revisionsOf(slice: CharSlice, item: CharacterItem): CharRevision[] {
  const stored =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, item.id)
      ? slice.revisions[item.id]
      : undefined;
  return stored !== undefined && stored.length > 0
    ? stored
    : [{ record: item.id, assets: characterAssets(item) }];
}

/**
 * @param slice - the character slice.
 * @param id - a character ID.
 * @returns the record that wrote the character's current state (or `id` when absent).
 */
export function latestCharacterRecord(slice: CharSlice, id: RecordId): RecordId {
  const revs =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
      ? slice.revisions[id]
      : undefined;
  return revs?.at(-1)?.record ?? id;
}

/**
 * @param slice - the character slice.
 * @param id - a character ID.
 * @returns current 1-based version number, or null when no live character has that ID.
 */
export function latestCharacterVersion(slice: CharSlice, id: string): number | null {
  if (!Object.hasOwn(slice.items, id)) return null;
  const revs =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
      ? slice.revisions[id]
      : undefined;
  return revs !== undefined && revs.length > 0 ? revs.length : 1;
}

/**
 * @param slice - the slice.
 * @param item - a character.
 * @param roles - the roles of the slice afterwards.
 * @param revisions - updated revision map when a character state changed.
 * @returns the slice with the character put in (by its ID).
 */
function put(
  slice: CharSlice,
  item: CharacterItem,
  roles: CharacterRole[] = slice.roles,
  revisions: Record<string, CharRevision[]> | undefined = slice.revisions,
): CharSlice {
  return {
    items: { ...slice.items, [item.id]: item },
    roles,
    ...(revisions === undefined ? {} : { revisions }),
  };
}

/**
 * @param roles - the roles of the slice.
 * @param added - roles to add.
 * @returns the roles with the added ones whose key is new, at the end.
 */
function withRoles(roles: CharacterRole[], added: readonly CharacterRole[]): CharacterRole[] {
  const next = [...roles];
  for (const role of added) {
    if (!next.some((have) => have.key === role.key))
      next.push({ key: role.key, label: role.label });
  }
  return next;
}

/**
 * @param parsed - a character as a report holds it.
 * @param record - the record that made it.
 * @returns the character as the slice keeps it: the record is its ID and its time.
 */
function itemOf(parsed: zod.infer<typeof itemSchema>, record: ProjectRecord): CharacterItem {
  return {
    id: record.id,
    name: parsed.name,
    summary: parsed.summary,
    appearance: parsed.appearance,
    personality: parsed.personality,
    background: parsed.background,
    speech_style: parsed.speech_style,
    voice_hint: parsed.voice_hint,
    restrictions: parsed.restrictions,
    prompt_tags: [...parsed.prompt_tags],
    negative_tags: [...parsed.negative_tags],
    notes: parsed.notes,
    portrait: parsed.portrait === null ? null : brandString<AssetId>(parsed.portrait),
    references: parsed.references.map((reference) => ({
      asset: brandString<AssetId>(reference.asset),
      role: reference.role,
      note: reference.note,
    })),
    created_at: record.created_at,
    updated_at: record.created_at,
    ...(parsed.copied_from === undefined
      ? {}
      : {
          copied_from: {
            project: brandString<ProjectId>(parsed.copied_from.project),
            character: parsed.copied_from.character,
          },
        }),
    ...(parsed.shared_id === undefined ? {} : { shared_id: parsed.shared_id }),
    ...(parsed.shared_rev === undefined ? {} : { shared_rev: parsed.shared_rev }),
  };
}

/**
 * @param slice - the slice before.
 * @param record - a done `char.create`, `char.copy`, or `char.import_shared` record.
 * @returns the slice with the new character and the roles its references brought.
 */
function reduceMade(slice: CharSlice, record: ProjectRecord): CharSlice {
  const report = madeSchema.safeParse(record.report);
  if (!report.success) return slice;
  const made = itemOf(report.data.character, record);
  made.name = freeName(slice, made.name, made.id);
  const revisions: Record<string, CharRevision[]> = {
    ...slice.revisions,
    [made.id]: [{ record: record.id, assets: characterAssets(made) }],
  };
  return put(slice, made, withRoles(slice.roles, report.data.new_roles), revisions);
}

/**
 * @param slice - the slice before.
 * @param record - a done `char.sync_shared` record.
 * @returns the slice with the synced character updated in place and a new revision appended.
 */
function reduceSync(slice: CharSlice, record: ProjectRecord): CharSlice {
  const report = madeSchema.safeParse(record.report);
  if (!report.success) return slice;
  const parsed = report.data.character;
  const prev = find(slice, parsed.id);
  if (prev === undefined) return slice;
  const candidate = itemOf(parsed, record);
  const synced: CharacterItem = {
    ...candidate,
    id: prev.id,
    name: nameHeld(slice, candidate.name, prev.id) ? prev.name : candidate.name,
    created_at: prev.created_at,
    updated_at: record.created_at,
  };
  const revisions: Record<string, CharRevision[]> = {
    ...slice.revisions,
    [prev.id]: [
      ...revisionsOf(slice, prev),
      { record: record.id, assets: characterAssets(synced) },
    ],
  };
  return put(slice, synced, withRoles(slice.roles, report.data.new_roles), revisions);
}

/**
 * @param slice - the slice.
 * @param name - a name.
 * @param except - a character that does not count (the one being named).
 * @returns whether another character holds the name (`nameKey`).
 */
function nameHeld(slice: CharSlice, name: string, except: string): boolean {
  const key = nameKey(name);
  return Object.values(slice.items).some(
    (other) => other.id !== except && nameKey(other.name) === key,
  );
}

/**
 * The reducer is the arbiter of unique names: two calls whose checks both passed can both finish, and the later one
 * gets a free name here, the same on every replay.
 * @param slice - the slice before.
 * @param name - the name a made character asks for.
 * @param id - the made character's ID.
 * @returns the name when no other character holds it, else the name and ` (2)`, ` (3)`, … (the name cut so the result
 *   stays within `CHAR_LIMITS.nameChars`, never inside a surrogate pair).
 */
function freeName(slice: CharSlice, name: string, id: string): string {
  if (!nameHeld(slice, name, id)) return name;
  for (let n = 2; ; n++) {
    const suffix = ` (${String(n)})`;
    const room = Math.max(0, CHAR_LIMITS.nameChars - suffix.length);
    const base = Array.from(name).slice(0, room).join("").trimEnd();
    const candidate = `${base}${suffix}`;
    if (!nameHeld(slice, candidate, id)) return candidate;
  }
}

/**
 * @param slice - the slice before.
 * @param record - a done `char.update` record.
 * @returns the slice with the changed fields set.
 */
function reduceUpdate(slice: CharSlice, record: ProjectRecord): CharSlice {
  const report = updateSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.character);
  if (item === undefined) return slice;
  const next: CharacterItem = { ...item, updated_at: record.created_at };
  const { changed } = report.data;
  // A name another character holds meanwhile is left as it was; the other fields apply.
  if (changed.name !== undefined && !nameHeld(slice, changed.name, item.id)) {
    next.name = changed.name;
  }
  if (changed.summary !== undefined) next.summary = changed.summary;
  if (changed.appearance !== undefined) next.appearance = changed.appearance;
  if (changed.personality !== undefined) next.personality = changed.personality;
  if (changed.background !== undefined) next.background = changed.background;
  if (changed.speech_style !== undefined) next.speech_style = changed.speech_style;
  if (changed.voice_hint !== undefined) next.voice_hint = changed.voice_hint;
  if (changed.restrictions !== undefined) next.restrictions = changed.restrictions;
  if (changed.notes !== undefined) next.notes = changed.notes;
  if (changed.prompt_tags !== undefined) next.prompt_tags = [...changed.prompt_tags];
  if (changed.negative_tags !== undefined) next.negative_tags = [...changed.negative_tags];
  if (changed.portrait !== undefined) {
    next.portrait = changed.portrait === null ? null : brandString<AssetId>(changed.portrait);
  }
  const revisions: Record<string, CharRevision[]> = {
    ...slice.revisions,
    [item.id]: [...revisionsOf(slice, item), { record: record.id, assets: characterAssets(next) }],
  };
  return put(slice, next, slice.roles, revisions);
}

/**
 * @param slice - the slice before.
 * @param record - a done `char.delete` record.
 * @returns the slice without the character (revisions stay for downstream `stale` checks).
 */
function reduceDelete(slice: CharSlice, record: ProjectRecord): CharSlice {
  const report = deleteSchema.safeParse(record.report);
  if (!report.success) return slice;
  const gone = find(slice, report.data.character);
  if (gone === undefined) return slice;
  const items = { ...slice.items };
  Reflect.deleteProperty(items, gone.id);
  const revisions: Record<string, CharRevision[]> = {
    ...slice.revisions,
    [gone.id]: revisionsOf(slice, gone),
  };
  return { items, roles: slice.roles, revisions };
}

/**
 * Added images are appended, then the moved ones (each moved image leaves its place first); kept images stay where
 * they are. The call's note goes onto the added images; a moved or kept image (already a reference) keeps its note
 * unless the call's note is not empty.
 * @param slice - the slice before.
 * @param record - a done `char.add_references` record.
 * @returns the slice after.
 */
function reduceAddReferences(slice: CharSlice, record: ProjectRecord): CharSlice {
  const report = referencesSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.character);
  if (item === undefined) return slice;
  const { role, note, added, moved, kept } = report.data;
  const moving = new Set(moved);
  const keeping = new Set(kept);
  const oldNotes = new Map<string, string>();
  for (const reference of item.references) oldNotes.set(reference.asset, reference.note);
  const references: CharacterReference[] = [];
  for (const reference of item.references) {
    if (moving.has(reference.asset)) continue;
    references.push(
      note !== "" && keeping.has(reference.asset) && reference.role === role
        ? { ...reference, note }
        : reference,
    );
  }
  const have = new Set<string>(references.map((reference) => reference.asset));
  for (const asset of [...added, ...moved]) {
    if (have.has(asset)) continue;
    have.add(asset);
    // An image that was already a reference keeps its note unless the call gave one.
    const own = moving.has(asset) && note === "" ? (oldNotes.get(asset) ?? "") : note;
    references.push({ asset: brandString<AssetId>(asset), role, note: own });
  }
  const roles =
    report.data.new_role === null ? slice.roles : withRoles(slice.roles, [report.data.new_role]);
  const next = { ...item, references, updated_at: record.created_at };
  const revisions: Record<string, CharRevision[]> = {
    ...slice.revisions,
    [item.id]: [...revisionsOf(slice, item), { record: record.id, assets: characterAssets(next) }],
  };
  return put(slice, next, roles, revisions);
}

/**
 * @param slice - the slice before.
 * @param record - a done `char.remove_reference` record.
 * @returns the slice without those references; the images and the portrait are untouched.
 */
function reduceRemoveReference(slice: CharSlice, record: ProjectRecord): CharSlice {
  const report = removeSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.character);
  if (item === undefined) return slice;
  const gone = new Set(report.data.removed);
  const references = item.references.filter((reference) => !gone.has(reference.asset));
  const next = { ...item, references, updated_at: record.created_at };
  const revisions: Record<string, CharRevision[]> = {
    ...slice.revisions,
    [item.id]: [...revisionsOf(slice, item), { record: record.id, assets: characterAssets(next) }],
  };
  return put(slice, next, slice.roles, revisions);
}

/**
 * @param slice - the slice before.
 * @param record - a done `char.set_reference` record.
 * @returns the slice with the reference's role, note and place changed. A reference moved to another role without a
 *   position goes to the end of the array; with a position it goes before the reference that has that index among the
 *   references of the role, or after the last of them when the index is past the end.
 */
function reduceSetReference(slice: CharSlice, record: ProjectRecord): CharSlice {
  const report = setReferenceSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.character);
  if (item === undefined) return slice;
  const current = item.references.find((reference) => reference.asset === report.data.asset);
  if (current === undefined) return slice;
  const { role, note, position } = report.data;
  const changed: CharacterReference = {
    asset: current.asset,
    role,
    note: note ?? current.note,
  };
  let references: CharacterReference[];
  if (position === null && role === current.role) {
    references = item.references.map((reference) => (reference === current ? changed : reference));
  } else {
    const others = item.references.filter((reference) => reference !== current);
    const sameRole: number[] = [];
    others.forEach((reference, index) => {
      if (reference.role === role) sameRole.push(index);
    });
    let at = others.length;
    if (position !== null) {
      const before = sameRole[position];
      const last = sameRole.at(-1);
      if (before !== undefined) at = before;
      else if (last !== undefined) at = last + 1;
    }
    references = [...others.slice(0, at), changed, ...others.slice(at)];
  }
  const next = { ...item, references, updated_at: record.created_at };
  const revisions: Record<string, CharRevision[]> = {
    ...slice.revisions,
    [item.id]: [...revisionsOf(slice, item), { record: record.id, assets: characterAssets(next) }],
  };
  return put(slice, next, slice.roles, revisions);
}

/**
 * @param slice - the slice before.
 * @param record - a done `char.set_roles` record.
 * @returns the slice with the new role list; references keep their role keys whatever the list says.
 */
function reduceSetRoles(slice: CharSlice, record: ProjectRecord): CharSlice {
  const report = setRolesSchema.safeParse(record.report);
  if (!report.success) return slice;
  return {
    items: slice.items,
    roles: report.data.roles.map((role) => ({ ...role })),
    ...(slice.revisions === undefined ? {} : { revisions: slice.revisions }),
  };
}

/**
 * @param slice - the slice before.
 * @param record - a record of the history.
 * @returns the slice after the record; the same slice for a record this component does not interpret.
 */
function reduceRecord(slice: CharSlice, record: ProjectRecord): CharSlice {
  if (record.status !== "done") return slice;
  switch (record.operation) {
    case CHAR_OPERATIONS.create:
    case CHAR_OPERATIONS.copy:
    case CHAR_OPERATIONS.importShared:
      return reduceMade(slice, record);
    case CHAR_OPERATIONS.syncShared:
      return reduceSync(slice, record);
    case CHAR_OPERATIONS.update:
      return reduceUpdate(slice, record);
    case CHAR_OPERATIONS.delete:
      return reduceDelete(slice, record);
    case CHAR_OPERATIONS.addReferences:
      return reduceAddReferences(slice, record);
    case CHAR_OPERATIONS.removeReference:
      return reduceRemoveReference(slice, record);
    case CHAR_OPERATIONS.setReference:
      return reduceSetReference(slice, record);
    case CHAR_OPERATIONS.setRoles:
      return reduceSetRoles(slice, record);
    default:
      return slice;
  }
}

/**
 * @param a - a text.
 * @param b - a text.
 * @returns the order of the two by code units.
 */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * @param slice - the slice.
 * @returns the characters, the most recently updated first, then by ID.
 */
export function newestFirst(slice: CharSlice): CharacterItem[] {
  return Object.values(slice.items).toSorted(
    (a, b) => compareText(b.updated_at, a.updated_at) || compareText(a.id, b.id),
  );
}

/**
 * @param item - a character.
 * @param field - a field.
 * @returns the character's current value of the field.
 */
export function fieldValue(item: CharacterItem, field: CharField): CharFieldValue {
  return item[field];
}

/** The reference kind `character`, resolved against the `char` slice. */
export const characterReferenceKind: ReferenceKindSpec<"char"> = {
  kind: CHARACTER_REFERENCE_KIND,
  component: CHAR_COMPONENT,
  assetsOf(slice, id, version) {
    if (slice === undefined || !Number.isInteger(version) || version < 1) return null;
    if (!Object.hasOwn(slice.items, id)) return null;
    const rev =
      slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
        ? slice.revisions[id]?.[version - 1]
        : version === 1 && slice.items[id] !== undefined
          ? { assets: characterAssets(slice.items[id]) }
          : undefined;
    return rev === undefined ? null : [...rev.assets];
  },
  createdBy(slice, id, version) {
    if (slice === undefined || !Number.isInteger(version) || version < 1) return null;
    const revs =
      slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
        ? slice.revisions[id]
        : undefined;
    const rev = revs?.[version - 1];
    if (rev !== undefined) return rev.record;
    return version === 1 && Object.hasOwn(slice.items, id) ? brandString<RecordId>(id) : null;
  },
  latest(slice, id) {
    return slice === undefined ? null : latestCharacterVersion(slice, id);
  },
};

/** The reducer of the `char` slice. */
export const charReducer: Reducer<"char"> = {
  initial: initialSlice,
  reduce: (slice, record) => reduceRecord(slice ?? initialSlice(), record),
  agentSummary(slice) {
    const items = newestFirst(slice ?? initialSlice());
    if (items.length === 0) return {};
    const shown = items.slice(0, CHAR_LIMITS.summaryItems);
    const more = items.length - shown.length;
    return {
      characters: shown.map((item) => ({
        id: item.id,
        name: item.name,
        summary: ellipsize(item.summary, CHAR_LIMITS.summaryLineChars),
        ...(item.shared_id === undefined ? {} : { shared_id: item.shared_id }),
        ...(item.shared_rev === undefined ? {} : { shared_rev: item.shared_rev }),
      })),
      ...(more > 0 ? { characters_more: more } : {}),
      roles: (slice ?? initialSlice()).roles.map((role) => role.key),
    };
  },
  mentions(slice) {
    const assets = new Set<AssetId>();
    for (const item of Object.values(slice?.items ?? {})) {
      if (item.portrait !== null) assets.add(item.portrait);
      for (const reference of item.references) assets.add(reference.asset);
    }
    return [...assets];
  },
};
