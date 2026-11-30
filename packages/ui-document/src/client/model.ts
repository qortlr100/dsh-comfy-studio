// The document view's reading of the project state and its checks of what the user typed: pure
// functions, no React, no fetch. The checks repeat the rules the operations apply
// (packages/document/src/text.ts) so the user sees the reason beside the field.
// Spec: docs/archive/PLAN_3-6.md "프로젝트 문서".

import type { WireState } from "@cs/api/wire";
import { DOC_LIMITS } from "@cs/document/types";
import type { DocSlice } from "@cs/document/types";
import type { AheadSave, DocEntry, Draft, SaveResult } from "./contract.ts";
import { strings } from "./strings.ts";

/** A line break: CR, LF, or a Unicode line or paragraph separator. */
const LINE_BREAK = /[\r\n]|\p{Zl}|\p{Zp}/u;

/** Control characters and the Unicode bidirectional controls. */
const HIDDEN_CONTROL = /[\p{Cc}\p{Bidi_Control}]/u;

/**
 * @param url - an address.
 * @returns the address when it is an http or https address a page may link to; null otherwise.
 */
export function safeHttpUrl(url: string | null): string | null {
  if (url === null) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * @param a - a string.
 * @param b - a string.
 * @returns the code-unit order of the two, as a sort comparison.
 */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * @param value - something read from the state.
 * @returns whether it has the outline of the `doc` slice (an object with an `items` object); the
 *   server writes the slice, so each document is not checked.
 */
function isDocSlice(value: unknown): value is DocSlice {
  return (
    typeof value === "object" &&
    value !== null &&
    "items" in value &&
    typeof value.items === "object" &&
    value.items !== null
  );
}

/**
 * @param state - the project state; null before the first read.
 * @returns the `doc` slice, or undefined when the state has none. The slice's key is declared by
 *   the host half of `@cs/document`, which the browser program does not read, so the slice is
 *   narrowed here instead.
 */
export function docSliceOf(state: WireState | null): DocSlice | undefined {
  if (state === null) return undefined;
  const slice: unknown = Reflect.get(state.components, "doc");
  return isDocSlice(slice) ? slice : undefined;
}

/**
 * @param slice - the `doc` slice of the project state; undefined before the first read.
 * @returns every document, the most recently changed first.
 */
export function docsOf(slice: DocSlice | undefined): DocEntry[] {
  if (slice === undefined) return [];
  const entries = Object.values(slice.items).map((item): DocEntry => ({
    id: item.id,
    kind: item.kind,
    name: item.name,
    content: item.content,
    chars: item.chars,
    url: item.kind === "link" ? safeHttpUrl(item.url) : null,
    versions: item.versions.map((version) => ({
      content: version.content,
      name: version.name,
      chars: version.chars,
      record: version.record,
      actor: version.actor,
      createdAt: version.created_at,
    })),
    createdAt: item.created_at,
    updatedAt: item.updated_at,
  }));
  return entries.toSorted(
    (a, b) => compareText(b.updatedAt, a.updatedAt) || compareText(b.id, a.id),
  );
}

/**
 * @param docs - documents.
 * @param query - words typed in the search box.
 * @returns the documents whose name (or address) holds every word, ignoring case.
 */
export function filterDocs(docs: readonly DocEntry[], query: string): DocEntry[] {
  const words = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
  if (words.length === 0) return [...docs];
  return docs.filter((doc) => {
    const haystack = `${doc.name} ${doc.url ?? ""}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/**
 * @param raw - a document name or link title as typed.
 * @returns the reason it is refused, or null when it is fine.
 */
export function nameError(raw: string): string | null {
  const name = raw.trim();
  if (name === "") return strings.errors.nameEmpty;
  if (LINE_BREAK.test(name)) return strings.errors.nameLine;
  if (HIDDEN_CONTROL.test(name)) return strings.errors.nameControl;
  if (name.length > DOC_LIMITS.nameChars) {
    return strings.errors.nameTooLong(DOC_LIMITS.nameChars);
  }
  return null;
}

/**
 * @param raw - a link title as typed; empty means none.
 * @returns the reason it is refused, or null when it is fine or empty.
 */
export function titleError(raw: string): string | null {
  return raw.trim() === "" ? null : nameError(raw);
}

/**
 * @param raw - an address as typed.
 * @returns the reason it is refused, or null when it is an http or https address the server keeps.
 */
export function urlError(raw: string): string | null {
  const text = raw.trim();
  if (text === "") return strings.errors.urlEmpty;
  if (text.length > DOC_LIMITS.urlChars) return strings.errors.urlTooLong(DOC_LIMITS.urlChars);
  if (HIDDEN_CONTROL.test(text) || /\s/u.test(text)) return strings.errors.urlInvalid;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return strings.errors.urlInvalid;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return strings.errors.urlScheme;
  }
  if (parsed.username !== "" || parsed.password !== "") return strings.errors.urlCredentials;
  if (parsed.href.length > DOC_LIMITS.urlChars)
    return strings.errors.urlTooLong(DOC_LIMITS.urlChars);
  return null;
}

/**
 * @param text - a document's whole text as typed.
 * @returns the reason one save cannot carry it, or null when it fits in one call.
 */
export function textError(text: string): string | null {
  return text.length > DOC_LIMITS.callChars
    ? strings.errors.textTooLong(DOC_LIMITS.callChars)
    : null;
}

/**
 * @param draft - a draft.
 * @returns the draft; null when it holds no change.
 */
export function compactDraft(draft: Draft): Draft | null {
  return draft.name === null && draft.text === null ? null : draft;
}

/** A change the user made to a draft: the whole name and/or the whole text as typed. */
export interface DraftEdit {
  readonly name?: string;
  readonly text?: string;
}

/**
 * Apply an edit to a draft, beginning one (on what the document is now) when there is none. A
 * field typed back to what it is saved as stops being a change.
 * @param draft - the draft so far; null when there is none.
 * @param doc - the document as it is now.
 * @param edit - what the user typed.
 * @param baseText - the text the document has now, when it is known.
 * @returns the new draft; null when nothing is left to save.
 */
export function editDraft(
  draft: Draft | null,
  doc: DocEntry,
  edit: DraftEdit,
  baseText: string | null,
): Draft | null {
  const start: Draft = draft ?? {
    name: null,
    text: null,
    baseContent: doc.content,
    baseUpdatedAt: doc.updatedAt,
  };
  const name = edit.name === undefined ? start.name : edit.name === doc.name ? null : edit.name;
  const text = edit.text === undefined ? start.text : edit.text === baseText ? null : edit.text;
  return compactDraft({ ...start, name, text });
}

/**
 * @param draft - a draft.
 * @param doc - the document as it is now.
 * @returns whether the document was changed under the draft: it is not the document the draft
 *   began from, by its change time or its text blob. Older counts as much as newer: an undo
 *   under a draft brings an older document back, and saving the draft would put the undone
 *   change back without a word. A state that merely lags behind a save of ours never shows
 *   here: until the state knows that save's record the view passes the document as the save
 *   left it (`docAhead`), and the save rebases the draft (`absorbSaved`, `rebaseDraft`).
 */
export function isDraftStale(draft: Draft, doc: DocEntry): boolean {
  return doc.updatedAt !== draft.baseUpdatedAt || doc.content !== draft.baseContent;
}

/** What `stateKnows` reads of the project state. */
export interface KnownRecords {
  readonly head: string;
  readonly tip: string;
  readonly components: {
    readonly proj: {
      readonly records: readonly { readonly id: string; readonly status: string }[];
    };
  };
}

/**
 * Whether the project state has caught up with a record: the record is one of its records and
 * has finished, or it is no longer among them and the end of the history line is that record
 * (it was undone). A state that knows the record and shows something older has moved back
 * (undo): it is not a state lagging behind. A record still pending or running does not count:
 * the project writes the record, moves to it, and only then runs it, so a state read in between
 * names the record and does not hold its change yet.
 * @param state - the project state; null before the first read.
 * @param record - a record a call of ours wrote.
 * @returns whether the state knows the record.
 */
export function stateKnows(state: KnownRecords | null, record: string): boolean {
  if (state === null) return false;
  const found = state.components.proj.records.find((each) => each.id === record);
  if (found !== undefined) return found.status !== "pending" && found.status !== "running";
  return state.head === record || state.tip === record;
}

/**
 * Drop the saves the state has caught up with: from then on the state is the truth again.
 * @param saves - our last save of each document.
 * @param state - the project state.
 * @returns the saves the state does not know yet; `saves` itself when none was dropped.
 */
export function pendingSaves(
  saves: Readonly<Record<string, AheadSave>>,
  state: KnownRecords | null,
): Readonly<Record<string, AheadSave>> {
  const kept = Object.entries(saves).filter(([, save]) => !stateKnows(state, save.record));
  return kept.length === Object.keys(saves).length ? saves : Object.fromEntries(kept);
}

/**
 * Move a draft that began from a document older than our own last save onto that save. A draft
 * can begin that way when a key lands in the frame the save's answer arrives in: the input
 * handler still holds the document before the save. What we saved is the newest thing we know
 * of, and the text was typed on top of it.
 * @param draft - the draft; null when none.
 * @param ahead - our last save of the document; null when none.
 * @returns the draft, begun from the save when it began from something older.
 */
export function rebaseDraft(draft: Draft | null, ahead: AheadSave | null): Draft | null {
  if (draft === null || ahead === null || draft.baseUpdatedAt >= ahead.updatedAt) return draft;
  return {
    ...draft,
    baseContent: ahead.content ?? draft.baseContent,
    baseUpdatedAt: ahead.updatedAt,
  };
}

/**
 * The document as the view should draw it: the state's, or what a save of ours left when the
 * state has not caught up with that save. Without this, typing right after a save would begin a
 * draft from the document before the save, and the save's own arrival would look like someone
 * else's change.
 * @param doc - the document in the state.
 * @param ahead - our last save of it; null when none.
 * @returns the document to draw.
 */
export function docAhead(doc: DocEntry, ahead: AheadSave | null): DocEntry {
  if (ahead === null || doc.updatedAt >= ahead.updatedAt) return doc;
  return {
    ...doc,
    name: ahead.name ?? doc.name,
    content: ahead.content ?? doc.content,
    updatedAt: ahead.updatedAt,
  };
}

/**
 * Take in a text that was just read. A draft text is kept, unless it equals the text read: then
 * it is no change.
 * @param draft - the draft; null when there is none.
 * @param loadedText - the text read.
 * @returns the draft after; null when nothing is left.
 */
export function absorbLoaded(draft: Draft | null, loadedText: string): Draft | null {
  if (draft === null) return null;
  return compactDraft({ ...draft, text: draft.text === loadedText ? null : draft.text });
}

/**
 * Take in a successful save of ours. A field that still equals what was sent is saved and leaves
 * the draft; one typed since stays. What is left begins from the saved document.
 * @param draft - the draft now; null when there is none.
 * @param sent - the name (trimmed) and the text that were sent.
 * @param saved - what the save left behind.
 * @returns the draft after; null when nothing is left.
 */
export function absorbSaved(draft: Draft | null, sent: DraftEdit, saved: SaveResult): Draft | null {
  if (draft === null) return null;
  const name =
    sent.name !== undefined && draft.name !== null && draft.name.trim() === sent.name
      ? null
      : draft.name;
  const text = sent.text !== undefined && draft.text === sent.text ? null : draft.text;
  return compactDraft({
    name,
    text,
    baseContent: saved.content ?? draft.baseContent,
    baseUpdatedAt: saved.updatedAt,
  });
}
