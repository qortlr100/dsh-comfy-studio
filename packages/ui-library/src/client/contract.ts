// Types only: what the library dialog and its actions share. The dialog draws these shapes and
// calls the actions; the actions (actions.ts) talk to the shell's service. Spec: docs/archive/PLAN_7-4.md.

import type { LibraryItemInfo, LibraryKind } from "@cs/library/types";

/** One item of the open project in one kind, as the dialog needs it. */
export interface LibraryProjectItem {
  /** The project's own id of the item (a record id). */
  id: string;
  name: string;
  /** The shared item it was imported from or published to; null when unlinked. */
  sharedId: string | null;
  /** The shared revision it last matched; null when unlinked. */
  sharedRev: number | null;
}

/** What a route call came to; a failure carries the sentence to show inside the dialog. */
export type Outcome<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

/** Options of a publish. */
export interface PublishOptions {
  /** Update this shared item instead of making a new one. */
  readonly sharedId?: string;
}

/**
 * What the dialog may do. Route calls (the shared library itself) answer an {@link Outcome}: the
 * dialog shows the sentence. Operation calls (import, sync) report a failure to the shell's toast
 * and answer null or false.
 */
export interface LibraryActions {
  /** The shared items of a kind, newest change first. */
  list(this: void, kind: LibraryKind): Promise<Outcome<LibraryItemInfo[]>>;
  /** Publish a project item as a new shared item, or onto `options.sharedId`. */
  publish(
    this: void,
    kind: LibraryKind,
    project: string,
    item: LibraryProjectItem,
    options?: PublishOptions,
  ): Promise<Outcome<LibraryItemInfo | null>>;
  /** Rename a shared item. */
  rename(this: void, id: string, name: string): Promise<Outcome<null>>;
  /** Delete a shared item (the project items keep their copies). */
  remove(this: void, id: string, name: string): Promise<Outcome<null>>;
  /** Make a project item of a shared one (`<kind>.import_shared`). @returns the new item's id; null on failure (reported). */
  importShared(this: void, kind: LibraryKind, shared: LibraryItemInfo): Promise<string | null>;
  /** Bring the shared revision into a linked project item (`<kind>.sync_shared`). @returns whether it worked (reported when not). */
  syncShared(
    this: void,
    kind: LibraryKind,
    item: LibraryProjectItem,
    shared: LibraryItemInfo,
  ): Promise<boolean>;
}
