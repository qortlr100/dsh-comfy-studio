/**
 * How a character is described to the agent when the user points at it in a chat message (the `character` mention
 * kind): its ID and name, a one-line summary, the generation tags, the restrictions and the appearance (cut), how many
 * reference images each role has, and the tool that reads the whole profile.
 *
 * @module @cs/character/mention
 */
import type { ProjectState } from "@cs/project/types";
import { ellipsize } from "./fields.ts";
import { sliceOf } from "./read.ts";

/** The mention kind. */
export const CHARACTER_MENTION_KIND = "character";

/** The most characters of the restrictions and of the appearance. */
const PROSE_CHARS = 400;

/** The most characters of the summary and of a tag list. */
const SUMMARY_CHARS = 200;
const TAGS_CHARS = 300;

/**
 * @param state - a project's state.
 * @param id - a character's ID.
 * @returns the description for the agent: lines of English text, the first being `character <id>: "<name>"`; null when
 *   the project has no character with that ID.
 */
export function describeCharacter(state: ProjectState, id: string): string | null {
  const { items } = sliceOf(state);
  if (!Object.hasOwn(items, id)) return null;
  const item = items[id];
  if (item === undefined) return null;
  const lines = [`character ${id}: ${JSON.stringify(item.name)}`];
  if (item.summary !== "") lines.push(`Summary: ${ellipsize(item.summary, SUMMARY_CHARS)}`);
  if (item.prompt_tags.length > 0)
    lines.push(`Prompt tags: ${ellipsize(item.prompt_tags.join(", "), TAGS_CHARS)}`);
  if (item.negative_tags.length > 0)
    lines.push(`Negative tags: ${ellipsize(item.negative_tags.join(", "), TAGS_CHARS)}`);
  if (item.restrictions !== "")
    lines.push(`Restrictions: ${ellipsize(item.restrictions, PROSE_CHARS)}`);
  if (item.appearance !== "") lines.push(`Appearance: ${ellipsize(item.appearance, PROSE_CHARS)}`);
  if (item.voice_hint !== "") lines.push(`Voice hint: ${ellipsize(item.voice_hint, PROSE_CHARS)}`);
  const counts = new Map<string, number>();
  for (const reference of item.references)
    counts.set(reference.role, (counts.get(reference.role) ?? 0) + 1);
  lines.push(
    counts.size === 0
      ? "Reference images: none."
      : `Reference images by role: ${[...counts].map(([role, count]) => `${role} ${String(count)}`).join(", ")}.`,
  );
  lines.push(item.portrait === null ? "No portrait." : `Portrait: asset ${item.portrait}.`);
  lines.push("Read the whole profile with cs_char_get before writing or drawing this character.");
  return lines.join("\n");
}
