/**
 * Text a place to run gave (node and class names, model file names, metadata, failure messages) is data: before it
 * goes into an answer the agent or a view reads, it is put on one line and cut short, so that it cannot start lines of
 * its own in what the agent reads. The design is `docs/archive/PLAN_4-4.md`.
 *
 * @module @cs/workflow/server-text
 */

/** The longest piece of a server's text (a name, a file, a category) put into an answer. */
export const NAME_CHARS = 200;

/** Control characters (line breaks among them) and the Unicode line and paragraph separators, in runs. */
const BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;

/**
 * A piece of a server's text as one bounded piece of a line: control characters and line separators become spaces,
 * and the text is cut to `max` characters (code points), the last of them an ellipsis.
 * @param text - the text.
 * @param max - the most characters to keep; at least 2.
 * @returns the text on one line.
 */
export function inline(text: string, max = NAME_CHARS): string {
  const flat = text.replace(BREAKS, " ").trim();
  const chars = Array.from(flat);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : flat;
}
