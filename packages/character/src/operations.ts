/**
 * The ten operations of the character component, built over the host's view of the asset store and of other projects
 * (`OperationDeps`). A character is a record of the project: its profile and reference images live in the `char`
 * state slice, and every change is an operation whose report the reducer applies, so the project's history is the
 * version store of a profile. Each `precondition` does every check and refuses before a record is written; `execute`
 * re-checks what it needs to build its report on the state the record is written against, but two calls whose
 * preconditions both passed can both finish, so the name checks are not a guarantee: the reducer is the arbiter of
 * unique names (a made character gets a free name, a rename onto a taken name is skipped).
 *
 * Three operations are the agent's to propose, not to run (`char.create`, `char.update`, `char.remove_reference`):
 * the user accepts or rejects them in the app. `char.update` is the one that can be accepted after the user changed
 * the same field: its proposal stores `base`, the values it was made against (`proposed`), and a field whose value
 * is no longer its `base` is left alone (`report.skipped`).
 *
 * @module @cs/character/operations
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
  cleanNote,
  cleanName,
  cleanRoleKey,
  cleanRoleLabel,
  nameKey,
  nfc,
  requireRoleKey,
  sameValue,
} from "./fields.ts";
import { getReport, listReport, requireCharacter, sliceOf } from "./read.ts";
import {
  fieldValue,
  latestCharacterRecord,
  type CharDeleteReport,
  type CharRemoveReport,
  type CharSetReferenceReport,
  type CharSetRolesReport,
} from "./reducer.ts";
import { OPERATION_LABELS } from "./strings.ts";
import {
  CHAR_COMPONENT,
  CHAR_LIMITS,
  CHAR_OPERATIONS,
  CHAR_TAG_FIELDS,
  CHAR_TEXT_FIELDS,
  type CharField,
  type CharFieldValue,
  type CharMadeReport,
  type CharReferencesReport,
  type CharSlice,
  type CharUpdateReport,
  type CharacterItem,
  type CharacterReference,
  type CharacterRole,
} from "./types.ts";

/** What the operations need from the host. */
export interface OperationDeps {
  /** The asset store: whether it holds an asset, the media type and name of one, and its bytes. */
  assets(): Pick<AssetStore, "has" | "get" | "read">;
  /** The current state of another project; throws ProjectError `unknown_project`. */
  stateOf(project: ProjectId): ProjectState;
}

/** The profile fields a `changes` object can name, in the order a report lists them. */
const PROFILE_FIELDS = ["name", ...CHAR_TEXT_FIELDS, ...CHAR_TAG_FIELDS] as const;
type ProfileField = (typeof PROFILE_FIELDS)[number];
type Changes = Partial<Record<ProfileField, string | string[]>>;
/** Every field `char.update` can change, in the order a report lists them. */
const ALL_FIELDS: readonly CharField[] = [...PROFILE_FIELDS, "portrait"];

const text = zod.string();
const tags = zod.array(zod.string());
const profileShape = {
  summary: text.optional(),
  appearance: text.optional(),
  personality: text.optional(),
  background: text.optional(),
  speech_style: text.optional(),
  voice_hint: text.optional(),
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
  character: text.optional(),
  changes: changesSchema.optional(),
  clear_portrait: zod.boolean().optional(),
  base: baseSchema.optional(),
});
type UpdateParams = zod.infer<typeof updateParams>;
const deleteParams = zod.object({ character: text });
const addParams = zod.object({ character: text.optional(), role: text, note: text.optional() });
const characterParams = zod.object({ character: text.optional() });
const setReferenceParams = zod.object({
  character: text,
  role: text.optional(),
  note: text.optional(),
  position: zod.number().int().nonnegative().optional(),
});
const setRolesParams = zod.object({
  roles: zod
    .array(zod.strictObject({ key: text.optional(), label: text }))
    .min(1)
    .max(CHAR_LIMITS.roles),
});
const copyParams = zod.object({ from_project: text, character: text, name: text.optional() });
const listParams = zod.object({ query: text.max(100).optional() });

/**
 * @param schema - a zod schema.
 * @param params - a call's params.
 * @returns the parsed params.
 * @throws ProjectError `invalid_params` when they do not parse; the message names the first problem.
 */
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

/**
 * @param request - a call.
 * @param state - the project's current state, to find the output a `{record, output}` input names.
 * @param role - an input role.
 * @returns the assets of the call's inputs of the role, in order.
 * @throws ProjectError `invalid_inputs` for an input that does not name an asset.
 */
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

/**
 * @param context - what `execute` receives.
 * @param role - an input role.
 * @returns the assets of the record's inputs of the role, in order.
 */
function contextAssets(context: OperationContext, role: string): AssetId[] {
  const assets: AssetId[] = [];
  for (const input of context.inputs) {
    if (input.role === role && input.resolved_asset !== null) assets.push(input.resolved_asset);
  }
  return assets;
}

/**
 * @param assets - assets a call names.
 * @param deps - the host.
 * @throws ProjectError `invalid_inputs` when the store does not hold one of them or one is not an image.
 */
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

/**
 * @param assets - the assets of a `portrait` input.
 * @param deps - the host.
 * @returns the portrait image, or null when the call gave none.
 * @throws ProjectError `invalid_inputs` for more than one, or one that is not a stored image.
 */
function portraitOf(assets: readonly AssetId[], deps: OperationDeps): AssetId | null {
  if (assets.length > 1) {
    throw new ProjectError("invalid_inputs", "A character has one portrait; give one image.");
  }
  requireImages(assets, deps);
  return assets[0] ?? null;
}

/**
 * @param changes - a call's `changes`.
 * @returns the fields it gives, each cleaned by its field's rule.
 * @throws ProjectError `invalid_params` for a value that breaks a rule.
 */
function cleanChanges(changes: zod.infer<typeof changesSchema> | undefined): Changes {
  const cleaned: Changes = {};
  if (changes === undefined) return cleaned;
  for (const field of PROFILE_FIELDS) {
    const value = changes[field];
    if (value !== undefined) cleaned[field] = cleanFieldValue(field, value);
  }
  return cleaned;
}

/**
 * @param slice - the characters.
 * @param name - a cleaned name.
 * @param except - a character that does not count, because it is the one being renamed.
 * @returns whether another character has the name (trimmed, any case).
 */
export function nameTaken(slice: CharSlice, name: string, except?: RecordId): boolean {
  const key = nameKey(name);
  return Object.values(slice.items).some(
    (item) => item.id !== except && nameKey(item.name) === key,
  );
}

/**
 * @param name - a name.
 * @param given - whether the caller passed the name (a copy's default name is the source's).
 * @returns the refusal for a name another character has.
 */
export function takenError(name: string, given: boolean): ProjectError {
  return new ProjectError(
    "invalid_params",
    `This project already has a character named ${JSON.stringify(name)}; names are unique, whatever the case.${given ? "" : " Pass `name` to copy it under another name."}`,
  );
}

/** The result of checking a `char.update` call against a state. */
interface UpdatePlan {
  item: CharacterItem;
  changed: Partial<Record<CharField, CharFieldValue>>;
  skipped: CharField[];
}

/**
 * Work out what a `char.update` call changes: the cleaned fields that differ from the character's now, minus the
 * fields whose value is no longer the one the proposal was made against (`base`).
 * @param params - the call's params.
 * @param portrait - the call's `portrait` input, if any.
 * @param state - the state the call writes after.
 * @returns the character, the changes to apply, and the fields left alone.
 * @throws ProjectError `invalid_params` when the character is unknown, a value breaks a rule, nothing would change,
 *   every field was skipped, or the new name is taken.
 */
function planUpdate(
  params: UpdateParams,
  portrait: AssetId | null,
  state: ProjectState,
): UpdatePlan {
  const slice = sliceOf(state);
  const item = requireCharacter(slice, params.character);
  if (portrait !== null && params.clear_portrait === true) {
    throw new ProjectError(
      "invalid_params",
      "Give a `portrait` image or `clear_portrait`, not both.",
    );
  }
  const cleaned = cleanChanges(params.changes);
  const wanted: Partial<Record<CharField, CharFieldValue>> = {};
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
  const changed: Partial<Record<CharField, CharFieldValue>> = {};
  const skipped: CharField[] = [];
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
      "Every field of this proposal has changed since it was made, so accepting it would change nothing. Reject it; the agent can read the character again and propose again.",
    );
  }
  if (typeof changed.name === "string" && nameTaken(slice, changed.name, item.id)) {
    throw takenError(changed.name, true);
  }
  return { item, changed, skipped };
}

/**
 * @param slice - the project's characters.
 * @param ref - a role's key or label as a call gave it.
 * @returns the project's role it names: by cleaned key first, then by label (trimmed, any case); undefined for none.
 */
function findRole(slice: CharSlice, ref: string): CharacterRole | undefined {
  const key = cleanRoleKey(ref);
  const byKey = key === "" ? undefined : slice.roles.find((role) => role.key === key);
  if (byKey !== undefined) return byKey;
  const label = nfc(ref).trim().toLowerCase();
  return slice.roles.find((role) => nfc(role.label).trim().toLowerCase() === label);
}

/** The result of checking a `char.add_references` call. */
interface AddPlan {
  item: CharacterItem;
  report: CharReferencesReport;
}

/**
 * @param params - the call's params.
 * @param assets - the call's `image` inputs.
 * @param state - the state the call writes after.
 * @param deps - the host.
 * @returns the character and the report: which images are new, moved from another role, or already there.
 * @throws ProjectError when the images are not 1 to `referencesPerCall` distinct stored images, the role is new and
 *   the project has too many roles, or the character would have too many references.
 */
function planAddReferences(
  params: zod.infer<typeof addParams>,
  assets: readonly AssetId[],
  state: ProjectState,
  deps: OperationDeps,
): AddPlan {
  const slice = sliceOf(state);
  const item = requireCharacter(slice, params.character);
  if (assets.length < 1 || assets.length > CHAR_LIMITS.referencesPerCall) {
    throw new ProjectError(
      "invalid_inputs",
      `Give 1 to ${String(CHAR_LIMITS.referencesPerCall)} images as the \`image\` input.`,
    );
  }
  if (new Set(assets).size !== assets.length) {
    throw new ProjectError("invalid_inputs", "An image is named twice in this call.");
  }
  requireImages(assets, deps);
  const note = cleanNote(params.note ?? "");
  const found = findRole(slice, params.role);
  let newRole: CharacterRole | null = null;
  if (found === undefined) {
    newRole = { key: requireRoleKey(params.role), label: cleanRoleLabel(params.role) };
    if (slice.roles.length >= CHAR_LIMITS.roles) {
      throw new ProjectError(
        "invalid_params",
        `The project already has ${String(CHAR_LIMITS.roles)} reference roles; use an existing one.`,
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
  if (item.references.length + added.length > CHAR_LIMITS.references) {
    throw new ProjectError(
      "invalid_inputs",
      `A character has at most ${String(CHAR_LIMITS.references)} reference images.`,
    );
  }
  return {
    item,
    report: { character: item.id, role, note, added, moved, kept, new_role: newRole },
  };
}

/**
 * @param record - a finished record.
 * @param key - a key of its report.
 * @returns the report's text at the key, or null when it is not a string.
 */
function reportText(record: ProjectRecord, key: string): string | null {
  const value = record.report?.[key];
  return typeof value === "string" ? value : null;
}

/**
 * @param record - a finished record.
 * @param key - a key of its report.
 * @returns the number of items of the report's array at the key, 0 when it is not an array.
 */
function reportCount(record: ProjectRecord, key: string): number {
  const value = record.report?.[key];
  return Array.isArray(value) ? value.length : 0;
}

/**
 * @param record - a finished record.
 * @returns the quoted name of the character a report names, `"a character"` when it has none.
 */
function quotedName(record: ProjectRecord): string {
  const name = reportText(record, "name");
  return name === null ? "a character" : JSON.stringify(name);
}

/**
 * @param record - a finished `char.create` or `char.copy` record.
 * @returns the quoted name of the character the report holds.
 */
export function madeName(record: ProjectRecord): string {
  const character: unknown = record.report?.["character"];
  const name: unknown =
    typeof character === "object" && character !== null ? Reflect.get(character, "name") : null;
  return typeof name === "string" ? JSON.stringify(name) : "a character";
}

/**
 * @param context - what `execute` receives.
 * @returns the running record.
 * @throws Error when the call is a read, which has no record.
 */
export function recordOf(context: OperationContext): ProjectRecord {
  if (context.record === null) throw new Error("A write operation runs with a record.");
  return context.record;
}

/** The fields every operation of the component shares. */
export const BASE = {
  component: CHAR_COMPONENT,
  version: "1",
  resource: "none",
  deterministic: false,
} as const;

/** The `character` param of the operations that name a character the call may leave out. */
export const CHARACTER_PARAM = {
  type: "string",
  description:
    "The character's ID or name (the whole name, any case), from the project summary or cs_char_list. May be left out when the project has exactly one character.",
} as const;

/** The `character` param of the operations that need one. */
const CHARACTER_REQUIRED = {
  type: "string",
  required: true,
  description: "The character's ID or name (the whole name, any case).",
} as const;

/** The profile params, as `char.create` and the `changes` of `char.update` take them. */
const PROFILE_PARAMS = {
  summary: { type: "string", description: "One line on who this is (at most 200 characters)." },
  appearance: { type: "string", description: "What the character looks like." },
  personality: { type: "string", description: "Temperament, manner, motives." },
  background: { type: "string", description: "History and setting." },
  speech_style: { type: "string", description: "How the character talks." },
  voice_hint: {
    type: "string",
    description:
      "Preferred TTS voice ID, vocal tone, speaking pace, or reference audio asset notes for consistent speech synthesis.",
  },
  restrictions: {
    type: "string",
    description: "What must never be violated when writing or generating this character.",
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
  notes: { type: "string", description: "Free Markdown: relationships, timeline, version notes." },
} as const;

/**
 * @param count - a number.
 * @param noun - a noun.
 * @returns the count and the noun, plural when the count is not 1.
 */
function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * @param assets - the assets of a call's `image` inputs.
 * @param item - the character.
 * @param most - the most images the call takes.
 * @returns the distinct images, all references of the character.
 * @throws ProjectError `invalid_inputs` when there are none, too many, or one is not a reference of the character.
 */
function requireReferences(
  assets: readonly AssetId[],
  item: CharacterItem,
  most: number,
): AssetId[] {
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

/**
 * @param params - the call's params.
 * @param assets - the call's `image` inputs.
 * @param state - the state the call writes after.
 * @returns the report of the change.
 * @throws ProjectError when nothing is asked, the role is unknown, or the image is not one reference.
 */
function planSetReference(
  params: zod.infer<typeof setReferenceParams>,
  assets: readonly AssetId[],
  state: ProjectState,
): CharSetReferenceReport {
  const slice = sliceOf(state);
  const item = requireCharacter(slice, params.character);
  const [asset] = requireReferences(assets, item, 1);
  const current = item.references.find((reference) => reference.asset === asset);
  if (asset === undefined || current === undefined) {
    throw new ProjectError("invalid_inputs", "Give the reference as the `image` input.");
  }
  if (params.role === undefined && params.note === undefined && params.position === undefined) {
    throw new ProjectError("invalid_params", "Give at least one of `role`, `note` or `position`.");
  }
  let role = current.role;
  if (params.role !== undefined) {
    const found = findRole(slice, params.role);
    if (found === undefined) {
      throw new ProjectError(
        "invalid_params",
        `The project has no reference role ${JSON.stringify(params.role.trim())}; set the roles first.`,
      );
    }
    role = found.key;
  }
  return {
    character: item.id,
    name: item.name,
    asset,
    role,
    note: params.note === undefined ? null : cleanNote(params.note),
    position: params.position ?? null,
  };
}

/**
 * @param params - the call's params.
 * @returns the new role list: each role's key (the cleaned `key`, or the cleaned label) and trimmed label.
 * @throws ProjectError `invalid_params` for a role without a usable label or key, or a key used twice.
 */
function planRoles(params: zod.infer<typeof setRolesParams>): CharacterRole[] {
  const roles: CharacterRole[] = [];
  const keys = new Set<string>();
  for (const given of params.roles) {
    const label = cleanRoleLabel(given.label);
    const key = requireRoleKey(
      given.key === undefined || given.key.trim() === "" ? label : given.key,
    );
    if (keys.has(key)) {
      throw new ProjectError(
        "invalid_params",
        `The role key ${JSON.stringify(key)} is used twice.`,
      );
    }
    keys.add(key);
    roles.push({ key, label });
  }
  return roles;
}

/**
 * Resolve `character` against `state` and return its latest state record ID to supersede, or `[]` if not found.
 * @param state - project state before the call.
 * @param ref - character ID, name, or undefined when the project has one character.
 * @returns records to supersede.
 */
export function supersedeCharacter(state: ProjectState, ref: string | undefined): RecordId[] {
  const slice = sliceOf(state);
  try {
    return [latestCharacterRecord(slice, requireCharacter(slice, ref).id)];
  } catch {
    return [];
  }
}

/**
 * @param deps - what the host provides.
 * @returns the operations of the character component, to register with `csProject.registerOperation`.
 */
export function characterOperations(deps: OperationDeps): OperationSpec[] {
  const create: OperationSpec = {
    ...BASE,
    name: CHAR_OPERATIONS.create,
    label: OPERATION_LABELS.create,
    description:
      "Make a character: a name, a profile (summary, appearance, personality, background, speech style, voice hint, " +
      "restrictions, prompt and negative tags, notes) and optionally a portrait image. Your call writes a proposal: " +
      "the user decides, nothing changes until then; do not call it again for the same character. Names are unique " +
      "in the project, whatever the case. The profile's prose is for you to read; only the tags go into prompts as " +
      "they are.",
    params: {
      name: { type: "string", required: true, description: "The name (at most 60 characters)." },
      ...PROFILE_PARAMS,
    },
    inputs: { portrait: { type: "image", description: "The portrait image, an image asset." } },
    outputs: [],
    agent: "propose",
    summarize: (record) => `created character ${madeName(record)}`,
    precondition(request, state) {
      const params = parseParams(createParams, request.params);
      const name = cleanName(params.name);
      cleanChanges(params);
      const slice = sliceOf(state);
      if (nameTaken(slice, name)) throw takenError(name, true);
      if (Object.keys(slice.items).length >= CHAR_LIMITS.characters) {
        throw new ProjectError(
          "invalid_params",
          `A project has at most ${String(CHAR_LIMITS.characters)} characters.`,
        );
      }
      portraitOf(requestAssets(request, state, "portrait"), deps);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(createParams, context.params);
      const record = recordOf(context);
      const cleaned = cleanChanges(params);
      const portrait = portraitOf(contextAssets(context, "portrait"), deps);
      const prose = (field: (typeof CHAR_TEXT_FIELDS)[number]): string => {
        const value = cleaned[field];
        return typeof value === "string" ? value : "";
      };
      const list = (field: (typeof CHAR_TAG_FIELDS)[number]): string[] => {
        const value = cleaned[field];
        return Array.isArray(value) ? value : [];
      };
      const character: CharacterItem = {
        id: record.id,
        name: cleanName(params.name),
        summary: prose("summary"),
        appearance: prose("appearance"),
        personality: prose("personality"),
        background: prose("background"),
        speech_style: prose("speech_style"),
        voice_hint: prose("voice_hint"),
        restrictions: prose("restrictions"),
        prompt_tags: list("prompt_tags"),
        negative_tags: list("negative_tags"),
        notes: prose("notes"),
        portrait,
        references: [],
        created_at: record.created_at,
        updated_at: record.created_at,
      };
      const made: CharMadeReport = { character, new_roles: [] };
      return Promise.resolve({ outputs: [], report: { ...made } });
    },
  };

  const update: OperationSpec = {
    ...BASE,
    name: CHAR_OPERATIONS.update,
    label: OPERATION_LABELS.update,
    description:
      "Change a character's profile. Each field in `changes` replaces the whole field, so read it with " +
      "cs_char_get and send the complete new text or list; an empty text clears it. Give a `portrait` input to set " +
      "the portrait image, or `clear_portrait: true` to remove it. Your call writes a proposal: the user decides, " +
      "nothing changes until then; do not call it again for the same change. A field the user edited meanwhile is " +
      "left as they set it. Leave `base` out.",
    params: {
      character: CHARACTER_PARAM,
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
      return parsed.success ? supersedeCharacter(state, parsed.data.character) : [];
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
      const item = requireCharacter(sliceOf(state), parsed.data.character);
      const cleaned = cleanChanges(parsed.data.changes);
      const changes: Changes = {};
      const base: Record<string, CharFieldValue> = {};
      for (const field of PROFILE_FIELDS) {
        const value = cleaned[field];
        if (value === undefined) continue;
        const current = fieldValue(item, field);
        if (sameValue(value, current)) continue;
        changes[field] = value;
        base[field] = Array.isArray(current) ? [...current] : current;
      }
      // The portrait is recorded only when the call touches it, so a text-only proposal does not depend on it (a
      // missing `base.portrait` means "not conditioned" to the precondition and to execute).
      if (
        inputs.some((input) => input.role === "portrait") ||
        parsed.data.clear_portrait === true
      ) {
        base["portrait"] = item.portrait;
      }
      const rest = { ...params };
      for (const key of ["changes", "base", "character"]) Reflect.deleteProperty(rest, key);
      return {
        ...rest,
        character: item.id,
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
      const report: CharUpdateReport = { character: item.id, changed, skipped };
      const name = typeof changed.name === "string" ? changed.name : item.name;
      return Promise.resolve({ outputs: [], report: { ...report, name } });
    },
  };

  const remove: OperationSpec = {
    ...BASE,
    name: CHAR_OPERATIONS.delete,
    label: OPERATION_LABELS.delete,
    description:
      "Delete a character. The images stay in the asset library. Only the user does this, in the app; agents have " +
      "no tool for it.",
    params: { character: CHARACTER_REQUIRED },
    inputs: {},
    outputs: [],
    agent: "none",
    supersedes(params, state) {
      const parsed = deleteParams.safeParse(params);
      return parsed.success ? supersedeCharacter(state, parsed.data.character) : [];
    },
    summarize: (record) => `deleted character ${quotedName(record)}`,
    precondition(request, state) {
      requireCharacter(sliceOf(state), parseParams(deleteParams, request.params).character);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(deleteParams, context.params);
      const item = requireCharacter(sliceOf(context.state), params.character);
      const report: CharDeleteReport = { character: item.id, name: item.name };
      return Promise.resolve({ outputs: [], report: { ...report } });
    },
  };

  const addReferences: OperationSpec = {
    ...BASE,
    name: CHAR_OPERATIONS.addReferences,
    label: OPERATION_LABELS.addReferences,
    description:
      "Add images to a character's reference images under one role, to use as image inputs when generating. Use it " +
      "for images the user chose or accepted, not for unreviewed outputs. `role` is a role key or label from " +
      "cs_char_list; an unknown one makes a new role. An image that is already a reference keeps its note unless " +
      "you give one; under another role it moves to this one, at its end. `note` is a short one-line note for " +
      "these images. 1 to 12 image assets.",
    params: {
      character: CHARACTER_PARAM,
      role: {
        type: "string",
        required: true,
        description: "The role's key or label, such as `closeup` or a new word.",
      },
      note: { type: "string", description: "A one-line note, at most 200 characters." },
    },
    inputs: {
      image: { type: "image", many: true, required: true, description: "The reference images." },
    },
    outputs: [],
    supersedes(params, state) {
      const parsed = addParams.safeParse(params);
      return parsed.success ? supersedeCharacter(state, parsed.data.character) : [];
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
      planAddReferences(params, requestAssets(request, state, "image"), state, deps);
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
    name: CHAR_OPERATIONS.removeReference,
    label: OPERATION_LABELS.removeReference,
    description:
      "Remove images from a character's reference images. The images stay in the library and the portrait is " +
      "untouched. Your call writes a proposal: the user decides, nothing changes until then; do not call it again " +
      "for the same change. 1 to 12 images that are references of the character.",
    params: { character: CHARACTER_PARAM },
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
      const parsed = characterParams.safeParse(params);
      return parsed.success ? supersedeCharacter(state, parsed.data.character) : [];
    },
    summarize: (record) =>
      `removed ${plural(reportCount(record, "removed"), "reference")} from ${quotedName(record)}`,
    // A proposal names the character by its ID: a name can change hands before the user decides.
    proposed(params, state) {
      const parsed = characterParams.safeParse(params);
      if (!parsed.success) return params;
      return { ...params, character: requireCharacter(sliceOf(state), parsed.data.character).id };
    },
    precondition(request, state) {
      const params = parseParams(characterParams, request.params);
      const item = requireCharacter(sliceOf(state), params.character);
      requireReferences(
        requestAssets(request, state, "image"),
        item,
        CHAR_LIMITS.referencesPerCall,
      );
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(characterParams, context.params);
      const item = requireCharacter(sliceOf(context.state), params.character);
      const removed = requireReferences(
        contextAssets(context, "image"),
        item,
        CHAR_LIMITS.referencesPerCall,
      );
      const report: CharRemoveReport = { character: item.id, name: item.name, removed };
      return Promise.resolve({ outputs: [], report: { ...report } });
    },
  };

  const setReference: OperationSpec = {
    ...BASE,
    name: CHAR_OPERATIONS.setReference,
    label: OPERATION_LABELS.setReference,
    description:
      "Change one reference image of a character: its role, its note (an empty text clears it), or its place among " +
      "the references of its role. Only the user does this, in the app; agents have no tool for it.",
    params: {
      character: CHARACTER_REQUIRED,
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
      return parsed.success ? supersedeCharacter(state, parsed.data.character) : [];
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
    name: CHAR_OPERATIONS.setRoles,
    label: OPERATION_LABELS.setRoles,
    description:
      "Set the project's list of reference roles: 1 to 40 roles, each with a label and an optional key. Replaces " +
      "the whole list (renaming, ordering, adding, removing). References keep their role keys whatever the list " +
      "says. Only the user does this, in the app; agents have no tool for it.",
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
      const report: CharSetRolesReport = {
        roles: planRoles(parseParams(setRolesParams, context.params)),
      };
      return Promise.resolve({ outputs: [], report: { ...report } });
    },
  };

  /**
   * @param params - the call's params.
   * @param into - the project the copy goes into.
   * @param state - that project's state.
   * @returns the source character, the name of the copy and the roles the copy brings.
   * @throws ProjectError when the source is unknown or is this project, the name is taken, there are too many
   *   characters or roles, or a blob is missing from the store.
   */
  const planCopy = (
    params: zod.infer<typeof copyParams>,
    into: ProjectId,
    state: ProjectState,
  ): { source: CharacterItem; name: string; newRoles: CharacterRole[] } => {
    const from = brandString<ProjectId>(params.from_project);
    if (from === into) {
      throw new ProjectError(
        "invalid_params",
        "Copy from another project; this character is already here.",
      );
    }
    const other = sliceOf(deps.stateOf(from));
    const source = requireCharacter(other, params.character, `Project ${params.from_project}`);
    const slice = sliceOf(state);
    const name = cleanName(params.name ?? source.name);
    if (nameTaken(slice, name)) throw takenError(name, params.name !== undefined);
    if (Object.keys(slice.items).length >= CHAR_LIMITS.characters) {
      throw new ProjectError(
        "invalid_params",
        `A project has at most ${String(CHAR_LIMITS.characters)} characters.`,
      );
    }
    const store = deps.assets();
    for (const asset of sourceAssets(source)) {
      if (!store.has(asset)) {
        throw new ProjectError(
          "unknown_asset",
          `The file of asset ${String(asset)} is no longer in the store, so the character cannot be copied.`,
        );
      }
    }
    const newRoles: CharacterRole[] = [];
    for (const reference of source.references) {
      if (slice.roles.some((role) => role.key === reference.role)) continue;
      if (newRoles.some((role) => role.key === reference.role)) continue;
      const label = other.roles.find((role) => role.key === reference.role)?.label;
      newRoles.push({ key: reference.role, label: label ?? reference.role });
    }
    if (slice.roles.length + newRoles.length > CHAR_LIMITS.roles) {
      throw new ProjectError(
        "invalid_params",
        `The copy needs ${String(newRoles.length)} more reference roles than this project has room for (at most ${String(CHAR_LIMITS.roles)}). Remove roles first.`,
      );
    }
    return { source, name, newRoles };
  };

  const copy: OperationSpec = {
    ...BASE,
    name: CHAR_OPERATIONS.copy,
    label: OPERATION_LABELS.copy,
    description:
      "Copy a character of another project into this one, with its profile, portrait and reference images. Only " +
      "the user does this, in the app; agents have no tool for it.",
    params: {
      from_project: { type: "string", required: true, description: "The other project's ID." },
      character: {
        type: "string",
        required: true,
        description: "The character's ID or name in that project.",
      },
      name: { type: "string", description: "The name of the copy; the source's name by default." },
    },
    inputs: {},
    outputs: [],
    agent: "none",
    summarize: (record) => `copied character ${madeName(record)} from another project`,
    precondition(request, state) {
      planCopy(parseParams(copyParams, request.params), request.project, state);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(copyParams, context.params);
      const record = recordOf(context);
      const { source, name, newRoles } = planCopy(params, context.project, context.state);
      const store = deps.assets();
      // The images are imported as files of this project, not as outputs of the record (like the workflow's graph
      // blob): they do not enter the asset library, and the character is what refers to them. The store is
      // content-addressed, so the same bytes are the same asset.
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
      const references: CharacterReference[] = source.references.map((reference) => ({
        asset: mapped(reference.asset),
        role: reference.role,
        note: reference.note,
      }));
      const character: CharacterItem = {
        id: record.id,
        name,
        summary: source.summary,
        appearance: source.appearance,
        personality: source.personality,
        background: source.background,
        speech_style: source.speech_style,
        voice_hint: source.voice_hint,
        restrictions: source.restrictions,
        prompt_tags: [...source.prompt_tags],
        negative_tags: [...source.negative_tags],
        notes: source.notes,
        portrait: source.portrait === null ? null : mapped(source.portrait),
        references,
        created_at: record.created_at,
        updated_at: record.created_at,
        copied_from: { project: brandString<ProjectId>(params.from_project), character: source.id },
        ...(source.shared_id === undefined ? {} : { shared_id: source.shared_id }),
        ...(source.shared_rev === undefined ? {} : { shared_rev: source.shared_rev }),
      };
      const made: CharMadeReport = { character, new_roles: newRoles };
      return Promise.resolve({ outputs: [], report: { ...made } });
    },
  };

  const list: OperationSpec = {
    ...BASE,
    name: CHAR_OPERATIONS.list,
    label: OPERATION_LABELS.list,
    description:
      "List the project's characters: ID, name, one-line summary, portrait, and the number of reference images by " +
      "role; then the project's reference roles. `query` keeps the characters whose name or summary contains every " +
      "word of it. Read one in full with cs_char_get.",
    params: {
      query: { type: "string", description: "Words to look for in names and summaries." },
    },
    inputs: {},
    outputs: [],
    readOnly: true,
    summarize: () => "listed characters",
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
    name: CHAR_OPERATIONS.get,
    label: OPERATION_LABELS.get,
    description:
      "Read one character in full: the whole profile, the portrait, the prompt tags ready to paste, and the " +
      "reference images by role with asset IDs, file names and notes (at most 30 per role; `more` counts the rest). The profile's prose is for you to read; only " +
      "the tags go into prompts as they are. Leave `character` out when the project has one character.",
    params: { character: CHARACTER_PARAM },
    inputs: {},
    outputs: [],
    readOnly: true,
    summarize: () => "read a character",
    precondition(request, state) {
      requireCharacter(sliceOf(state), parseParams(characterParams, request.params).character);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(characterParams, context.params);
      return Promise.resolve({
        outputs: [],
        report: { ...getReport(context.state, params.character, deps.assets()) },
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

/**
 * @param item - a character.
 * @returns the distinct assets its portrait and references name.
 */
export function sourceAssets(item: CharacterItem): AssetId[] {
  const assets = new Set<AssetId>();
  if (item.portrait !== null) assets.add(item.portrait);
  for (const reference of item.references) assets.add(reference.asset);
  return [...assets];
}
