/**
 * The ten operations of the style component over the host's asset store and project states (`OperationDeps`). Creation,
 * profile updates, reference removals, and deletions are proposed by agents; adding adopted references runs directly.
 * Updates check `base` snapshots (`proposed`) so user edits on other fields survive.
 *
 * @module @cs/style/operations
 */
import { ProjectError } from "@cs/project";
import type { OperationSpec } from "@cs/project";
import type {
  AssetId,
  AssetStore,
  OperationContext,
  ProjectId,
  ProjectRecord,
  ProjectState,
  RecordId,
  RunRequest,
} from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { z as zod } from "zod";
import {
  cleanFieldValue,
  cleanName,
  cleanNote,
  cleanRoleKey,
  cleanRoleLabel,
  nameKey,
  nfc,
  requireRoleKey,
  sameValue,
} from "./fields.ts";
import { findStyle, getReport, listReport, requireStyle, reviewOf, sliceOf } from "./read.ts";
import {
  fieldValue,
  latestStyleRecord,
  type StyleDeleteReport,
  type StyleRemoveReport,
  type StyleSetReferenceReport,
  type StyleSetRolesReport,
} from "./reducer.ts";
import { OPERATION_LABELS } from "./strings.ts";
import {
  STYLE_COMPONENT,
  STYLE_LIMITS,
  STYLE_OPERATIONS,
  STYLE_TAG_FIELDS,
  STYLE_TEXT_FIELDS,
  type StyleField,
  type StyleFieldValue,
  type StyleItem,
  type StyleMadeReport,
  type StyleReference,
  type StyleReferencesReport,
  type StyleRole,
  type StyleSlice,
  type StyleUpdateReport,
} from "./types.ts";

/** What the operations need from the host. */
export interface OperationDeps {
  /** The asset store: whether it holds an asset, the media type and name of one, and its bytes. */
  assets(): Pick<AssetStore, "has" | "get" | "read">;
  /** The current state of another project; throws ProjectError `unknown_project`. */
  stateOf(project: ProjectId): ProjectState;
}

const PROFILE_FIELDS = ["name", ...STYLE_TEXT_FIELDS, ...STYLE_TAG_FIELDS] as const;
type ProfileField = (typeof PROFILE_FIELDS)[number];
type Changes = Partial<Record<ProfileField, string | string[]>>;
const ALL_FIELDS: readonly StyleField[] = [...PROFILE_FIELDS, "portrait"];

const text = zod.string();
const tags = zod.array(zod.string());
const profileShape = {
  summary: text.optional(),
  visual_style: text.optional(),
  color_palette: text.optional(),
  camera_lens: text.optional(),
  texture_grain: text.optional(),
  lighting_mood: text.optional(),
  restrictions: text.optional(),
  notes: text.optional(),
  prompt_tags: tags.optional(),
  negative_tags: tags.optional(),
};
const createParams = zod.object({ name: text, ...profileShape });
const changesSchema = zod.strictObject({ name: text.optional(), ...profileShape });
const baseSchema = zod.object({
  name: text.optional(),
  ...profileShape,
  portrait: text.nullable().optional(),
});
const updateParams = zod.object({
  style: text.optional(),
  changes: changesSchema.optional(),
  clear_portrait: zod.boolean().optional(),
  base: baseSchema.optional(),
});
type UpdateParams = zod.infer<typeof updateParams>;
const deleteParams = zod.object({ style: text });
const addParams = zod.object({ style: text.optional(), role: text, note: text.optional() });
const styleParams = zod.object({ style: text.optional() });
const setReferenceParams = zod.object({
  style: text,
  role: text.optional(),
  note: text.optional(),
  position: zod.number().int().nonnegative().optional(),
});
const setRolesParams = zod.object({
  roles: zod
    .array(zod.strictObject({ key: text.optional(), label: text }))
    .min(1)
    .max(STYLE_LIMITS.roles),
});
const copyParams = zod.object({ from_project: text, style: text, name: text.optional() });
const listParams = zod.object({ query: text.max(100).optional() });

export function parseParams<T>(schema: zod.ZodType<T>, params: Record<string, unknown>): T {
  const parsed = schema.safeParse(params);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : ` (${issue.path.join(".")})`;
  throw new ProjectError(
    "invalid_params",
    `The parameters are not valid${where}${issue === undefined ? "" : `: ${issue.message}`}.`,
  );
}

function requestAssets(request: RunRequest, state: ProjectState, role: string): AssetId[] {
  const assets: AssetId[] = [];
  for (const input of request.inputs) {
    if (input.role !== role) continue;
    const ref = input.ref;
    if ("asset" in ref) {
      assets.push(ref.asset);
      continue;
    }
    if ("record" in ref) {
      const producer = state.components.proj.records.find((record) => record.id === ref.record);
      const output = producer?.outputs[ref.output];
      if (output !== undefined) {
        assets.push(output);
        continue;
      }
    }
    throw new ProjectError(
      "invalid_inputs",
      `The \`${role}\` input could not be resolved to an image; give the asset ID.`,
    );
  }
  return assets;
}

function contextAssets(context: OperationContext, role: string): AssetId[] {
  const assets: AssetId[] = [];
  for (const input of context.inputs) {
    if (input.role === role && input.resolved_asset !== null) assets.push(input.resolved_asset);
  }
  return assets;
}

function requireImages(assets: readonly AssetId[], deps: OperationDeps): void {
  const store = deps.assets();
  for (const asset of assets) {
    if (!store.has(asset)) {
      throw new ProjectError("invalid_inputs", `Unknown asset ${String(asset)}.`);
    }
    if (!store.get(asset).mime.startsWith("image/")) {
      throw new ProjectError(
        "invalid_inputs",
        `Asset ${String(asset)} is not an image; portraits and references are images.`,
      );
    }
  }
}

function requireAgentAdopted(
  assets: readonly AssetId[],
  request: RunRequest,
  state: ProjectState,
): void {
  if (request.actor !== "agent") return;
  for (const asset of assets) {
    const review = reviewOf(state, asset);
    if (review !== undefined && review !== "adopted") {
      throw new ProjectError(
        "invalid_inputs",
        "Only adopted assets may be added as references by an agent; ask the user to adopt the asset first.",
      );
    }
  }
}

function portraitOf(assets: readonly AssetId[], deps: OperationDeps): AssetId | null {
  if (assets.length > 1) {
    throw new ProjectError("invalid_inputs", "A style has one portrait; give one image.");
  }
  requireImages(assets, deps);
  return assets[0] ?? null;
}

function cleanChanges(changes: zod.infer<typeof changesSchema> | undefined): Changes {
  const cleaned: Changes = {};
  if (changes === undefined) return cleaned;
  for (const field of PROFILE_FIELDS) {
    const value = changes[field];
    if (value !== undefined) cleaned[field] = cleanFieldValue(field, value);
  }
  return cleaned;
}

export function nameTaken(slice: StyleSlice, name: string, except?: RecordId): boolean {
  const key = nameKey(name);
  return Object.values(slice.items).some(
    (item) => item.id !== except && nameKey(item.name) === key,
  );
}

export function takenError(name: string, given: boolean): ProjectError {
  return new ProjectError(
    "invalid_params",
    `This project already has a style named ${JSON.stringify(name)}; names are unique, whatever the case.${given ? "" : " Pass `name` to copy it under another name."}`,
  );
}

interface UpdatePlan {
  item: StyleItem;
  changed: Partial<Record<StyleField, StyleFieldValue>>;
  skipped: StyleField[];
}

function planUpdate(
  params: UpdateParams,
  portrait: AssetId | null,
  state: ProjectState,
): UpdatePlan {
  const slice = sliceOf(state);
  const item = requireStyle(slice, params.style);
  if (portrait !== null && params.clear_portrait === true) {
    throw new ProjectError(
      "invalid_params",
      "Give a `portrait` image or `clear_portrait`, not both.",
    );
  }
  const cleaned = cleanChanges(params.changes);
  const wanted: Partial<Record<StyleField, StyleFieldValue>> = {};
  for (const field of PROFILE_FIELDS) {
    const value = cleaned[field];
    if (value !== undefined && !sameValue(value, fieldValue(item, field))) wanted[field] = value;
  }
  if (portrait !== null) {
    if (portrait !== item.portrait) wanted.portrait = portrait;
  } else if (params.clear_portrait === true && item.portrait !== null) {
    wanted.portrait = null;
  }
  const fields = ALL_FIELDS.filter((field) => Object.hasOwn(wanted, field));
  if (fields.length === 0) {
    throw new ProjectError(
      "invalid_params",
      `Nothing would change: ${JSON.stringify(item.name)} already has these values.`,
    );
  }
  const changed: Partial<Record<StyleField, StyleFieldValue>> = {};
  const skipped: StyleField[] = [];
  const base = params.base;
  for (const field of fields) {
    const proposedAgainst = base === undefined ? undefined : base[field];
    const stale =
      proposedAgainst !== undefined && !sameValue(proposedAgainst, fieldValue(item, field));
    if (stale) skipped.push(field);
    else changed[field] = wanted[field] ?? null;
  }
  if (skipped.length === fields.length) {
    throw new ProjectError(
      "invalid_params",
      "Every field of this proposal has changed since it was made, so accepting it would change nothing. Reject it; the agent can read the style again and propose again.",
    );
  }
  if (typeof changed.name === "string" && nameTaken(slice, changed.name, item.id)) {
    throw takenError(changed.name, true);
  }
  return { item, changed, skipped };
}

function findRole(slice: StyleSlice, ref: string): StyleRole | undefined {
  const key = cleanRoleKey(ref);
  const byKey = key === "" ? undefined : slice.roles.find((role) => role.key === key);
  if (byKey !== undefined) return byKey;
  const label = nfc(ref).trim().toLowerCase();
  return slice.roles.find((role) => nfc(role.label).trim().toLowerCase() === label);
}

interface AddPlan {
  item: StyleItem;
  report: StyleReferencesReport;
}

function planAddReferences(
  params: zod.infer<typeof addParams>,
  assets: readonly AssetId[],
  state: ProjectState,
  deps: OperationDeps,
): AddPlan {
  const slice = sliceOf(state);
  const item = requireStyle(slice, params.style);
  if (assets.length < 1 || assets.length > STYLE_LIMITS.referencesPerCall) {
    throw new ProjectError(
      "invalid_inputs",
      `Give 1 to ${String(STYLE_LIMITS.referencesPerCall)} images as the \`image\` input.`,
    );
  }
  if (new Set(assets).size !== assets.length) {
    throw new ProjectError("invalid_inputs", "An image is named twice in this call.");
  }
  requireImages(assets, deps);
  const note = cleanNote(params.note ?? "");
  const found = findRole(slice, params.role);
  let newRole: StyleRole | null = null;
  if (found === undefined) {
    newRole = { key: requireRoleKey(params.role), label: cleanRoleLabel(params.role) };
    if (slice.roles.length >= STYLE_LIMITS.roles) {
      throw new ProjectError(
        "invalid_params",
        `The project already has ${String(STYLE_LIMITS.roles)} reference roles; use an existing one.`,
      );
    }
  }
  const role = (found ?? newRole)?.key ?? "";
  const added: AssetId[] = [];
  const moved: AssetId[] = [];
  const kept: AssetId[] = [];
  for (const asset of assets) {
    const have = item.references.find((reference) => reference.asset === asset);
    if (have === undefined) added.push(asset);
    else if (have.role === role) kept.push(asset);
    else moved.push(asset);
  }
  if (item.references.length + added.length > STYLE_LIMITS.references) {
    throw new ProjectError(
      "invalid_inputs",
      `A style has at most ${String(STYLE_LIMITS.references)} reference images.`,
    );
  }
  return {
    item,
    report: { style: item.id, role, note, added, moved, kept, new_role: newRole },
  };
}

function reportText(record: ProjectRecord, key: string): string | null {
  const value = record.report?.[key];
  return typeof value === "string" ? value : null;
}

function reportCount(record: ProjectRecord, key: string): number {
  const value = record.report?.[key];
  return Array.isArray(value) ? value.length : 0;
}

function quotedName(record: ProjectRecord): string {
  const name = reportText(record, "name");
  return name === null ? "a style" : JSON.stringify(name);
}

export function madeName(record: ProjectRecord): string {
  const style: unknown = record.report?.["style"];
  const name: unknown =
    typeof style === "object" && style !== null ? Reflect.get(style, "name") : null;
  return typeof name === "string" ? JSON.stringify(name) : "a style";
}

export function recordOf(context: OperationContext): ProjectRecord {
  if (context.record === null) throw new Error("A write operation runs with a record.");
  return context.record;
}

export const BASE = {
  component: STYLE_COMPONENT,
  version: "1",
  resource: "none",
  deterministic: false,
} as const;

export const STYLE_PARAM = {
  type: "string",
  description:
    "The style's ID or name (the whole name, any case), from the project summary or cs_style_list. May be left out when the project has one style.",
} as const;

const STYLE_REQUIRED = {
  type: "string",
  required: true,
  description: "The style's ID or name (the whole name, any case).",
} as const;

const PROFILE_PARAMS = {
  summary: {
    type: "string",
    description: "One line on this visual style (at most 200 characters).",
  },
  visual_style: {
    type: "string",
    description: "Medium, aesthetic grammar, cinematography lineage.",
  },
  color_palette: {
    type: "string",
    description: "Dominant hues, contrast, temperature, saturation rules.",
  },
  camera_lens: {
    type: "string",
    description: "Focal length conventions, depth of field, framing geometry.",
  },
  texture_grain: {
    type: "string",
    description: "Film grain, halation, brushwork, surface finish.",
  },
  lighting_mood: {
    type: "string",
    description: "Key/fill balance, shadow hardness, light mood.",
  },
  restrictions: {
    type: "string",
    description: "What must never be violated when applying this visual style.",
  },
  prompt_tags: {
    type: "array",
    items: { type: "string" },
    description: "Positive generation tags, one per item (no commas); used in prompts as they are.",
  },
  negative_tags: {
    type: "array",
    items: { type: "string" },
    description: "Negative generation tags, one per item (no commas).",
  },
  notes: { type: "string", description: "Free Markdown: lookbook notes, model pairings." },
} as const;

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}

function requireReferences(assets: readonly AssetId[], item: StyleItem, most: number): AssetId[] {
  const distinct = [...new Set(assets)];
  if (distinct.length < 1 || distinct.length > most) {
    throw new ProjectError(
      "invalid_inputs",
      `Give ${most === 1 ? "one image" : `1 to ${String(most)} images`} as the \`image\` input.`,
    );
  }
  for (const asset of distinct) {
    if (!item.references.some((reference) => reference.asset === asset)) {
      throw new ProjectError(
        "invalid_inputs",
        `Image ${String(asset)} is not a reference of ${JSON.stringify(item.name)}.`,
      );
    }
  }
  return distinct;
}

function planSetReference(
  params: zod.infer<typeof setReferenceParams>,
  assets: readonly AssetId[],
  state: ProjectState,
): StyleSetReferenceReport {
  const slice = sliceOf(state);
  const item = requireStyle(slice, params.style);
  const [asset] = requireReferences(assets, item, 1);
  if (asset === undefined) throw new Error("One image is required.");
  const current = item.references.find((reference) => reference.asset === asset);
  if (current === undefined) throw new Error("The reference was just checked.");
  if (params.role === undefined && params.note === undefined && params.position === undefined) {
    throw new ProjectError("invalid_params", "Give `role`, `note`, or `position` to change.");
  }
  let role = current.role;
  if (params.role !== undefined) {
    const found = findRole(slice, params.role);
    if (found === undefined) {
      throw new ProjectError(
        "invalid_params",
        `Unknown reference role ${JSON.stringify(params.role)}.`,
      );
    }
    role = found.key;
  }
  return {
    style: item.id,
    name: item.name,
    asset,
    role,
    note: params.note === undefined ? null : cleanNote(params.note),
    position: params.position ?? null,
  };
}

function planRoles(params: zod.infer<typeof setRolesParams>): StyleRole[] {
  const roles: StyleRole[] = [];
  const seen = new Set<string>();
  for (const given of params.roles) {
    const label = cleanRoleLabel(given.label);
    const key = requireRoleKey(given.key ?? label);
    if (seen.has(key)) {
      throw new ProjectError("invalid_params", `Two roles have the key "${key}".`);
    }
    seen.add(key);
    roles.push({ key, label });
  }
  return roles;
}

export function supersedeStyle(state: ProjectState, ref: string | undefined): RecordId[] {
  const slice = sliceOf(state);
  const item =
    ref === undefined || ref.trim() === ""
      ? Object.values(slice.items).length === 1
        ? Object.values(slice.items)[0]
        : undefined
      : findStyle(slice, ref);
  return item === undefined ? [] : [latestStyleRecord(slice, item.id)];
}

/**
 * @param deps - what the host provides.
 * @returns the ten operations of the style component.
 */
export function styleOperations(deps: OperationDeps): OperationSpec[] {
  const create: OperationSpec = {
    ...BASE,
    name: STYLE_OPERATIONS.create,
    label: OPERATION_LABELS.create,
    description:
      "Make a visual style profile with a unique `name`, optional `summary`, look/color/lens/lighting prose, " +
      "`prompt_tags`, `negative_tags`, `notes`, and optional `portrait` image. Call proposes; user accepts or rejects.",
    params: {
      name: {
        type: "string",
        required: true,
        description: "The style's name (at most 60 characters; unique, any case).",
      },
      ...PROFILE_PARAMS,
    },
    inputs: { portrait: { type: "image", description: "The portrait image, an image asset." } },
    outputs: [],
    agent: "propose",
    summarize: (record) => `created style ${madeName(record)}`,
    precondition(request, state) {
      const params = parseParams(createParams, request.params);
      const name = cleanName(params.name);
      const slice = sliceOf(state);
      if (nameTaken(slice, name)) throw takenError(name, true);
      if (Object.keys(slice.items).length >= STYLE_LIMITS.styles) {
        throw new ProjectError(
          "invalid_params",
          `A project has at most ${String(STYLE_LIMITS.styles)} styles.`,
        );
      }
      for (const field of [...STYLE_TEXT_FIELDS, ...STYLE_TAG_FIELDS]) {
        const value = params[field];
        if (value !== undefined) cleanFieldValue(field, value);
      }
      portraitOf(requestAssets(request, state, "portrait"), deps);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(createParams, context.params);
      const record = recordOf(context);
      const name = cleanName(params.name);
      const portrait = portraitOf(contextAssets(context, "portrait"), deps);
      const prose = (field: (typeof STYLE_TEXT_FIELDS)[number]): string => {
        const value = cleanFieldValue(field, params[field] ?? "");
        if (typeof value !== "string") throw new Error("A text field is a string.");
        return value;
      };
      const list = (field: (typeof STYLE_TAG_FIELDS)[number]): string[] => {
        const value = cleanFieldValue(field, params[field] ?? []);
        if (!Array.isArray(value)) throw new Error("A tag field is a list.");
        return value;
      };
      const style: StyleItem = {
        id: record.id,
        name,
        summary: prose("summary"),
        visual_style: prose("visual_style"),
        color_palette: prose("color_palette"),
        camera_lens: prose("camera_lens"),
        texture_grain: prose("texture_grain"),
        lighting_mood: prose("lighting_mood"),
        restrictions: prose("restrictions"),
        prompt_tags: list("prompt_tags"),
        negative_tags: list("negative_tags"),
        notes: prose("notes"),
        portrait,
        references: [],
        created_at: record.created_at,
        updated_at: record.created_at,
      };
      const made: StyleMadeReport = { style, new_roles: [] };
      return Promise.resolve({ outputs: [], report: { ...made } });
    },
  };

  const update: OperationSpec = {
    ...BASE,
    name: STYLE_OPERATIONS.update,
    label: OPERATION_LABELS.update,
    description:
      "Change a style's profile (`changes` replaces full fields, so read with cs_style_get first; empty clears). " +
      "Give `portrait` or `clear_portrait: true`. Call writes a proposal and preserves user edits on other fields. Leave `base` out.",
    params: {
      style: STYLE_PARAM,
      changes: {
        type: "object",
        properties: {
          name: { type: "string", description: "The new name (at most 60 characters)." },
          ...PROFILE_PARAMS,
        },
        additionalProperties: false,
        description: "The fields to replace, each with its whole new value. Fields left out stay.",
      },
      clear_portrait: { type: "boolean", description: "Remove the portrait." },
      base: {
        type: "object",
        additionalProperties: true,
        description: "Set by the app when it records a proposal. Leave it out.",
      },
    },
    inputs: { portrait: { type: "image", description: "The new portrait image, an image asset." } },
    outputs: [],
    agent: "propose",
    supersedes(params, state) {
      const parsed = updateParams.safeParse(params);
      return parsed.success ? supersedeStyle(state, parsed.data.style) : [];
    },
    summarize: (record) => {
      const changed: unknown = record.report?.["changed"];
      const fields = typeof changed === "object" && changed !== null ? Object.keys(changed) : [];
      const skipped: unknown = record.report?.["skipped"];
      const left = Array.isArray(skipped)
        ? skipped.filter((field): field is string => typeof field === "string")
        : [];
      return (
        `updated ${quotedName(record)}: ${fields.join(", ")}` +
        (left.length === 0 ? "" : ` (skipped: ${left.join(", ")})`)
      );
    },
    proposed(params, state, inputs) {
      const parsed = updateParams.safeParse(params);
      if (!parsed.success) return params;
      const item = requireStyle(sliceOf(state), parsed.data.style);
      const cleaned = cleanChanges(parsed.data.changes);
      const changes: Changes = {};
      const base: Record<string, StyleFieldValue> = {};
      for (const field of PROFILE_FIELDS) {
        const value = cleaned[field];
        if (value === undefined) continue;
        const current = fieldValue(item, field);
        if (sameValue(value, current)) continue;
        changes[field] = value;
        base[field] = Array.isArray(current) ? [...current] : current;
      }
      if (
        inputs.some((input) => input.role === "portrait") ||
        parsed.data.clear_portrait === true
      ) {
        base["portrait"] = item.portrait;
      }
      const rest = { ...params };
      for (const key of ["changes", "base", "style"]) Reflect.deleteProperty(rest, key);
      return {
        ...rest,
        style: item.id,
        ...(Object.keys(changes).length > 0 ? { changes } : {}),
        base,
      };
    },
    precondition(request, state) {
      const params = parseParams(updateParams, request.params);
      planUpdate(params, portraitOf(requestAssets(request, state, "portrait"), deps), state);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(updateParams, context.params);
      const portrait = portraitOf(contextAssets(context, "portrait"), deps);
      const { item, changed, skipped } = planUpdate(params, portrait, context.state);
      const report: StyleUpdateReport = { style: item.id, changed, skipped };
      const name = typeof changed.name === "string" ? changed.name : item.name;
      return Promise.resolve({ outputs: [], report: { ...report, name } });
    },
  };

  const remove: OperationSpec = {
    ...BASE,
    name: STYLE_OPERATIONS.delete,
    label: OPERATION_LABELS.delete,
    description:
      "Propose deleting a style. Images stay in the asset library. Writes a proposal; nothing is deleted until the " +
      "user accepts it.",
    params: { style: STYLE_REQUIRED },
    inputs: {},
    outputs: [],
    agent: "propose",
    supersedes(params, state) {
      const parsed = deleteParams.safeParse(params);
      return parsed.success ? supersedeStyle(state, parsed.data.style) : [];
    },
    proposed(params, state) {
      const parsed = deleteParams.safeParse(params);
      if (!parsed.success) return params;
      return { ...params, style: requireStyle(sliceOf(state), parsed.data.style).id };
    },
    summarize: (record) => `deleted style ${quotedName(record)}`,
    precondition(request, state) {
      requireStyle(sliceOf(state), parseParams(deleteParams, request.params).style);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(deleteParams, context.params);
      const item = requireStyle(sliceOf(context.state), params.style);
      const report: StyleDeleteReport = { style: item.id, name: item.name };
      return Promise.resolve({ outputs: [], report: { ...report } });
    },
  };

  const addReferences: OperationSpec = {
    ...BASE,
    name: STYLE_OPERATIONS.addReferences,
    label: OPERATION_LABELS.addReferences,
    description:
      "Add 1 to 12 adopted images as reference images of a style under `role` (from cs_style_list, or a new word " +
      "creates a role). Agents may add adopted assets only, never pending outputs. `note` is an optional one-line note.",
    params: {
      style: STYLE_PARAM,
      role: {
        type: "string",
        required: true,
        description: "The role's key or label, such as `look` or a new word.",
      },
      note: { type: "string", description: "A one-line note, at most 200 characters." },
    },
    inputs: {
      image: { type: "image", many: true, required: true, description: "The reference images." },
    },
    outputs: [],
    supersedes(params, state) {
      const parsed = addParams.safeParse(params);
      return parsed.success ? supersedeStyle(state, parsed.data.style) : [];
    },
    summarize: (record) => {
      const added = reportCount(record, "added");
      const moved = reportCount(record, "moved");
      const kept = reportCount(record, "kept");
      const role = reportText(record, "role") ?? "";
      return (
        `added ${plural(added + moved + kept, "reference")} to ${quotedName(record)} under ${role}` +
        (moved + kept === 0 ? "" : ` (${String(moved)} moved, ${String(kept)} already there)`)
      );
    },
    precondition(request, state) {
      const params = parseParams(addParams, request.params);
      const assets = requestAssets(request, state, "image");
      requireAgentAdopted(assets, request, state);
      planAddReferences(params, assets, state, deps);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(addParams, context.params);
      const { item, report } = planAddReferences(
        params,
        contextAssets(context, "image"),
        context.state,
        deps,
      );
      return Promise.resolve({ outputs: [], report: { ...report, name: item.name } });
    },
  };

  const removeReference: OperationSpec = {
    ...BASE,
    name: STYLE_OPERATIONS.removeReference,
    label: OPERATION_LABELS.removeReference,
    description:
      "Propose removing 1 to 12 reference images from a style. Images stay in the library and the portrait stays " +
      "untouched. Writes a proposal; call once and wait.",
    params: { style: STYLE_PARAM },
    inputs: {
      image: {
        type: "image",
        many: true,
        required: true,
        description: "The references to remove.",
      },
    },
    outputs: [],
    agent: "propose",
    supersedes(params, state) {
      const parsed = styleParams.safeParse(params);
      return parsed.success ? supersedeStyle(state, parsed.data.style) : [];
    },
    summarize: (record) =>
      `removed ${plural(reportCount(record, "removed"), "reference")} from ${quotedName(record)}`,
    proposed(params, state) {
      const parsed = styleParams.safeParse(params);
      if (!parsed.success) return params;
      return { ...params, style: requireStyle(sliceOf(state), parsed.data.style).id };
    },
    precondition(request, state) {
      const params = parseParams(styleParams, request.params);
      const item = requireStyle(sliceOf(state), params.style);
      requireReferences(
        requestAssets(request, state, "image"),
        item,
        STYLE_LIMITS.referencesPerCall,
      );
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(styleParams, context.params);
      const item = requireStyle(sliceOf(context.state), params.style);
      const removed = requireReferences(
        contextAssets(context, "image"),
        item,
        STYLE_LIMITS.referencesPerCall,
      );
      const report: StyleRemoveReport = { style: item.id, name: item.name, removed };
      return Promise.resolve({ outputs: [], report: { ...report } });
    },
  };

  const setReference: OperationSpec = {
    ...BASE,
    name: STYLE_OPERATIONS.setReference,
    label: OPERATION_LABELS.setReference,
    description:
      "Change one reference image of a style: its role, note, or position among its role. Only the user does this, " +
      "in the app; agents have no tool for it.",
    params: {
      style: STYLE_REQUIRED,
      role: { type: "string", description: "The role's key or label; the project must have it." },
      note: { type: "string", description: "The note; empty clears it." },
      position: {
        type: "integer",
        description: "The place among the references of the role, from 0; past the end means last.",
      },
    },
    inputs: { image: { type: "image", required: true, description: "The reference to change." } },
    outputs: [],
    agent: "none",
    supersedes(params, state) {
      const parsed = setReferenceParams.safeParse(params);
      return parsed.success ? supersedeStyle(state, parsed.data.style) : [];
    },
    summarize: (record) => `changed a reference of ${quotedName(record)}`,
    precondition(request, state) {
      planSetReference(
        parseParams(setReferenceParams, request.params),
        requestAssets(request, state, "image"),
        state,
      );
      return Promise.resolve();
    },
    execute(context) {
      const report = planSetReference(
        parseParams(setReferenceParams, context.params),
        contextAssets(context, "image"),
        context.state,
      );
      return Promise.resolve({ outputs: [], report: { ...report } });
    },
  };

  const setRoles: OperationSpec = {
    ...BASE,
    name: STYLE_OPERATIONS.setRoles,
    label: OPERATION_LABELS.setRoles,
    description:
      "Set the project's list of style reference roles: 1 to 40 roles, each with a label and optional key. Only the " +
      "user does this, in the app; agents have no tool for it.",
    params: {
      roles: {
        type: "array",
        required: true,
        items: {
          type: "object",
          properties: {
            key: { type: "string", description: "The key; made from the label when absent." },
            label: {
              type: "string",
              required: true,
              description: "The label, at most 40 characters.",
            },
          },
          additionalProperties: false,
        },
        description: "The roles, in order.",
      },
    },
    inputs: {},
    outputs: [],
    agent: "none",
    summarize: (record) => `set ${plural(reportCount(record, "roles"), "reference role")}`,
    precondition(request) {
      planRoles(parseParams(setRolesParams, request.params));
      return Promise.resolve();
    },
    execute(context) {
      const report: StyleSetRolesReport = {
        roles: planRoles(parseParams(setRolesParams, context.params)),
      };
      return Promise.resolve({ outputs: [], report: { ...report } });
    },
  };

  const planCopy = (
    params: zod.infer<typeof copyParams>,
    into: ProjectId,
    state: ProjectState,
  ): { source: StyleItem; name: string; newRoles: StyleRole[] } => {
    const from = brandString<ProjectId>(params.from_project);
    if (from === into) {
      throw new ProjectError(
        "invalid_params",
        "Copy from another project; this style is already here.",
      );
    }
    const other = sliceOf(deps.stateOf(from));
    const source = requireStyle(other, params.style, `Project ${params.from_project}`);
    const slice = sliceOf(state);
    const name = cleanName(params.name ?? source.name);
    if (nameTaken(slice, name)) throw takenError(name, params.name !== undefined);
    if (Object.keys(slice.items).length >= STYLE_LIMITS.styles) {
      throw new ProjectError(
        "invalid_params",
        `A project has at most ${String(STYLE_LIMITS.styles)} styles.`,
      );
    }
    const store = deps.assets();
    for (const asset of sourceAssets(source)) {
      if (!store.has(asset)) {
        throw new ProjectError(
          "unknown_asset",
          `The file of asset ${String(asset)} is no longer in the store, so the style cannot be copied.`,
        );
      }
    }
    const newRoles: StyleRole[] = [];
    for (const reference of source.references) {
      if (slice.roles.some((role) => role.key === reference.role)) continue;
      if (newRoles.some((role) => role.key === reference.role)) continue;
      const label = other.roles.find((role) => role.key === reference.role)?.label;
      newRoles.push({ key: reference.role, label: label ?? reference.role });
    }
    if (slice.roles.length + newRoles.length > STYLE_LIMITS.roles) {
      throw new ProjectError(
        "invalid_params",
        `The copy needs ${String(newRoles.length)} more reference roles than this project has room for (at most ${String(STYLE_LIMITS.roles)}). Remove roles first.`,
      );
    }
    return { source, name, newRoles };
  };

  const copy: OperationSpec = {
    ...BASE,
    name: STYLE_OPERATIONS.copy,
    label: OPERATION_LABELS.copy,
    description:
      "Copy a style from another project into this one, with its profile, portrait, and reference images. Only the " +
      "user does this, in the app; agents have no tool for it.",
    params: {
      from_project: { type: "string", required: true, description: "The other project's ID." },
      style: {
        type: "string",
        required: true,
        description: "The style's ID or name in that project.",
      },
      name: { type: "string", description: "The name of the copy; the source's name by default." },
    },
    inputs: {},
    outputs: [],
    agent: "none",
    summarize: (record) => `copied style ${madeName(record)} from another project`,
    precondition(request, state) {
      planCopy(parseParams(copyParams, request.params), request.project, state);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(copyParams, context.params);
      const record = recordOf(context);
      const { source, name, newRoles } = planCopy(params, context.project, context.state);
      const store = deps.assets();
      const imported = new Map<AssetId, AssetId>();
      for (const asset of sourceAssets(source)) {
        const facts = store.get(asset);
        const meta = {
          mime: facts.mime,
          name: facts.name,
          ...(typeof facts.width === "number" ? { width: facts.width } : {}),
          ...(typeof facts.height === "number" ? { height: facts.height } : {}),
          ...(typeof facts.duration_sec === "number" ? { durationSec: facts.duration_sec } : {}),
        };
        imported.set(asset, context.importAsset(store.read(asset), meta));
      }
      const mapped = (asset: AssetId): AssetId => imported.get(asset) ?? asset;
      const references: StyleReference[] = source.references.map((reference) => ({
        asset: mapped(reference.asset),
        role: reference.role,
        note: reference.note,
      }));
      const style: StyleItem = {
        id: record.id,
        name,
        summary: source.summary,
        visual_style: source.visual_style,
        color_palette: source.color_palette,
        camera_lens: source.camera_lens,
        texture_grain: source.texture_grain,
        lighting_mood: source.lighting_mood,
        restrictions: source.restrictions,
        prompt_tags: [...source.prompt_tags],
        negative_tags: [...source.negative_tags],
        notes: source.notes,
        portrait: source.portrait === null ? null : mapped(source.portrait),
        references,
        created_at: record.created_at,
        updated_at: record.created_at,
        copied_from: { project: brandString<ProjectId>(params.from_project), style: source.id },
        ...(source.shared_id === undefined ? {} : { shared_id: source.shared_id }),
        ...(source.shared_rev === undefined ? {} : { shared_rev: source.shared_rev }),
      };
      const made: StyleMadeReport = { style, new_roles: newRoles };
      return Promise.resolve({ outputs: [], report: { ...made } });
    },
  };

  const list: OperationSpec = {
    ...BASE,
    name: STYLE_OPERATIONS.list,
    label: OPERATION_LABELS.list,
    description:
      "List the project's styles: ID, name, summary, portrait, reference counts by role, and the project's roles. " +
      "`query` filters name or summary. Read one in full with cs_style_get.",
    params: {
      query: { type: "string", description: "Words to look for in names and summaries." },
    },
    inputs: {},
    outputs: [],
    readOnly: true,
    summarize: () => "listed styles",
    precondition(request) {
      parseParams(listParams, request.params);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(listParams, context.params);
      return Promise.resolve({
        outputs: [],
        report: { ...listReport(sliceOf(context.state), params.query) },
      });
    },
  };

  const get: OperationSpec = {
    ...BASE,
    name: STYLE_OPERATIONS.get,
    label: OPERATION_LABELS.get,
    description:
      "Read one style in full: profile, portrait, prompt tags ready to paste, and reference images by role (at most " +
      "30 per role; `more` counts the rest). Leave `style` out when the project has one style.",
    params: { style: STYLE_PARAM },
    inputs: {},
    outputs: [],
    readOnly: true,
    summarize: () => "read a style",
    precondition(request, state) {
      requireStyle(sliceOf(state), parseParams(styleParams, request.params).style);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(styleParams, context.params);
      return Promise.resolve({
        outputs: [],
        report: { ...getReport(context.state, params.style, deps.assets()) },
      });
    },
  };

  return [
    create,
    update,
    remove,
    addReferences,
    removeReference,
    setReference,
    setRoles,
    copy,
    list,
    get,
  ];
}

export function sourceAssets(item: StyleItem): AssetId[] {
  const assets = new Set<AssetId>();
  if (item.portrait !== null) assets.add(item.portrait);
  for (const reference of item.references) assets.add(reference.asset);
  return [...assets];
}
