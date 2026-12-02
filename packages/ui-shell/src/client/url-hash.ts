// Pure URL hash codec for deep links, reload recovery and browser Back/Forward navigation.
// Format: `#project=<id>[&view=<view>][&session=<id>][&<field>=<value>...]` (home page is `""`).

import type { ViewFields } from "./center-view.ts";

/** Keys owned by the shell itself; views cannot set them through `viewFields`. */
const RESERVED_KEYS = new Set(["project", "view", "session"]);

export const NO_VIEW_FIELDS: ViewFields = Object.freeze({});

/** Parsed project location carried by `window.location.hash`. */
export interface ParsedUrlHash {
  readonly projectId: string;
  readonly view: string | null;
  readonly sessionId: string | null;
  readonly viewFields: ViewFields;
}

/** Input needed to format the shell's current navigation state as a URL hash. */
export interface UrlHashInput {
  readonly projectId: string | null;
  readonly view: string | null;
  readonly sessionId: string | null;
  readonly viewFields: ViewFields;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Parse `window.location.hash` into a shell navigation target, or return `null` for home / empty / no project.
 * @param hash - raw `location.hash` (with or without leading `#`).
 */
export function parseUrlHash(hash: string): ParsedUrlHash | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (raw === "") return null;
  const params = new URLSearchParams(raw);
  const project = params.get("project")?.trim() ?? "";
  if (project === "") return null;
  const viewRaw = params.get("view")?.trim() ?? "";
  const sessionRaw = params.get("session")?.trim() ?? "";
  const pairs: [string, string][] = [];
  for (const [key, value] of params.entries()) {
    if (RESERVED_KEYS.has(key) || key === "" || value === "") continue;
    pairs.push([key, value]);
  }
  pairs.sort((a, b) => compareText(a[0], b[0]));
  const extra = pairs.length === 0 ? NO_VIEW_FIELDS : Object.freeze(Object.fromEntries(pairs));
  return {
    projectId: project,
    view: viewRaw === "" ? null : viewRaw,
    sessionId: sessionRaw === "" ? null : sessionRaw,
    viewFields: extra,
  };
}

/**
 * Format shell state as a URL hash (`""` on the home page so no trailing `#` remains).
 * @param input - open project, chosen view, project-owned session and view fields.
 */
export function formatUrlHash(input: UrlHashInput): string {
  if (input.projectId === null || input.projectId === "") return "";
  const params = new URLSearchParams();
  params.set("project", input.projectId);
  if (input.view !== null && input.view !== "") params.set("view", input.view);
  if (input.sessionId !== null && input.sessionId !== "") params.set("session", input.sessionId);
  const extras = Object.entries(input.viewFields)
    .filter(([key, value]) => !RESERVED_KEYS.has(key) && key !== "" && value !== "")
    .toSorted((a, b) => compareText(a[0], b[0]));
  for (const [key, value] of extras) params.set(key, value);
  return `#${params.toString()}`;
}

/**
 * Merge a `setViewFields` patch onto `current`, returning `current` unchanged (by reference) when no entry differs.
 */
export function applyViewFieldsPatch(
  current: ViewFields,
  patch: Readonly<Record<string, string | null | undefined>>,
): ViewFields {
  const next = new Map<string, string>(
    Object.entries(current).filter(
      ([key, value]) => !RESERVED_KEYS.has(key) && key !== "" && value !== "",
    ),
  );
  for (const [key, value] of Object.entries(patch)) {
    if (RESERVED_KEYS.has(key) || key === "") continue;
    if (value === null || value === undefined || value === "") next.delete(key);
    else next.set(key, value);
  }
  if (next.size === 0 && Object.keys(current).length === 0) return current;
  const currentEntries = Object.entries(current);
  if (
    next.size === currentEntries.length &&
    currentEntries.every(([key, value]) => next.get(key) === value)
  ) {
    return current;
  }
  if (next.size === 0) return NO_VIEW_FIELDS;
  const sorted = Array.from(next.entries()).toSorted((a, b) => compareText(a[0], b[0]));
  return Object.freeze(Object.fromEntries(sorted));
}

/**
 * Whether two `ParsedUrlHash | null` values describe the same location.
 */
export function sameParsedUrlHash(a: ParsedUrlHash | null, b: ParsedUrlHash | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a.projectId !== b.projectId || a.view !== b.view || a.sessionId !== b.sessionId) {
    return false;
  }
  const aKeys = Object.keys(a.viewFields);
  const bKeys = Object.keys(b.viewFields);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(
    (key) =>
      Object.getOwnPropertyDescriptor(a.viewFields, key)?.value ===
      Object.getOwnPropertyDescriptor(b.viewFields, key)?.value,
  );
}
