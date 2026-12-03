// Type guards for what the preset routes answer (`@cs/preset/types`). The answers arrive as
// `unknown`; the store and the actions keep only what has the shape the view reads.

import type {
  Preset,
  PresetEdit,
  PresetFamilyChoice,
  PresetInfo,
  PresetProposal,
  PresetProposalStatus,
  PresetVersion,
  PresetVersionInfo,
} from "@cs/preset/types";

const STATUSES: readonly PresetProposalStatus[] = [
  "pending",
  "accepted",
  "rejected",
  "failed",
  "auto",
];

/** @returns whether the value is a non-null object. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isOptional<T>(
  value: unknown,
  guard: (item: unknown) => item is T,
): value is T | undefined {
  return value === undefined || guard(value);
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

/** The context tags, which an old record or answer does not have. */
function hasTagFields(value: Record<string, unknown>): boolean {
  return (
    isOptional(value["families"], isStringList) &&
    isOptional(value["roles"], isStringList) &&
    isOptional(value["kinds"], isStringList)
  );
}

/** The fields a preset and its list entry share. */
function hasPresetFields(value: Record<string, unknown>): boolean {
  return (
    isString(value["id"]) &&
    isString(value["name"]) &&
    isString(value["description"]) &&
    isBoolean(value["enabled"]) &&
    isBoolean(value["inline"]) &&
    isBoolean(value["auto_improve"]) &&
    isString(value["rev"]) &&
    isString(value["created_at"]) &&
    isString(value["updated_at"]) &&
    hasTagFields(value)
  );
}

/** @returns whether the value is a preset with its content (`GET /api/cs/preset`). */
export function isPreset(value: unknown): value is Preset {
  return isObject(value) && hasPresetFields(value) && isString(value["content"]);
}

/** @returns whether the value is a list entry (`GET /api/cs/presets`). */
export function isPresetInfo(value: unknown): value is PresetInfo {
  return isObject(value) && hasPresetFields(value) && typeof value["chars"] === "number";
}

/** @returns whether the value is a family the editor offers. */
function isFamilyChoice(value: unknown): value is PresetFamilyChoice {
  return isObject(value) && isString(value["id"]) && isString(value["name"]);
}

/** What the list route answers, read. */
export interface PresetListRead {
  readonly presets: PresetInfo[];
  readonly familyChoices: PresetFamilyChoice[];
}

/**
 * @param value - the answer of `GET /api/cs/presets`: `{presets, family_choices}`, or the bare list of an older host.
 * @returns the entries and the families, or null when the answer is neither.
 */
export function readPresetList(value: unknown): PresetListRead | null {
  if (Array.isArray(value)) return { presets: value.filter(isPresetInfo), familyChoices: [] };
  if (!isObject(value)) return null;
  const presets = listOf(value["presets"], isPresetInfo);
  if (presets === null) return null;
  return { presets, familyChoices: listOf(value["family_choices"], isFamilyChoice) ?? [] };
}

/** What the templates route made and skipped, by name. */
export interface TemplatesRead {
  readonly created: readonly string[];
  readonly skipped: readonly string[];
}

/**
 * @param value - the answer of `POST /api/cs/preset/templates`: `{presets, created, skipped}`, or the bare list of the
 *   presets made by an older host.
 * @returns the names made and skipped, or null when the answer is neither.
 */
export function readTemplates(value: unknown): TemplatesRead | null {
  if (Array.isArray(value))
    return { created: value.filter(isPresetInfo).map((preset) => preset.name), skipped: [] };
  if (!isObject(value)) return null;
  const { created, skipped } = value;
  if (!isStringList(created) || !isStringList(skipped)) return null;
  return { created, skipped };
}

/** @returns whether the value is one exact-match edit. */
export function isEdit(value: unknown): value is PresetEdit {
  return isObject(value) && isString(value["old_text"]) && isString(value["new_text"]);
}

function isEditList(value: unknown): value is PresetEdit[] {
  return Array.isArray(value) && value.every(isEdit);
}

function isStatus(value: unknown): value is PresetProposalStatus {
  return STATUSES.some((status) => status === value);
}

/** @returns whether the value is a proposal (`GET /api/cs/preset/proposals`). */
export function isProposal(value: unknown): value is PresetProposal {
  if (!isObject(value)) return false;
  const action = value["action"];
  return (
    isString(value["id"]) &&
    (action === "create" || action === "update") &&
    isNullableString(value["preset"]) &&
    isString(value["preset_name"]) &&
    isNullableString(value["session"]) &&
    isNullableString(value["turn"]) &&
    isString(value["note"]) &&
    isOptional(value["edits"], isEditList) &&
    isOptional(value["content"], isString) &&
    isOptional(value["name"], isString) &&
    isOptional(value["description"], isString) &&
    isOptional(value["inline"], isBoolean) &&
    hasTagFields(value) &&
    isStatus(value["status"]) &&
    isOptional(value["error"], isString) &&
    isString(value["created_at"]) &&
    isOptional(value["decided_at"], isString)
  );
}

/** @returns whether the value is a version without its content (`GET /api/cs/preset/versions?id=`). */
export function isVersionInfo(value: unknown): value is PresetVersionInfo {
  return (
    isObject(value) &&
    isString(value["preset"]) &&
    typeof value["seq"] === "number" &&
    isString(value["name"]) &&
    isString(value["source"]) &&
    typeof value["chars"] === "number" &&
    isString(value["created_at"])
  );
}

/** @returns whether the value is a version with its content (`…/versions?id=&seq=`). */
export function isVersion(value: unknown): value is PresetVersion {
  return (
    isObject(value) &&
    isString(value["preset"]) &&
    typeof value["seq"] === "number" &&
    isString(value["name"]) &&
    isString(value["content"]) &&
    isString(value["source"]) &&
    isString(value["created_at"])
  );
}

/** What a preset tool's result carries as presentation meta (`presentationMeta` in `@cs/preset`). */
export interface PresetToolMeta {
  /** The id of the proposal the call stored. */
  readonly proposal: string;
  /** Whether it waits for the user or was applied under auto-improve. */
  readonly status: "proposed" | "applied";
  /** The preset it is about (the new preset's id for an applied create). */
  readonly preset: string;
}

/**
 * @param meta - a tool result's `meta`, as the session log keeps it.
 * @returns the preset tool meta, or null when the value has another shape.
 */
export function readPresetMeta(meta: unknown): PresetToolMeta | null {
  if (!isObject(meta)) return null;
  const { proposal, status, preset } = meta;
  if (!isString(proposal) || proposal === "" || !isString(preset)) return null;
  if (status !== "proposed" && status !== "applied") return null;
  return { proposal, status, preset };
}

/**
 * @param value - an answer.
 * @param guard - the shape of one entry.
 * @returns the entries that have the shape, or null when the answer is not a list.
 */
export function listOf<T>(value: unknown, guard: (item: unknown) => item is T): T[] | null {
  return Array.isArray(value) ? value.filter(guard) : null;
}

/**
 * @param failure - what a view API call rejected with.
 * @returns the refusal's code (`ApiFailure.code`), or null for another failure.
 */
export function failureCode(failure: unknown): string | null {
  if (!(failure instanceof Error)) return null;
  const code: unknown = Reflect.get(failure, "code");
  return typeof code === "string" ? code : null;
}
