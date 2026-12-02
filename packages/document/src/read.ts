/**
 * Finding a document and the answers of the read operations (`doc.list`, `doc.read`), as pure functions of the project
 * state and of the text of a document. The report types are in `types.ts`; the design is `docs/archive/PLAN_2-3g.md`.
 *
 * @module @cs/document/read
 */
import { ProjectError } from "@cs/project";
import type { ProjectState, RecordId } from "@cs/project/types";
import { emptySlice, latestBodyRecord, newestFirst } from "./reducer.ts";
import {
  DOC_LIMITS,
  type DocItem,
  type DocListEntry,
  type DocListReport,
  type DocReadReport,
  type DocSlice,
} from "./types.ts";

/** The most documents a refusal lists. */
const NAMES_SHOWN = 20;

/**
 * @param state - a project's state.
 * @returns the `doc` slice; the empty one while the component has written nothing.
 */
export function sliceOf(state: ProjectState): DocSlice {
  return state.components.doc ?? emptySlice();
}

/**
 * @param name - a document's name or a name a call gave.
 * @returns the key names are compared by: trimmed, lower case.
 */
function nameKey(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * @param slice - the documents.
 * @param ref - a document's ID, or its name (the whole name, trimmed, any case).
 * @returns the documents it names: the one with that ID (an own key only, so `constructor` finds nothing), or else the
 *   ones with that name.
 */
export function matchDocuments(slice: DocSlice, ref: string): DocItem[] {
  const text = ref.trim();
  const byId = Object.entries(slice.items).find(([id]) => id === text);
  if (byId !== undefined) return [byId[1]];
  const key = nameKey(text);
  return newestFirst(slice).filter((item) => nameKey(item.name) === key);
}

/**
 * @param slice - the documents.
 * @param ref - an ID or name.
 * @returns the document when exactly one is named; undefined for none or for several.
 */
export function findDocument(slice: DocSlice, ref: string): DocItem | undefined {
  const matches = matchDocuments(slice, ref);
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * @param slice - the documents.
 * @param ref - the ID or name a call gave.
 * @returns the document.
 * @throws ProjectError `invalid_params` when no document or several have the name; the refusal tells the caller what to
 *   do next.
 */
export function requireDocument(slice: DocSlice, ref: string): DocItem {
  const matches = matchDocuments(slice, ref);
  const [only] = matches;
  if (matches.length === 1 && only !== undefined) return only;
  if (matches.length === 0) {
    throw new ProjectError(
      "invalid_params",
      `This project has no document ${JSON.stringify(ref.trim())}. Call cs_doc_list to see the documents and their IDs.`,
    );
  }
  const shown = matches
    .slice(0, NAMES_SHOWN)
    .map((item) => `${item.id} (${JSON.stringify(item.name)})`);
  throw new ProjectError(
    "invalid_params",
    `${String(matches.length)} documents are named ${JSON.stringify(ref.trim())}; use the ID of one of them: ${shown.join(", ")}.`,
  );
}

/**
 * @param item - a document.
 * @param slice - the document slice (optional, to look up the latest body revision record).
 * @param staleMap - `proj.stale` map from record ID to superseding record ID.
 * @returns its line in a list.
 */
export function entryOf(
  item: DocItem,
  slice?: DocSlice,
  staleMap: Readonly<Record<string, RecordId>> = {},
): DocListEntry {
  const bodyRecord = slice === undefined ? item.id : latestBodyRecord(slice, item.id);
  const staleBy = Object.hasOwn(staleMap, bodyRecord) ? staleMap[bodyRecord] : undefined;
  return {
    id: item.id,
    name: item.name,
    kind: item.kind,
    chars: item.chars,
    url: item.url,
    updated_at: item.updated_at,
    versions: item.versions.length,
    ...(staleBy === undefined
      ? {}
      : { stale: true as const, stale_record: bodyRecord, stale_by: staleBy }),
  };
}

/**
 * @param slice - the documents.
 * @param query - words to look for, if any.
 * @param staleMap - `proj.stale` map to annotate and optionally filter stale documents.
 * @param onlyStale - when set, keeps only stale (`true`) or fresh (`false`) documents.
 * @returns the documents whose name contains every word (any case), the most recently updated first, at most
 *   `DOC_LIMITS.listItems`.
 */
export function listReport(
  slice: DocSlice,
  query?: string,
  staleMap: Readonly<Record<string, RecordId>> = {},
  onlyStale?: boolean,
): DocListReport {
  const words = (query ?? "")
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
  const matching = newestFirst(slice)
    .filter((item) => {
      const name = item.name.toLowerCase();
      return words.every((word) => name.includes(word));
    })
    .map((item) => entryOf(item, slice, staleMap))
    .filter((entry) => onlyStale === undefined || (entry.stale === true) === onlyStale);
  const shown = matching.slice(0, DOC_LIMITS.listItems);
  return { documents: shown, more: matching.length - shown.length };
}

/**
 * @param text - a text.
 * @param offset - where to start, in UTF-16 code units.
 * @returns where the part that starts at `offset` ends: at most `readChars` further, and never between the two halves
 *   of a surrogate pair.
 */
function partEnd(text: string, offset: number): number {
  let end = Math.min(text.length, offset + DOC_LIMITS.readChars);
  if (end < text.length && end > offset + 1) {
    const before = text.charCodeAt(end - 1);
    const after = text.charCodeAt(end);
    if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) end -= 1;
  }
  return end;
}

/**
 * @param item - a document.
 * @param text - its whole text (null for a link).
 * @param offset - where to start, from 0.
 * @returns the part of the text from `offset`, and where the next part starts. An offset at or past the end answers an
 *   empty text. An offset between the two halves of a surrogate pair starts one unit later, and the answer's `offset`
 *   says so.
 */
export function readReport(
  item: DocItem,
  text: string | null,
  offset: number,
  staleInfo?: { record: RecordId; by: RecordId },
): DocReadReport {
  const whole = text ?? "";
  let start = Math.min(offset, whole.length);
  let given = offset;
  if (start > 0 && start < whole.length) {
    const before = whole.charCodeAt(start - 1);
    const at = whole.charCodeAt(start);
    if (before >= 0xd800 && before <= 0xdbff && at >= 0xdc00 && at <= 0xdfff) {
      start += 1;
      given += 1;
    }
  }
  const end = partEnd(whole, start);
  return {
    id: item.id,
    name: item.name,
    kind: item.kind,
    url: item.url,
    chars: item.kind === "link" ? 0 : whole.length,
    offset: given,
    text: whole.slice(start, end),
    next_offset: end < whole.length ? end : null,
    updated_at: item.updated_at,
    ...(staleInfo === undefined
      ? {}
      : { stale: true as const, stale_record: staleInfo.record, stale_by: staleInfo.by }),
  };
}
