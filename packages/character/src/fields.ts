/**
 * Cleaning and checking of what a call gives for a character: names, text fields, tag lists, notes and role keys. The
 * functions are pure; a value that breaks a rule is refused with a `ProjectError` (`invalid_params`) whose message says
 * which field and what the rule is. The rules are in `docs/archive/PLAN_2-3e.md` ("데이터").
 *
 * @module @cs/character/fields
 */
import { ProjectError } from "@cs/project";
import {
  CHAR_LIMITS,
  type CharField,
  type CharFieldValue,
  type CharTagField,
  type CharTextField,
} from "./types.ts";

/** The most characters of each text field. */
const TEXT_LIMITS: Record<CharTextField, number> = {
  summary: CHAR_LIMITS.summaryChars,
  appearance: CHAR_LIMITS.proseChars,
  personality: CHAR_LIMITS.proseChars,
  background: CHAR_LIMITS.proseChars,
  speech_style: CHAR_LIMITS.proseChars,
  voice_hint: CHAR_LIMITS.proseChars,
  restrictions: CHAR_LIMITS.proseChars,
  notes: CHAR_LIMITS.notesChars,
};

/** A line break of any kind: CR, LF, VT, FF, NEL, and the Unicode line and paragraph separators. */
const LINE_BREAK = /[\r\n\v\f\u{0085}\u{2028}\u{2029}]/u;

/**
 * @param text - a text.
 * @returns the text in Unicode normal form C, so a name typed in decomposed form (a macOS file name) equals the
 *   composed one. Every check and comparison of this module works on the normalised text.
 */
export function nfc(text: string): string {
  return text.normalize("NFC");
}

/**
 * @param text - a text.
 * @returns its length in characters (code points), which is what the limits count.
 */
export function lengthOf(text: string): number {
  return Array.from(text).length;
}

/**
 * @param text - a text.
 * @param max - the most characters to keep.
 * @returns the text, or its first characters and an ellipsis when it is longer than `max`.
 */
export function ellipsize(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

/**
 * @param field - a field's name, for the message.
 * @param text - a text.
 * @param max - the most characters it may have.
 * @throws ProjectError `invalid_params` when the text is longer.
 */
function checkLength(field: string, text: string, max: number): void {
  if (lengthOf(text) > max) {
    throw new ProjectError(
      "invalid_params",
      `The ${field} is longer than ${String(max)} characters.`,
    );
  }
}

/**
 * @param name - a name as a caller gave it.
 * @returns the name in normal form C, trimmed.
 * @throws ProjectError `invalid_params` when it is empty after trimming, has a line break, or is too long.
 */
export function cleanName(name: string): string {
  const clean = nfc(name).trim();
  if (clean === "") throw new ProjectError("invalid_params", "The name is empty.");
  if (LINE_BREAK.test(clean)) {
    throw new ProjectError("invalid_params", "The name must be one line.");
  }
  checkLength("name", clean, CHAR_LIMITS.nameChars);
  return clean;
}

/**
 * @param name - a character's name.
 * @returns the key names are compared by: normal form C, trimmed and lower-cased.
 */
export function nameKey(name: string): string {
  return nfc(name).trim().toLowerCase();
}

/**
 * @param field - a text field of a profile.
 * @param value - the text as a caller gave it.
 * @returns the text in normal form C, trimmed; empty means the field is not filled in.
 * @throws ProjectError `invalid_params` when it is too long, or, for the summary, has a line break.
 */
export function cleanTextField(field: CharTextField, value: string): string {
  const clean = nfc(value).trim();
  if (field === "summary" && LINE_BREAK.test(clean)) {
    throw new ProjectError("invalid_params", "The summary must be one line.");
  }
  checkLength(field.replace("_", " "), clean, TEXT_LIMITS[field]);
  return clean;
}

/**
 * @param field - a tag-list field of a profile.
 * @param values - the tags as a caller gave them.
 * @returns the tags in order: each in normal form C and trimmed, empty ones and repeats dropped (the first stays; the
 *   match is exact, so case is kept and counts).
 * @throws ProjectError `invalid_params` when a tag has a comma or a line break or is too long, or there are too many.
 */
export function cleanTags(field: CharTagField, values: readonly string[]): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const tag = nfc(value).trim();
    if (tag === "" || seen.has(tag)) continue;
    if (tag.includes(",") || LINE_BREAK.test(tag)) {
      throw new ProjectError(
        "invalid_params",
        `A tag of ${field} has a comma or a line break: ${JSON.stringify(ellipsize(tag, 40))}. Give one tag per list item.`,
      );
    }
    checkLength(`tag of ${field}`, tag, CHAR_LIMITS.tagChars);
    seen.add(tag);
    tags.push(tag);
  }
  if (tags.length > CHAR_LIMITS.tags) {
    throw new ProjectError(
      "invalid_params",
      `${field} has more than ${String(CHAR_LIMITS.tags)} tags.`,
    );
  }
  return tags;
}

/**
 * @param value - a reference note as a caller gave it.
 * @returns the note in normal form C, trimmed; empty means none.
 * @throws ProjectError `invalid_params` when it has a line break or is too long.
 */
export function cleanNote(value: string): string {
  const clean = nfc(value).trim();
  if (LINE_BREAK.test(clean)) {
    throw new ProjectError("invalid_params", "A note must be one line.");
  }
  checkLength("note", clean, CHAR_LIMITS.referenceNoteChars);
  return clean;
}

/**
 * @param text - a role's key or label as a caller gave it.
 * @returns the role key it stands for: normal form C, lower case, runs of white space as `-`, only letters of any
 *   script, digits, `_` and `-` kept, no `-` at either end, at most `CHAR_LIMITS.roleKeyChars` characters. Empty when
 *   nothing is left.
 */
export function cleanRoleKey(text: string): string {
  const dashed = nfc(text).trim().toLowerCase().replace(/\s+/gu, "-");
  const kept = dashed.replace(/[^\p{L}\p{M}\p{Nd}_-]/gu, "").replace(/^-+|-+$/gu, "");
  return Array.from(kept).slice(0, CHAR_LIMITS.roleKeyChars).join("").replace(/-+$/u, "");
}

/**
 * @param text - a role's key or label as a caller gave it.
 * @returns the role key (`cleanRoleKey`).
 * @throws ProjectError `invalid_params` when nothing is left of it.
 */
export function requireRoleKey(text: string): string {
  const key = cleanRoleKey(text);
  if (key === "") {
    throw new ProjectError(
      "invalid_params",
      `${JSON.stringify(ellipsize(nfc(text).trim(), 40))} has no letter or digit to make a role key from.`,
    );
  }
  return key;
}

/**
 * @param text - a role's label as a caller gave it.
 * @returns the label in normal form C, trimmed.
 * @throws ProjectError `invalid_params` when it is empty, has a line break, or is too long.
 */
export function cleanRoleLabel(text: string): string {
  const label = nfc(text).trim();
  if (label === "" || LINE_BREAK.test(label)) {
    throw new ProjectError("invalid_params", "A role label must be one non-empty line.");
  }
  checkLength("role label", label, CHAR_LIMITS.roleLabelChars);
  return label;
}

/**
 * @param field - a profile field.
 * @param value - what a caller gave for it: a string, a tag list, or (for the name) a string.
 * @returns the value cleaned by the field's own rule.
 * @throws ProjectError `invalid_params` for a value of the wrong kind or one that breaks a rule.
 */
export function cleanFieldValue(
  field: Exclude<CharField, "portrait">,
  value: string | readonly string[],
): string | string[] {
  if (field === "prompt_tags" || field === "negative_tags") {
    if (typeof value === "string") {
      throw new ProjectError("invalid_params", `${field} is a list of tags.`);
    }
    return cleanTags(field, value);
  }
  if (typeof value !== "string") {
    throw new ProjectError("invalid_params", `${field} is a text.`);
  }
  return field === "name" ? cleanName(value) : cleanTextField(field, value);
}

/**
 * @param a - a field value.
 * @param b - another field value.
 * @returns whether they are equal: tag lists element by element.
 */
export function sameValue(a: CharFieldValue | undefined, b: CharFieldValue | undefined): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((tag, index) => tag === b[index]);
  }
  return a === b;
}
