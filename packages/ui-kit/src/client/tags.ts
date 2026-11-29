// The list rules of TagInput: what a tag looks like, and when a new one is accepted. Pure, so it
// is unit tested; the part only draws it.

/**
 * Clean the text of one tag.
 * @param text - what the user typed or pasted.
 * @returns the text without commas, trimmed, with inner whitespace collapsed to one space.
 */
export function normalizeTag(text: string): string {
  return text.replaceAll(",", " ").replace(/\s+/g, " ").trim();
}

/**
 * Add a tag to a list.
 * @param list - the tags now.
 * @param text - the new tag's text, normalized here.
 * @param max - the most tags the list may hold; no limit when omitted.
 * @returns a new list with the tag at the end; a copy of `list` when the text is empty, the
 *   tag is already there (ignoring case), or the list is full.
 */
export function addTag(list: readonly string[], text: string, max?: number): string[] {
  const tag = normalizeTag(text);
  if (tag === "") return [...list];
  if (max !== undefined && list.length >= max) return [...list];
  const key = tag.toLowerCase();
  if (list.some((existing) => existing.toLowerCase() === key)) return [...list];
  return [...list, tag];
}

/**
 * Take a tag out of a list.
 * @param list - the tags now.
 * @param tag - the tag to take out, matched ignoring case.
 * @returns a new list without it.
 */
export function removeTag(list: readonly string[], tag: string): string[] {
  const key = tag.toLowerCase();
  return list.filter((existing) => existing.toLowerCase() !== key);
}
