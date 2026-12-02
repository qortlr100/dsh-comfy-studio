/**
 * The reducer of the style component: turns done `style.*` records into the `style` state slice (a project's visual
 * styles and visual reference roles). The project's history is the version store of a profile.
 *
 * @module @cs/style/reducer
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
  STYLE_COMPONENT,
  STYLE_LIMITS,
  STYLE_OPERATIONS,
  STYLE_REFERENCE_KIND,
  type StyleField,
  type StyleFieldValue,
  type StyleItem,
  type StyleReference,
  type StyleRevision,
  type StyleRole,
  type StyleSlice,
} from "./types.ts";

/** The report of `style.delete`: the style that went. `name` is for the summary line. */
export interface StyleDeleteReport {
  style: RecordId;
  name: string;
}

/** The report of `style.remove_reference`: the images that stopped being references of the style. */
export interface StyleRemoveReport {
  style: RecordId;
  name: string;
  removed: AssetId[];
}

/** The report of `style.set_reference`: what to change about one reference; null means the call left it alone. */
export interface StyleSetReferenceReport {
  style: RecordId;
  name: string;
  asset: AssetId;
  /** The role key the reference has afterwards. */
  role: string;
  note: string | null;
  /** The index among the references of the role, from 0; clamped to the end. */
  position: number | null;
}

/** The report of `style.set_roles`: the whole new list. */
export interface StyleSetRolesReport {
  roles: StyleRole[];
}

const roleSchema = zod.object({ key: zod.string(), label: zod.string() });
const referenceSchema = zod.object({ asset: zod.string(), role: zod.string(), note: zod.string() });
const itemSchema = zod.object({
  id: zod.string(),
  name: zod.string(),
  summary: zod.string(),
  visual_style: zod.string(),
  color_palette: zod.string(),
  camera_lens: zod.string(),
  texture_grain: zod.string(),
  lighting_mood: zod.string(),
  restrictions: zod.string(),
  prompt_tags: zod.array(zod.string()),
  negative_tags: zod.array(zod.string()),
  notes: zod.string(),
  portrait: zod.string().nullable(),
  references: zod.array(referenceSchema),
  created_at: zod.string(),
  updated_at: zod.string(),
  copied_from: zod.object({ project: zod.string(), style: zod.string() }).optional(),
  shared_id: zod.string().min(1).optional(),
  shared_rev: zod.number().int().positive().optional(),
});
const madeSchema = zod.object({ style: itemSchema, new_roles: zod.array(roleSchema) });
const updateSchema = zod.object({
  style: zod.string(),
  changed: zod.object({
    name: zod.string().optional(),
    summary: zod.string().optional(),
    visual_style: zod.string().optional(),
    color_palette: zod.string().optional(),
    camera_lens: zod.string().optional(),
    texture_grain: zod.string().optional(),
    lighting_mood: zod.string().optional(),
    restrictions: zod.string().optional(),
    notes: zod.string().optional(),
    prompt_tags: zod.array(zod.string()).optional(),
    negative_tags: zod.array(zod.string()).optional(),
    portrait: zod.string().nullable().optional(),
  }),
});
const referencesSchema = zod.object({
  style: zod.string(),
  role: zod.string(),
  note: zod.string(),
  added: zod.array(zod.string()),
  moved: zod.array(zod.string()),
  kept: zod.array(zod.string()),
  new_role: roleSchema.nullable(),
});
const removeSchema = zod.object({ style: zod.string(), removed: zod.array(zod.string()) });
const setReferenceSchema = zod.object({
  style: zod.string(),
  asset: zod.string(),
  role: zod.string(),
  note: zod.string().nullable(),
  position: zod.number().int().nonnegative().nullable(),
});
const setRolesSchema = zod.object({ roles: zod.array(roleSchema) });
const deleteSchema = zod.object({ style: zod.string() });

/** @returns the slice before any record: no styles and the default roles. */
export function initialSlice(): StyleSlice {
  return { items: {}, roles: DEFAULT_ROLES.map((role) => ({ ...role })) };
}

function find(slice: StyleSlice, id: string): StyleItem | undefined {
  return Object.hasOwn(slice.items, id) ? slice.items[brandString<RecordId>(id)] : undefined;
}

function styleAssets(item: StyleItem): AssetId[] {
  const assets = new Set<AssetId>();
  if (item.portrait !== null) assets.add(item.portrait);
  for (const reference of item.references) assets.add(reference.asset);
  return [...assets];
}

function revisionsOf(slice: StyleSlice, item: StyleItem): StyleRevision[] {
  const stored =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, item.id)
      ? slice.revisions[item.id]
      : undefined;
  return stored !== undefined && stored.length > 0
    ? stored
    : [{ record: item.id, assets: styleAssets(item) }];
}

/**
 * @param slice - the style slice.
 * @param id - a style ID.
 * @returns the record that wrote the style's current state (or `id` when absent).
 */
export function latestStyleRecord(slice: StyleSlice, id: RecordId): RecordId {
  const revs =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
      ? slice.revisions[id]
      : undefined;
  return revs?.at(-1)?.record ?? id;
}

/**
 * @param slice - the style slice.
 * @param id - a style ID.
 * @returns current 1-based version number, or null when no live style has that ID.
 */
export function latestStyleVersion(slice: StyleSlice, id: string): number | null {
  if (!Object.hasOwn(slice.items, id)) return null;
  const revs =
    slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
      ? slice.revisions[id]
      : undefined;
  return revs !== undefined && revs.length > 0 ? revs.length : 1;
}

function put(
  slice: StyleSlice,
  item: StyleItem,
  roles: StyleRole[] = slice.roles,
  revisions: Record<string, StyleRevision[]> | undefined = slice.revisions,
): StyleSlice {
  return {
    items: { ...slice.items, [item.id]: item },
    roles,
    ...(revisions === undefined ? {} : { revisions }),
  };
}

function withRoles(roles: StyleRole[], added: readonly StyleRole[]): StyleRole[] {
  const next = [...roles];
  for (const role of added) {
    if (!next.some((have) => have.key === role.key)) {
      next.push({ key: role.key, label: role.label });
    }
  }
  return next;
}

function itemOf(parsed: zod.infer<typeof itemSchema>, record: ProjectRecord): StyleItem {
  return {
    id: record.id,
    name: parsed.name,
    summary: parsed.summary,
    visual_style: parsed.visual_style,
    color_palette: parsed.color_palette,
    camera_lens: parsed.camera_lens,
    texture_grain: parsed.texture_grain,
    lighting_mood: parsed.lighting_mood,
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
            style: parsed.copied_from.style,
          },
        }),
    ...(parsed.shared_id === undefined ? {} : { shared_id: parsed.shared_id }),
    ...(parsed.shared_rev === undefined ? {} : { shared_rev: parsed.shared_rev }),
  };
}

function nameHeld(slice: StyleSlice, name: string, except: string): boolean {
  const key = nameKey(name);
  return Object.values(slice.items).some(
    (other) => other.id !== except && nameKey(other.name) === key,
  );
}

function freeName(slice: StyleSlice, name: string, id: string): string {
  if (!nameHeld(slice, name, id)) return name;
  for (let n = 2; ; n++) {
    const suffix = ` (${String(n)})`;
    const room = Math.max(0, STYLE_LIMITS.nameChars - suffix.length);
    const base = Array.from(name).slice(0, room).join("").trimEnd();
    const candidate = `${base}${suffix}`;
    if (!nameHeld(slice, candidate, id)) return candidate;
  }
}

function reduceMade(slice: StyleSlice, record: ProjectRecord): StyleSlice {
  const report = madeSchema.safeParse(record.report);
  if (!report.success) return slice;
  const made = itemOf(report.data.style, record);
  made.name = freeName(slice, made.name, made.id);
  const revisions: Record<string, StyleRevision[]> = {
    ...slice.revisions,
    [made.id]: [{ record: record.id, assets: styleAssets(made) }],
  };
  return put(slice, made, withRoles(slice.roles, report.data.new_roles), revisions);
}

function reduceSync(slice: StyleSlice, record: ProjectRecord): StyleSlice {
  const report = madeSchema.safeParse(record.report);
  if (!report.success) return slice;
  const parsed = report.data.style;
  const prev = find(slice, parsed.id);
  if (prev === undefined) return slice;
  const candidate = itemOf(parsed, record);
  const synced: StyleItem = {
    ...candidate,
    id: prev.id,
    name: nameHeld(slice, candidate.name, prev.id) ? prev.name : candidate.name,
    created_at: prev.created_at,
    updated_at: record.created_at,
  };
  const revisions: Record<string, StyleRevision[]> = {
    ...slice.revisions,
    [prev.id]: [...revisionsOf(slice, prev), { record: record.id, assets: styleAssets(synced) }],
  };
  return put(slice, synced, withRoles(slice.roles, report.data.new_roles), revisions);
}

function reduceUpdate(slice: StyleSlice, record: ProjectRecord): StyleSlice {
  const report = updateSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.style);
  if (item === undefined) return slice;
  const next: StyleItem = { ...item, updated_at: record.created_at };
  const { changed } = report.data;
  if (changed.name !== undefined && !nameHeld(slice, changed.name, item.id)) {
    next.name = changed.name;
  }
  if (changed.summary !== undefined) next.summary = changed.summary;
  if (changed.visual_style !== undefined) next.visual_style = changed.visual_style;
  if (changed.color_palette !== undefined) next.color_palette = changed.color_palette;
  if (changed.camera_lens !== undefined) next.camera_lens = changed.camera_lens;
  if (changed.texture_grain !== undefined) next.texture_grain = changed.texture_grain;
  if (changed.lighting_mood !== undefined) next.lighting_mood = changed.lighting_mood;
  if (changed.restrictions !== undefined) next.restrictions = changed.restrictions;
  if (changed.notes !== undefined) next.notes = changed.notes;
  if (changed.prompt_tags !== undefined) next.prompt_tags = [...changed.prompt_tags];
  if (changed.negative_tags !== undefined) next.negative_tags = [...changed.negative_tags];
  if (changed.portrait !== undefined) {
    next.portrait = changed.portrait === null ? null : brandString<AssetId>(changed.portrait);
  }
  const revisions: Record<string, StyleRevision[]> = {
    ...slice.revisions,
    [item.id]: [...revisionsOf(slice, item), { record: record.id, assets: styleAssets(next) }],
  };
  return put(slice, next, slice.roles, revisions);
}

function reduceDelete(slice: StyleSlice, record: ProjectRecord): StyleSlice {
  const report = deleteSchema.safeParse(record.report);
  if (!report.success) return slice;
  const gone = find(slice, report.data.style);
  if (gone === undefined) return slice;
  const items = { ...slice.items };
  Reflect.deleteProperty(items, gone.id);
  const revisions: Record<string, StyleRevision[]> = {
    ...slice.revisions,
    [gone.id]: revisionsOf(slice, gone),
  };
  return { items, roles: slice.roles, revisions };
}

function reduceAddReferences(slice: StyleSlice, record: ProjectRecord): StyleSlice {
  const report = referencesSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.style);
  if (item === undefined) return slice;
  const { role, note, added, moved, kept } = report.data;
  const moving = new Set(moved);
  const keeping = new Set(kept);
  const oldNotes = new Map<string, string>();
  for (const reference of item.references) oldNotes.set(reference.asset, reference.note);
  const references: StyleReference[] = [];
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
  const revisions: Record<string, StyleRevision[]> = {
    ...slice.revisions,
    [item.id]: [...revisionsOf(slice, item), { record: record.id, assets: styleAssets(next) }],
  };
  return put(slice, next, roles, revisions);
}

function reduceRemoveReference(slice: StyleSlice, record: ProjectRecord): StyleSlice {
  const report = removeSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.style);
  if (item === undefined) return slice;
  const gone = new Set(report.data.removed);
  const references = item.references.filter((reference) => !gone.has(reference.asset));
  const next = { ...item, references, updated_at: record.created_at };
  const revisions: Record<string, StyleRevision[]> = {
    ...slice.revisions,
    [item.id]: [...revisionsOf(slice, item), { record: record.id, assets: styleAssets(next) }],
  };
  return put(slice, next, slice.roles, revisions);
}

function reduceSetReference(slice: StyleSlice, record: ProjectRecord): StyleSlice {
  const report = setReferenceSchema.safeParse(record.report);
  if (!report.success) return slice;
  const item = find(slice, report.data.style);
  if (item === undefined) return slice;
  const current = item.references.find((reference) => reference.asset === report.data.asset);
  if (current === undefined) return slice;
  const { role, note, position } = report.data;
  const changed: StyleReference = {
    asset: current.asset,
    role,
    note: note ?? current.note,
  };
  let references: StyleReference[];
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
  const revisions: Record<string, StyleRevision[]> = {
    ...slice.revisions,
    [item.id]: [...revisionsOf(slice, item), { record: record.id, assets: styleAssets(next) }],
  };
  return put(slice, next, slice.roles, revisions);
}

function reduceSetRoles(slice: StyleSlice, record: ProjectRecord): StyleSlice {
  const report = setRolesSchema.safeParse(record.report);
  if (!report.success) return slice;
  return {
    items: slice.items,
    roles: report.data.roles.map((role) => ({ ...role })),
    ...(slice.revisions === undefined ? {} : { revisions: slice.revisions }),
  };
}

function reduceRecord(slice: StyleSlice, record: ProjectRecord): StyleSlice {
  if (record.status !== "done") return slice;
  switch (record.operation) {
    case STYLE_OPERATIONS.create:
    case STYLE_OPERATIONS.copy:
    case STYLE_OPERATIONS.importShared:
      return reduceMade(slice, record);
    case STYLE_OPERATIONS.syncShared:
      return reduceSync(slice, record);
    case STYLE_OPERATIONS.update:
      return reduceUpdate(slice, record);
    case STYLE_OPERATIONS.delete:
      return reduceDelete(slice, record);
    case STYLE_OPERATIONS.addReferences:
      return reduceAddReferences(slice, record);
    case STYLE_OPERATIONS.removeReference:
      return reduceRemoveReference(slice, record);
    case STYLE_OPERATIONS.setReference:
      return reduceSetReference(slice, record);
    case STYLE_OPERATIONS.setRoles:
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
 * @returns the styles, newest updated first, then by ID.
 */
export function newestFirst(slice: StyleSlice): StyleItem[] {
  return Object.values(slice.items).toSorted(
    (a, b) => compareText(b.updated_at, a.updated_at) || compareText(a.id, b.id),
  );
}

/**
 * @param item - a style.
 * @param field - a field.
 * @returns current value of the field.
 */
export function fieldValue(item: StyleItem, field: StyleField): StyleFieldValue {
  return item[field];
}

/** The reference kind `style`, resolved against the `style` slice. */
export const styleReferenceKind: ReferenceKindSpec<"style"> = {
  kind: STYLE_REFERENCE_KIND,
  component: STYLE_COMPONENT,
  assetsOf(slice, id, version) {
    if (slice === undefined || !Number.isInteger(version) || version < 1) return null;
    if (!Object.hasOwn(slice.items, id)) return null;
    const rev =
      slice.revisions !== undefined && Object.hasOwn(slice.revisions, id)
        ? slice.revisions[id]?.[version - 1]
        : version === 1 && slice.items[id] !== undefined
          ? { assets: styleAssets(slice.items[id]) }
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
    return slice === undefined ? null : latestStyleVersion(slice, id);
  },
};

/** The reducer of the `style` slice. */
export const styleReducer: Reducer<"style"> = {
  initial: initialSlice,
  reduce: (slice, record) => reduceRecord(slice ?? initialSlice(), record),
  agentSummary(slice) {
    const items = newestFirst(slice ?? initialSlice());
    if (items.length === 0) return {};
    const shown = items.slice(0, STYLE_LIMITS.summaryItems);
    const more = items.length - shown.length;
    return {
      styles: shown.map((item) => ({
        id: item.id,
        name: item.name,
        summary: ellipsize(item.summary, STYLE_LIMITS.summaryLineChars),
        ...(item.shared_id === undefined ? {} : { shared_id: item.shared_id }),
        ...(item.shared_rev === undefined ? {} : { shared_rev: item.shared_rev }),
      })),
      ...(more > 0 ? { styles_more: more } : {}),
      style_roles: (slice ?? initialSlice()).roles.map((role) => role.key),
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
