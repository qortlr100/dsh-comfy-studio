/**
 * How a document is described to the agent when the user points at it in a chat message (the `document` mention
 * kind): its ID, name and kind, the start of its text (a link: its address), and the tool that reads the rest.
 *
 * @module @cs/document/mention
 */
import type { ProjectState } from "@cs/project/types";
import { sliceOf } from "./read.ts";
import type { DocItem } from "./types.ts";

/** The mention kind. */
export const DOCUMENT_MENTION_KIND = "document";

/** The most characters of a text a description carries (UTF-16 code units, like `cs_doc_read`'s offsets). */
export const MENTION_TEXT_CHARS = 1500;

/**
 * @param state - a project's state.
 * @param id - a document's ID.
 * @param readText - reads the whole text of a document: null for a text that cannot be read.
 * @returns the description for the agent: lines of English text, the first being `document <id>: "<name>"`; null when
 *   the project has no document with that ID.
 */
export function describeDocument(
  state: ProjectState,
  id: string,
  readText: (item: DocItem) => string | null,
): string | null {
  const { items } = sliceOf(state);
  if (!Object.hasOwn(items, id)) return null;
  const item = items[id];
  if (item === undefined) return null;
  const lines = [`document ${id}: ${JSON.stringify(item.name)}`, `Kind: ${item.kind}.`];
  if (item.kind === "link") {
    lines.push(`Address: ${item.url ?? "none"}`);
    lines.push("Read it with cs_doc_read.");
    return lines.join("\n");
  }
  const text = readText(item);
  if (text === null) {
    lines.push(`${String(item.chars)} characters; the text could not be read.`);
    lines.push("Try cs_doc_read.");
    return lines.join("\n");
  }
  let end = Math.min(text.length, MENTION_TEXT_CHARS);
  // Never end between the two halves of a surrogate pair: the next offset would start inside it.
  if (end < text.length) {
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  }
  if (end >= text.length) {
    lines.push(`Text (${String(text.length)} characters):`, text);
    lines.push("That is the whole text; cs_doc_read reads it again.");
  } else {
    lines.push(
      `Text (first ${String(end)} of ${String(text.length)} characters):`,
      text.slice(0, end),
    );
    lines.push(`Read the rest with cs_doc_read (offset ${String(end)}).`);
  }
  return lines.join("\n");
}
