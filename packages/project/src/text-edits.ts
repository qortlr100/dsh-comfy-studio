/**
 * Exact-match text edits: the way an agent changes part of a long text (a project document, a preset) without sending
 * the whole text again. Each edit names a passage of the text as it is now and what replaces it. The edits are applied
 * to the current text, not to the text the agent read earlier, so a change the user made in between survives as long
 * as the named passages are still there.
 *
 * Pure: no project, no storage. Shared by the components whose operations take such edits.
 *
 * @module @cs/project/text-edits
 */

/** One edit: replace the only occurrence of `old_text` with `new_text` (empty to delete the passage). */
export interface TextEdit {
  old_text: string;
  new_text: string;
}

/** Why a list of edits does not apply; the message is one sentence an agent can act on. */
export class TextEditError extends Error {
  /** The index of the edit that does not apply, from 0. */
  readonly index: number;
  /** `empty`: the edit names no text; `not_found`: its text is not there; `ambiguous`: it is there more than once. */
  readonly reason: "empty" | "not_found" | "ambiguous";

  /**
   * @param index - the index of the edit, from 0.
   * @param reason - why it does not apply.
   * @param message - the sentence.
   */
  constructor(index: number, reason: TextEditError["reason"], message: string) {
    super(message);
    this.name = "TextEditError";
    this.index = index;
    this.reason = reason;
  }
}

/**
 * @param text - a text.
 * @param part - a non-empty passage.
 * @returns how often the passage occurs in the text, counting overlapping occurrences; at most 2 (the caller only
 *   asks whether it is exactly one).
 */
function occurrences(text: string, part: string): number {
  const first = text.indexOf(part);
  if (first === -1) return 0;
  return text.indexOf(part, first + 1) === -1 ? 1 : 2;
}

/**
 * Apply edits in order; each sees the text the edits before it made. All apply or none does.
 * @param text - the current text.
 * @param edits - the edits.
 * @returns the edited text.
 * @throws TextEditError for the first edit whose `old_text` is empty, is not in the text, or is there more than once.
 */
export function applyTextEdits(text: string, edits: readonly TextEdit[]): string {
  let current = text;
  for (const [index, edit] of edits.entries()) {
    const label = `Edit ${String(index + 1)}`;
    if (edit.old_text === "") {
      throw new TextEditError(index, "empty", `${label}: old_text is empty.`);
    }
    const count = occurrences(current, edit.old_text);
    if (count === 0) {
      throw new TextEditError(
        index,
        "not_found",
        `${label}: old_text is not in the text as it is now. Read the text again and copy the passage exactly.`,
      );
    }
    if (count > 1) {
      throw new TextEditError(
        index,
        "ambiguous",
        `${label}: old_text occurs more than once. Include more of the surrounding text so that it names one place.`,
      );
    }
    const at = current.indexOf(edit.old_text);
    current = current.slice(0, at) + edit.new_text + current.slice(at + edit.old_text.length);
  }
  return current;
}
