/**
 * How a location is described to the agent when mentioned in chat (`cs:location/<id>`): ID, name, summary,
 * tags, restrictions, space, lighting, reference counts by role, portrait, and the read tool `cs_loc_get`.
 *
 * @module @cs/location/mention
 */
import type { ProjectState } from "@cs/project/types";
import { ellipsize } from "./fields.ts";
import { sliceOf } from "./read.ts";

/** The mention kind. */
export const LOCATION_MENTION_KIND = "location";

const PROSE_CHARS = 400;
const SUMMARY_CHARS = 200;
const TAGS_CHARS = 300;

/**
 * @param state - a project's state.
 * @param id - a location's ID.
 * @returns the English description for the agent, or null when missing.
 */
export function describeLocation(state: ProjectState, id: string): string | null {
  const { items } = sliceOf(state);
  if (!Object.hasOwn(items, id)) return null;
  const item = items[id];
  if (item === undefined) return null;
  const lines = [`location ${id}: ${JSON.stringify(item.name)}`];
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
  if (item.space !== "") lines.push(`Space: ${ellipsize(item.space, PROSE_CHARS)}`);
  if (item.lighting !== "") lines.push(`Lighting: ${ellipsize(item.lighting, PROSE_CHARS)}`);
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
  lines.push("Read the whole profile with cs_loc_get before writing or drawing this location.");
  return lines.join("\n");
}
