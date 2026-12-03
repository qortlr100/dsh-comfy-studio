/**
 * The cleaning of a preset's context tags (`families`, `roles`, `kinds`): each field is trimmed, de-duplicated (first
 * occurrence wins) and checked against what it may hold. The family IDs are those of `@cs/comfy/model-families`, the
 * one place that knows them. A refusal names the allowed values.
 *
 * @module @cs/preset/context
 */
import { familyById, MODEL_FAMILIES } from "@cs/comfy/model-families";
import {
  PRESET_CONTEXT_LIMITS,
  PRESET_KINDS,
  PRESET_ROLES,
  type PresetContext,
  type PresetFamilyChoice,
  type PresetKind,
  type PresetRole,
} from "./types.ts";

/** A refusal of a context tag; the store turns it into a `PresetError` `invalid_params`. */
export class ContextError extends Error {
  /** @param message - the sentence. */
  constructor(message: string) {
    super(message);
    this.name = "ContextError";
  }
}

/** @returns the families a preset may be tagged with, in the library's order. */
export function familyChoices(): PresetFamilyChoice[] {
  return MODEL_FAMILIES.map((family) => ({ id: family.id, name: family.name }));
}

/**
 * @param values - the values as given.
 * @param field - the field's name, for the message.
 * @returns the trimmed values without duplicates, in order. @throws ContextError past the limit.
 */
function distinct(values: readonly string[], field: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const value = raw.trim();
    if (value === "" || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  if (out.length > PRESET_CONTEXT_LIMITS.perField)
    throw new ContextError(
      `The ${field} list has ${String(out.length)} values; the most is ${String(PRESET_CONTEXT_LIMITS.perField)}.`,
    );
  return out;
}

/**
 * @param values - the family IDs as given.
 * @returns the cleaned IDs. @throws ContextError for an unknown family or too many.
 */
export function cleanFamilies(values: readonly string[]): string[] {
  const out = distinct(values, "families");
  for (const id of out) {
    if (familyById(id) === undefined)
      throw new ContextError(
        `Unknown model family "${id}". Use one of: ${MODEL_FAMILIES.map((family) => family.id).join(", ")}.`,
      );
  }
  return out;
}

/**
 * @param values - the roles as given.
 * @returns the cleaned roles. @throws ContextError for an unknown role or too many.
 */
export function cleanRoles(values: readonly string[]): PresetRole[] {
  return distinct(values, "roles").map((value) => {
    const role = PRESET_ROLES.find((candidate) => candidate === value);
    if (role === undefined)
      throw new ContextError(`Unknown role "${value}". Use one of: ${PRESET_ROLES.join(", ")}.`);
    return role;
  });
}

/**
 * @param values - the kinds as given.
 * @returns the cleaned kinds. @throws ContextError for an unknown kind or too many.
 */
export function cleanKinds(values: readonly string[]): PresetKind[] {
  return distinct(values, "kinds").map((value) => {
    const kind = PRESET_KINDS.find((candidate) => candidate === value);
    if (kind === undefined)
      throw new ContextError(`Unknown kind "${value}". Use one of: ${PRESET_KINDS.join(", ")}.`);
    return kind;
  });
}

/**
 * The fields a request or a tool call gives, cleaned; a field that is not given is not in the result, and a field
 * given empty is in it as an empty list (an update removes the field).
 * @param input - the given lists.
 * @returns the cleaned lists. @throws ContextError.
 */
export function cleanContext(input: {
  families?: readonly string[] | undefined;
  roles?: readonly string[] | undefined;
  kinds?: readonly string[] | undefined;
}): { families?: string[]; roles?: PresetRole[]; kinds?: PresetKind[] } {
  return {
    ...(input.families === undefined ? {} : { families: cleanFamilies(input.families) }),
    ...(input.roles === undefined ? {} : { roles: cleanRoles(input.roles) }),
    ...(input.kinds === undefined ? {} : { kinds: cleanKinds(input.kinds) }),
  };
}

/**
 * Apply cleaned lists to a record's tags: an empty list removes the field.
 * @param base - the current tags.
 * @param change - the cleaned lists to apply.
 * @returns the new tags, with only the fields that are not empty.
 */
export function mergeContext(
  base: PresetContext,
  change: { families?: string[]; roles?: PresetRole[]; kinds?: PresetKind[] },
): PresetContext {
  const families = change.families ?? base.families;
  const roles = change.roles ?? base.roles;
  const kinds = change.kinds ?? base.kinds;
  return {
    ...(families === undefined || families.length === 0 ? {} : { families }),
    ...(roles === undefined || roles.length === 0 ? {} : { roles }),
    ...(kinds === undefined || kinds.length === 0 ? {} : { kinds }),
  };
}

/** @returns whether two optional lists hold the same values in the same order. */
function same(x: readonly string[] | undefined, y: readonly string[] | undefined): boolean {
  return (
    (x ?? []).length === (y ?? []).length && (x ?? []).every((value, index) => value === y?.[index])
  );
}

/**
 * @param a - tags.
 * @param b - tags.
 * @returns whether both hold the same values in each field (order counts).
 */
export function sameContext(a: PresetContext, b: PresetContext): boolean {
  return same(a.families, b.families) && same(a.roles, b.roles) && same(a.kinds, b.kinds);
}
