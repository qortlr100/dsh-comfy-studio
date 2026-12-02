/**
 * How a style is described to the agent when mentioned in chat (`cs:style/<id>`): ID, name, summary, tags,
 * restrictions, visual style, color palette, reference counts by role, portrait, and the read tool `cs_style_get`.
 *
 * @module @cs/style/mention
 */
import type { ProjectState } from "@cs/project/types";
import { ellipsize } from "./fields.ts";
import { sliceOf } from "./read.ts";

/** The mention kind. */
export const STYLE_MENTION_KIND = "style";

const PROSE_CHARS = 400;
const SUMMARY_CHARS = 200;
const TAGS_CHARS = 300;

/**
 * @param state - a project's state.
 * @param id - a style's ID.
 * @returns the English description for the agent, or null when missing.
 */
export function describeStyle(state: ProjectState, id: string): string | null {
  const { items } = sliceOf(state);
  if (!Object.hasOwn(items, id)) return null;
  const item = items[id];
  if (item === undefined) return null;
  const lines = [`style ${id}: ${JSON.stringify(item.name)}`];
  if (item.summary !== "") lines.push(`Summary: ${ellipsize(item.summary, SUMMARY_CHARS)}`);
  if (item.prompt_tags.length > 0) {
    lines.push(`Prompt tags: ${ellipsize(item.prompt_tags.join(", "), TAGS_CHARS)}`);
  }
  if (item.negative_tags.length > 0) {
    lines.push(`Negative tags: ${ellipsize(item.negative_tags.join(", "), TAGS_CHARS)}`);
  }
  if (item.restrictions !== "") {
    lines.push(`Restrictions: ${ellipsize(item.restrictions, PROSE_CHARS)}`);
  }
  if (item.visual_style !== "") {
    lines.push(`Visual style: ${ellipsize(item.visual_style, PROSE_CHARS)}`);
  }
  if (item.color_palette !== "") {
    lines.push(`Color palette: ${ellipsize(item.color_palette, PROSE_CHARS)}`);
  }
  const counts = new Map<string, number>();
  for (const reference of item.references) {
    counts.set(reference.role, (counts.get(reference.role) ?? 0) + 1);
  }
  lines.push(
    counts.size === 0
      ? "Reference images: none."
      : `Reference images by role: ${[...counts].map(([role, count]) => `${role} ${String(count)}`).join(", ")}.`,
  );
  lines.push(item.portrait === null ? "No portrait." : `Portrait: asset ${item.portrait}.`);
  lines.push(
    "Read the whole profile with cs_style_get before writing or generating with this style.",
  );
  return lines.join("\n");
}
