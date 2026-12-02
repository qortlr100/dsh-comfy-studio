/**
 * The reducer of the location component: turns done `loc.*` records into the `loc` state slice (a project's
 * locations and framing reference roles). The project's history is the version store of a profile.
 *
 * @module @cs/location/reducer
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
  LOC_COMPONENT,
  LOC_LIMITS,
  LOC_OPERATIONS,
  LOCATION_REFERENCE_KIND,
  type LocField,
  type LocFieldValue,
  type LocRevision,
  type LocSlice,
  type LocationItem,
  type LocationReference,
  type LocationRole,
} from "./types.ts";

/** The report of `loc.delete`: the location that went. `name` is for the summary line. */
export interface LocDeleteReport {
  location: RecordId;
  name: string;
}

/** The report of `loc.remove_reference`: the images that stopped being references of the location. */
export interface LocRemoveReport {
  location: RecordId;
  name: string;
  removed: AssetId[];
}

/** The report of `loc.set_reference`: what to change about one reference; null means the call left it alone. */
export interface LocSetReferenceReport {
  location: RecordId;
  name: string;
  asset: AssetId;
  /** The role key the reference has afterwards. */
  role: string;
  note: string | null;
  /** The index among the references of the role, from 0; clamped to the end. */
  position: number | null;
}

/** The report of `loc.set_roles`: the whole new list. */
export interface LocSetRolesReport {
  roles: LocationRole[];
}

const roleSchema = zod.object({ key: zod.string(), label: zod.string() });
const referenceSchema = zod.object({ asset: zod.string(), role: zod.string(), note: zod.string() });
const itemSchema = zod.object({
  id: zod.string(),
  name: zod.string(),
  summary: zod.string(),
  space: zod.string(),
  era_time: zod.string(),
  lighting: zod.string(),
  props: zod.string(),
  atmosphere: zod.string(),
  restrictions: zod.string(),
  prompt_tags: zod.array(zod.string()),
  negative_tags: zod.array(zod.string()),
  notes: zod.string(),
  portrait: zod.string().nullable(),
  references: zod.array(referenceSchema),
  created_at: zod.string(),
  updated_at: zod.string(),
  copied_from: zod.object({ project: zod.string(), location: zod.string() }).optional(),
  shared_id: zod.string().min(1).optional(),
  shared_rev: zod.number().int().positive().optional(),
});
const madeSchema = zod.object({ location: itemSchema, new_roles: zod.array(roleSchema) });
const updateSchema = zod.object({
  location: zod.string(),
  changed: zod.object({
    name: zod.string().optional(),
    summary: zod.string().optional(),
    space: zod.string().optional(),
    era_time: zod.string().optional(),
    lighting: zod.string().optional(),
    props: zod.string().optional(),
    atmosphere: zod.string().optional(),
    restrictions: zod.string().optional(),
    notes: zod.string().optional(),
    prompt_tags: zod.array(zod.string()).optional(),
    negative_tags: zod.array(zod.string()).optional(),
    portrait: zod.string().nullable().optional(),
  }),
});
const referencesSchema = zod.object({
  location: zod.string(),
  role: zod.string(),
  note: zod.string(),
  added: zod.array(zod.string()),
  moved: zod.array(zod.string()),
  kept: zod.array(zod.string()),
  new_role: roleSchema.nullable(),
});
const removeSchema = zod.object({ location: zod.string(), removed: zod.array(zod.string()) });
const setReferenceSchema = zod.object({
  location: zod.string(),
  asset: zod.string(),
  role: zod.string(),
  note: zod.string().nullable(),
  position: zod.number().int().nonnegative().nullable(),
});
const setRolesSchema = zod.object({ roles: zod.array(roleSchema) });
const deleteSchema = zod.object({ location: zod.string() });

/** @returns the slice before any record: no locations and the default roles. */
export function initialSlice(): LocSlice {
  return { items: {}, roles: DEFAULT_ROLES.map((role) => ({ ...role })) };
}

/**
 * @param slice - the slice.
 * @param id - a location ID as text.
 * @returns the location, or undefined for none (an own key only).
 */
function find(slice: LocSlice, id: string): LocationItem | undefined {
  return Object.hasOwn(slice.items, id) ? slice.items[brandString<RecordId>(id)] : undefined;
}

/**
 * @param item - a location.
 * @returns distinct portrait and reference assets in order.
 */
function locationAssets(item: LocationItem): AssetId[] {
  const assets = new Set<AssetId>();
  if (item.portrait !== null) assets.add(item.portrait);
  for (const reference of item.references) assets.add(reference.asset);
  return [...assets];
}

/**
 * Existing revision list for `item`, seeded from its creation record if absent.
 * @param slice - the location slice.
 * @param item - the current location.
 * @returns revisions oldest first.
 */
function revisionsOf(slice: LocSlice, item: LocationItem): LocRevision[] {
  const stored =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, item.id)
      ? slice.revisions[item.id]
      : undefined;
  return stored !== undefined && stored.length > 0
    ? stored
    : [{ record: item.id, assets: locationAssets(item) }];
}

/**
 * @param slice - the location slice.
 * @param id - a location ID.
 * @returns the record that wrote the location's current state (or `id` when absent).
 */
export function latestLocationRecord(slice: LocSlice, id: RecordId): RecordId {
  const revs =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
      ? slice.revisions[id]
      : undefined;
  return revs?.at(-1)?.record ?? id;
}

/**
 * @param slice - the location slice.
 * @param id - a location ID.
 * @returns current 1-based version number, or null when no live location has that ID.
 */
export function latestLocationVersion(slice: LocSlice, id: string): number | null {
  if (!Object.hasOwn(slice.items, id)) return null;
  const revs =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
      ? slice.revisions[id]
      : undefined;
  return revs !== undefined && revs.length > 0 ? revs.length : 1;
}

/**
 * @param slice - the slice.
 * @param item - a location.
 * @param roles - the roles afterwards.
 * @param revisions - updated revision map.
 * @returns updated slice.
 */
function put(
  slice: LocSlice,
  item: LocationItem,
  roles: LocationRole[] = slice.roles,
  revisions: Record<string, LocRevision[]> | undefined = slice.revisions,
): LocSlice {
  return {
    items: { ...slice.items, [item.id]: item },
    roles,
    ...(revisions === undefined ? {} : { revisions }),
  };
}

/**
 * @param roles - current roles.
 * @param added - roles to add when their keys are new.
 * @returns merged roles list.
 */
function withRoles(roles: LocationRole[], added: readonly LocationRole[]): LocationRole[] {
  const next = [...roles];
  for (const role of added) {
    if (!next.some((have) => have.key === role.key)) {
      next.push({ key: role.key, label: role.label });
    }
  }
  return next;
}

/**
 * @param parsed - parsed report item.
 * @param record - creating record.
 * @returns normalized location item keyed and stamped from `record`.
 */
function itemOf(parsed: zod.infer<typeof itemSchema>, record: ProjectRecord): LocationItem {
  return {
    id: record.id,
    name: parsed.name,
    summary: parsed.summary,
    space: parsed.space,
    era_time: parsed.era_time,
    lighting: parsed.lighting,
    props: parsed.props,
    atmosphere: parsed.atmosphere,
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
            location: parsed.copied_from.location,
          },
        }),
    ...(parsed.shared_id === undefined ? {} : { shared_id: parsed.shared_id }),
    ...(parsed.shared_rev === undefined ? {} : { shared_rev: parsed.shared_rev }),
  };
}

/** @returns whether another location holds `name` (`nameKey`). */
function nameHeld(slice: LocSlice, name: string, except: string): boolean {
  const key = nameKey(name);
  return Object.values(slice.items).some(
    (other) => other.id !== except && nameKey(other.name) === key,
  );
}

/** Arbitrate duplicate names when concurrent calls finish. */
function freeName(slice: LocSlice, name: string, id: string): string {
  if (!nameHeld(slice, name, id)) return name;
  for (let n = 2; ; n++) {
    const suffix = ` (${String(n)})`;
    const room = Math.max(0, LOC_LIMITS.nameChars - suffix.length);
    const base = Array.from(name).slice(0, room).join("").trimEnd();
    const candidate = `${base}${suffix}`;
    if (!nameHeld(slice, candidate, id)) return candidate;
  }
}

function reduceMade(slice: LocSlice, record: ProjectRecord): LocSlice {
  const report = madeSchema.safeParse(record.report);
  if (!report.success) return slice;
  const made = itemOf(report.data.location, record);
  made.name = freeName(slice, made.name, made.id);
  const revisions: Record<string, LocRevision[]> = {
    ...slice.revisions,
    [made.id]: [{ record: record.id, assets: locationAssets(made) }],
  };
  return put(slice, made, withRoles(slice.roles, report.data.new_roles), revisions);
}

function reduceSync(slice: LocSlice, record: ProjectRecord): LocSlice {
  const report = madeSchema.safeParse(record.report);
  if (!report.success) return slice;
  const parsed = report.data.location;
  const prev = find(slice, parsed.id);
  if (prev === undefined) return slice;
  const candidate = itemOf(parsed, record);
  const synced: LocationItem = {
    ...candidate,
    id: prev.id,
    name: nameHeld(slice, candidate.name, prev.id) ? prev.name : candidate.name,
    created_at: prev.created_at,
    updated_at: record.created_at,
  };
  const revisions: Record<string, LocRevision[]> = {
    ...slice.revisions,
    [prev.id]: [...revisionsOf(slice, prev), { record: record.id, assets: locationAssets(synced) }],
  };
  return put(slice, synced, withRoles(slice.roles, report.data.new_roles), revisions);
}

function reduceUpdate(slice: LocSlice, record: ProjectRecord): LocSlice {
  const report = updateSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.location);
  if (item === undefined) return slice;
  const next: LocationItem = { ...item, updated_at: record.created_at };
  const { changed } = report.data;
  if (changed.name !== undefined && !nameHeld(slice, changed.name, item.id)) {
    next.name = changed.name;
  }
  if (changed.summary !== undefined) next.summary = changed.summary;
  if (changed.space !== undefined) next.space = changed.space;
  if (changed.era_time !== undefined) next.era_time = changed.era_time;
  if (changed.lighting !== undefined) next.lighting = changed.lighting;
  if (changed.props !== undefined) next.props = changed.props;
  if (changed.atmosphere !== undefined) next.atmosphere = changed.atmosphere;
  if (changed.restrictions !== undefined) next.restrictions = changed.restrictions;
  if (changed.notes !== undefined) next.notes = changed.notes;
  if (changed.prompt_tags !== undefined) next.prompt_tags = [...changed.prompt_tags];
  if (changed.negative_tags !== undefined) next.negative_tags = [...changed.negative_tags];
  if (changed.portrait !== undefined) {
    next.portrait = changed.portrait === null ? null : brandString<AssetId>(changed.portrait);
  }
  const revisions: Record<string, LocRevision[]> = {
    ...slice.revisions,
    [item.id]: [...revisionsOf(slice, item), { record: record.id, assets: locationAssets(next) }],
  };
  return put(slice, next, slice.roles, revisions);
}

function reduceDelete(slice: LocSlice, record: ProjectRecord): LocSlice {
  const report = deleteSchema.safeParse(record.report);
  if (!report.success) return slice;
  const gone = find(slice, report.data.location);
  if (gone === undefined) return slice;
  const items = { ...slice.items };
  Reflect.deleteProperty(items, gone.id);
  const revisions: Record<string, LocRevision[]> = {
    ...slice.revisions,
    [gone.id]: revisionsOf(slice, gone),
  };
  return { items, roles: slice.roles, revisions };
}

function reduceAddReferences(slice: LocSlice, record: ProjectRecord): LocSlice {
  const report = referencesSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.location);
  if (item === undefined) return slice;
  const { role, note, added, moved, kept } = report.data;
  const moving = new Set(moved);
  const keeping = new Set(kept);
  const oldNotes = new Map<string, string>();
  for (const reference of item.references) oldNotes.set(reference.asset, reference.note);
  const references: LocationReference[] = [];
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
    const own = moving.has(asset) && note === "" ? (oldNotes.get(asset) ?? "") : note;
    references.push({ asset: brandString<AssetId>(asset), role, note: own });
  }
  const roles =
    report.data.new_role === null ? slice.roles : withRoles(slice.roles, [report.data.new_role]);
  const next = { ...item, references, updated_at: record.created_at };
  const revisions: Record<string, LocRevision[]> = {
    ...slice.revisions,
    [item.id]: [...revisionsOf(slice, item), { record: record.id, assets: locationAssets(next) }],
  };
  return put(slice, next, roles, revisions);
}

function reduceRemoveReference(slice: LocSlice, record: ProjectRecord): LocSlice {
  const report = removeSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.location);
  if (item === undefined) return slice;
  const gone = new Set(report.data.removed);
  const references = item.references.filter((reference) => !gone.has(reference.asset));
  const next = { ...item, references, updated_at: record.created_at };
  const revisions: Record<string, LocRevision[]> = {
    ...slice.revisions,
    [item.id]: [...revisionsOf(slice, item), { record: record.id, assets: locationAssets(next) }],
  };
  return put(slice, next, slice.roles, revisions);
}

function reduceSetReference(slice: LocSlice, record: ProjectRecord): LocSlice {
  const report = setReferenceSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.location);
  if (item === undefined) return slice;
  const current = item.references.find((reference) => reference.asset === report.data.asset);
  if (current === undefined) return slice;
  const { role, note, position } = report.data;
  const changed: LocationReference = {
    asset: current.asset,
    role,
    note: note ?? current.note,
  };
  let references: LocationReference[];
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
  const revisions: Record<string, LocRevision[]> = {
    ...slice.revisions,
    [item.id]: [...revisionsOf(slice, item), { record: record.id, assets: locationAssets(next) }],
  };
  return put(slice, next, slice.roles, revisions);
}

function reduceSetRoles(slice: LocSlice, record: ProjectRecord): LocSlice {
  const report = setRolesSchema.safeParse(record.report);
  if (!report.success) return slice;
  return {
    items: slice.items,
    roles: report.data.roles.map((role) => ({ ...role })),
    ...(slice.revisions === undefined ? {} : { revisions: slice.revisions }),
  };
}

function reduceRecord(slice: LocSlice, record: ProjectRecord): LocSlice {
  if (record.status !== "done") return slice;
  switch (record.operation) {
    case LOC_OPERATIONS.create:
    case LOC_OPERATIONS.copy:
    case LOC_OPERATIONS.importShared:
      return reduceMade(slice, record);
    case LOC_OPERATIONS.syncShared:
      return reduceSync(slice, record);
    case LOC_OPERATIONS.update:
      return reduceUpdate(slice, record);
    case LOC_OPERATIONS.delete:
      return reduceDelete(slice, record);
    case LOC_OPERATIONS.addReferences:
      return reduceAddReferences(slice, record);
    case LOC_OPERATIONS.removeReference:
      return reduceRemoveReference(slice, record);
    case LOC_OPERATIONS.setReference:
      return reduceSetReference(slice, record);
    case LOC_OPERATIONS.setRoles:
      return reduceSetRoles(slice, record);
    default:
      return slice;
  }
}

/**
 * @param a - a text.
 * @param b - a text.
 * @returns code-unit order.
 */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * @param slice - the slice.
 * @returns the locations, newest updated first, then by ID.
 */
export function newestFirst(slice: LocSlice): LocationItem[] {
  return Object.values(slice.items).toSorted(
    (a, b) => compareText(b.updated_at, a.updated_at) || compareText(a.id, b.id),
  );
}

/**
 * @param item - a location.
 * @param field - a field.
 * @returns current value of the field.
 */
export function fieldValue(item: LocationItem, field: LocField): LocFieldValue {
  return item[field];
}

/** The reference kind `location`, resolved against the `loc` slice. */
export const locationReferenceKind: ReferenceKindSpec<"loc"> = {
  kind: LOCATION_REFERENCE_KIND,
  component: LOC_COMPONENT,
  assetsOf(slice, id, version) {
    if (slice === undefined || !Number.isInteger(version) || version < 1) return null;
    if (!Object.hasOwn(slice.items, id)) return null;
    const rev =
      slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
        ? slice.revisions[id]?.[version - 1]
        : version === 1 && slice.items[id] !== undefined
          ? { assets: locationAssets(slice.items[id]) }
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
    return slice === undefined ? null : latestLocationVersion(slice, id);
  },
};

/** The reducer of the `loc` slice. */
export const locReducer: Reducer<"loc"> = {
  initial: initialSlice,
  reduce: (slice, record) => reduceRecord(slice ?? initialSlice(), record),
  agentSummary(slice) {
    const items = newestFirst(slice ?? initialSlice());
    if (items.length === 0) return {};
    const shown = items.slice(0, LOC_LIMITS.summaryItems);
    const more = items.length - shown.length;
    return {
      locations: shown.map((item) => ({
        id: item.id,
        name: item.name,
        summary: ellipsize(item.summary, LOC_LIMITS.summaryLineChars),
        ...(item.shared_id === undefined ? {} : { shared_id: item.shared_id }),
        ...(item.shared_rev === undefined ? {} : { shared_rev: item.shared_rev }),
      })),
      ...(more > 0 ? { locations_more: more } : {}),
      location_roles: (slice ?? initialSlice()).roles.map((role) => role.key),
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
