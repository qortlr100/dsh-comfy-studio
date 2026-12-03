// Pure rules of the library dialog: what the routes' answers must look like, how the shared items
// and the project's items join, the search, the name rules and the operations each kind uses.

import { LIBRARY_KINDS, LIBRARY_LIMITS } from "@cs/library/types";
import type { LibraryErrorCode, LibraryItemInfo, LibraryKind } from "@cs/library/types";
import type { LibraryProjectItem } from "./contract.ts";
import { strings } from "./strings.ts";

/** The operations of a kind's owner component, as plain strings (the dialog depends on none of them). */
export interface KindOperations {
  readonly importShared: string;
  readonly syncShared: string;
  /** The param of `syncShared` that names the project item. */
  readonly syncParam: string;
}

/** The one table of which operation each kind imports and syncs with. */
export const KIND_OPERATIONS: Readonly<Record<LibraryKind, KindOperations>> = {
  workflow: {
    importShared: "workflow.import_shared",
    syncShared: "workflow.sync_shared",
    syncParam: "workflow",
  },
  character: {
    importShared: "char.import_shared",
    syncShared: "char.sync_shared",
    syncParam: "character",
  },
  location: {
    importShared: "loc.import_shared",
    syncShared: "loc.sync_shared",
    syncParam: "location",
  },
  style: {
    importShared: "style.import_shared",
    syncShared: "style.sync_shared",
    syncParam: "style",
  },
};

/** Past this many shared items the dialog shows a search box. */
export const SEARCH_FROM = 8;

/**
 * @param value - any value.
 * @returns whether it is a non-null object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * @param value - any value.
 * @returns whether it is a kind the library holds.
 */
function isKind(value: unknown): value is LibraryKind {
  return LIBRARY_KINDS.some((kind) => kind === value);
}

/**
 * @param value - one entry of a route answer.
 * @returns the entry as listing info; null when a needed member is missing or has the wrong type.
 */
export function parseInfo(value: unknown): LibraryItemInfo | null {
  if (!isRecord(value)) return null;
  const { id, kind, name, summary, rev, blob_count, created_at, updated_at } = value;
  if (
    typeof id !== "string" ||
    id === "" ||
    !isKind(kind) ||
    typeof name !== "string" ||
    typeof rev !== "number" ||
    !Number.isFinite(rev)
  ) {
    return null;
  }
  return {
    id,
    kind,
    name,
    summary: typeof summary === "string" ? summary : "",
    rev,
    blob_count: typeof blob_count === "number" ? blob_count : 0,
    created_at: typeof created_at === "string" ? created_at : "",
    updated_at: typeof updated_at === "string" ? updated_at : "",
  };
}

/**
 * @param answer - the answer of the list route.
 * @param kind - the kind asked for.
 * @returns that kind's items, the most recently changed first; null when the answer is not a list.
 */
export function parseList(answer: unknown, kind: LibraryKind): LibraryItemInfo[] | null {
  if (!isRecord(answer)) return null;
  const raw = answer["items"];
  if (!Array.isArray(raw)) return null;
  const items: LibraryItemInfo[] = [];
  for (const entry of raw) {
    const info = parseInfo(entry);
    if (info === null) return null;
    if (info.kind === kind) items.push(info);
  }
  return items.toSorted(
    (a, b) => b.updated_at.localeCompare(a.updated_at) || a.name.localeCompare(b.name),
  );
}

/**
 * @param answer - the answer of the publish route.
 * @returns the shared item it made or updated; null when the answer has none.
 */
export function parsePublished(answer: unknown): LibraryItemInfo | null {
  return isRecord(answer) ? parseInfo(answer["item"]) : null;
}

/**
 * @param code - a failure's code.
 * @returns whether the library routes use it.
 */
function isLibraryCode(code: string): code is LibraryErrorCode {
  return Object.hasOwn(strings.failures.codes, code);
}

/**
 * @param error - what a route call threw.
 * @returns the sentence for the dialog: by the failure's code, else a general one. The server's
 *   own English sentence is not shown.
 */
export function failureMessage(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    if (isLibraryCode(error.code)) return strings.failures.codes[error.code];
  }
  return strings.failures.generic;
}

/**
 * @param kind - a kind.
 * @returns the longest name a shared item of that kind may have.
 */
export function nameLimit(kind: LibraryKind): number {
  return kind === "workflow" ? LIBRARY_LIMITS.workflowNameChars : LIBRARY_LIMITS.entityNameChars;
}

/**
 * @param kind - a kind.
 * @param name - the text typed.
 * @returns what is wrong with the name, in words; null when it can be sent.
 */
export function nameError(kind: LibraryKind, name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === "") return strings.nameRules.empty;
  const limit = nameLimit(kind);
  if (Array.from(trimmed).length > limit) return strings.nameRules.tooLong(limit);
  return null;
}

/**
 * @param shared - the shared items.
 * @param query - words typed in the search box.
 * @returns the items whose name or summary holds every word, ignoring case.
 */
export function filterShared(shared: readonly LibraryItemInfo[], query: string): LibraryItemInfo[] {
  const words = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
  if (words.length === 0) return [...shared];
  return shared.filter((item) => {
    const haystack = `${item.name} ${item.summary}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** One shared item with the project item linked to it, if any. */
export interface SharedRow {
  readonly info: LibraryItemInfo;
  readonly local: LibraryProjectItem | null;
}

/** One project item with its shared item, if it still exists. */
export interface LocalRow {
  readonly item: LibraryProjectItem;
  /** The linked shared item; null when unlinked or when the shared item is gone. */
  readonly shared: LibraryItemInfo | null;
  /** Linked (`sharedId` set), whether or not the shared item still exists. */
  readonly linked: boolean;
  /** The shared revision is newer than the one the item last matched. */
  readonly behind: boolean;
}

/**
 * @param shared - the shared items of the kind.
 * @param items - the project's items of the kind.
 * @returns each shared item with the project item that came from it.
 */
export function sharedRows(
  shared: readonly LibraryItemInfo[],
  items: readonly LibraryProjectItem[],
): SharedRow[] {
  return shared.map((info) => ({
    info,
    local: items.find((item) => item.sharedId === info.id) ?? null,
  }));
}

/**
 * @param shared - the shared items of the kind.
 * @param items - the project's items of the kind.
 * @returns each project item with its link state.
 */
export function localRows(
  shared: readonly LibraryItemInfo[],
  items: readonly LibraryProjectItem[],
): LocalRow[] {
  return items.map((item) => {
    const info =
      item.sharedId === null ? null : (shared.find((entry) => entry.id === item.sharedId) ?? null);
    return {
      item,
      shared: info,
      linked: item.sharedId !== null,
      behind: info !== null && item.sharedRev !== null && item.sharedRev < info.rev,
    };
  });
}
