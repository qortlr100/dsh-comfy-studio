/**
 * Cleaning and checking of what a call gives for a style: names, text fields, tag lists, notes and role keys. The
 * functions are pure; a value that breaks a rule is refused with a `ProjectError` (`invalid_params`) whose message says
 * which field and what the rule is.
 *
 * @module @cs/style/fields
 */
import { ProjectError } from "@cs/project";
import {
  STYLE_LIMITS,
  type StyleField,
  type StyleFieldValue,
  type StyleTagField,
  type StyleTextField,
} from "./types.ts";

/** The most characters of each text field. */
const TEXT_LIMITS: Record<StyleTextField, number> = {
  summary: STYLE_LIMITS.summaryChars,
  visual_style: STYLE_LIMITS.proseChars,
  color_palette: STYLE_LIMITS.proseChars,
  camera_lens: STYLE_LIMITS.proseChars,
  texture_grain: STYLE_LIMITS.proseChars,
  lighting_mood: STYLE_LIMITS.proseChars,
  restrictions: STYLE_LIMITS.proseChars,
  notes: STYLE_LIMITS.notesChars,
};

/** A line break of any kind: CR, LF, VT, FF, NEL, and the Unicode line and paragraph separators. */
const LINE_BREAK = /[\r\n\v\f\u{0085}\u{2028}\u{2029}]/u;

/**
 * @param text - a text.
 * @returns the text in Unicode normal form C.
 */
export function nfc(text: string): string {
  return text.normalize("NFC");
}

/**
 * @param text - a text.
 * @returns its length in characters (code points).
 */
export function lengthOf(text: string): number {
  return Array.from(text).length;
}

/**
 * @param text - a text.
 * @param max - the most characters to keep.
 * @returns the text, or its first characters and an ellipsis when longer than `max`.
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
 * @throws ProjectError `invalid_params` when empty, multi-line, or too long.
 */
export function cleanName(name: string): string {
  const clean = nfc(name).trim();
  if (clean === "") throw new ProjectError("invalid_params", "The name is empty.");
  if (LINE_BREAK.test(clean)) {
    throw new ProjectError("invalid_params", "The name must be one line.");
  }
  checkLength("name", clean, STYLE_LIMITS.nameChars);
  return clean;
}

/**
 * @param name - a style's name.
 * @returns comparison key: normal form C, trimmed and lower-cased.
 */
export function nameKey(name: string): string {
  return nfc(name).trim().toLowerCase();
}

/**
 * @param field - a text field of a profile.
 * @param value - the text as a caller gave it.
 * @returns trimmed NFC text; empty means unset.
 * @throws ProjectError `invalid_params` when too long or when `summary` contains a line break.
 */
export function cleanTextField(field: StyleTextField, value: string): string {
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
 * @returns trimmed, deduplicated NFC tags in order.
 * @throws ProjectError `invalid_params` on commas, line breaks, overly long tags, or too many tags.
 */
export function cleanTags(field: StyleTagField, values: readonly string[]): string[] {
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
    checkLength(`tag of ${field}`, tag, STYLE_LIMITS.tagChars);
    seen.add(tag);
    tags.push(tag);
  }
  if (tags.length > STYLE_LIMITS.tags) {
    throw new ProjectError(
      "invalid_params",
      `${field} has more than ${String(STYLE_LIMITS.tags)} tags.`,
    );
  }
  return tags;
}

/**
 * @param value - a reference note.
 * @returns trimmed one-line NFC text.
 * @throws ProjectError `invalid_params` on line break or over length limit.
 */
export function cleanNote(value: string): string {
  const clean = nfc(value).trim();
  if (LINE_BREAK.test(clean)) {
    throw new ProjectError("invalid_params", "A note must be one line.");
  }
  checkLength("note", clean, STYLE_LIMITS.referenceNoteChars);
  return clean;
}

/**
 * @param text - a role key or label.
 * @returns normalized role key, or empty string when nothing usable remains.
 */
export function cleanRoleKey(text: string): string {
  const dashed = nfc(text).trim().toLowerCase().replace(/\s+/gu, "-");
  const kept = dashed.replace(/[^\p{L}\p{M}\p{Nd}_-]/gu, "").replace(/^-+|-+$/gu, "");
  return Array.from(kept).slice(0, STYLE_LIMITS.roleKeyChars).join("").replace(/-+$/u, "");
}

/**
 * @param text - a role key or label.
 * @returns the cleaned role key.
 * @throws ProjectError `invalid_params` when empty after cleaning.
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
 * @param text - a role label.
 * @returns trimmed one-line NFC label.
 * @throws ProjectError `invalid_params` when empty, multi-line, or too long.
 */
export function cleanRoleLabel(text: string): string {
  const label = nfc(text).trim();
  if (label === "" || LINE_BREAK.test(label)) {
    throw new ProjectError("invalid_params", "A role label must be one non-empty line.");
  }
  checkLength("role label", label, STYLE_LIMITS.roleLabelChars);
  return label;
}

/**
 * @param field - a profile field.
 * @param value - caller value.
 * @returns normalized string or string list.
 * @throws ProjectError `invalid_params` when type or value breaks field rules.
 */
export function cleanFieldValue(
  field: Exclude<StyleField, "portrait">,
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
 * @returns whether they are equal element by element.
 */
export function sameValue(a: StyleFieldValue | undefined, b: StyleFieldValue | undefined): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((tag, index) => tag === b[index]);
  }
  return a === b;
}
