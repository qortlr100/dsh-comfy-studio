// Types only: what the document view's modules share. The model (model.ts) turns the project
// state into these shapes, the actions (actions.ts) change the project, and the React components
// draw the shapes and call the actions. Spec: docs/archive/PLAN_3-6.md "프로젝트 문서".

import type { DocKind } from "@cs/document/types";
import type { Observable, ProjectFeed } from "@cs/ui-shell/service";

/** One version a text document had before a change. */
export interface DocVersionEntry {
  /** The blob that holds the text. */
  readonly content: string;
  readonly name: string;
  readonly chars: number;
  /** The record of the change that replaced this text; `doc.restore` names the version by it. */
  readonly record: string;
  readonly actor: "user" | "agent";
  readonly createdAt: string;
}

/** One document as the list and the detail draw it. */
export interface DocEntry {
  /** The record that created the document; it names the document in every call. */
  readonly id: string;
  readonly kind: DocKind;
  readonly name: string;
  /** The blob that holds the text; null for a link. */
  readonly content: string | null;
  readonly chars: number;
  /** The address of a link, only when it is an http or https address; null otherwise. */
  readonly url: string | null;
  /** Newest first. */
  readonly versions: readonly DocVersionEntry[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * What the user has changed in one document and not saved. A null field is untouched. The draft
 * remembers what the document was when it began, so a change made elsewhere since is noticed.
 */
export interface Draft {
  readonly name: string | null;
  readonly text: string | null;
  /** The document's text blob when the draft began (or was last rebased on a save of ours). */
  readonly baseContent: string | null;
  /** The document's `updated_at` at the same moment. */
  readonly baseUpdatedAt: string;
}

/** What a successful save left behind, read from the record the save returned. */
export interface SaveResult {
  /** The record the save wrote. */
  readonly record: string;
  /** The new text blob; null when the save did not change the text (a rename). */
  readonly content: string | null;
  /** The document's new `updated_at`: the record's creation time. */
  readonly updatedAt: string;
}

/**
 * A save of ours, kept until the project state shows it. The state arrives over the event stream
 * a moment after the save answers; until then the view draws the document as the save left it.
 */
export interface AheadSave {
  /** The record the save wrote: the state has caught up once it knows this record. */
  readonly record: string;
  /** The name sent; null when the save did not rename. */
  readonly name: string | null;
  /** The new text blob; null when the save did not change the text. */
  readonly content: string | null;
  /** The document's `updated_at` after the save. */
  readonly updatedAt: string;
}

/** What the saving of a text document carries: only the fields that changed. */
export interface DocChange {
  readonly name?: string;
  readonly content?: string;
}

/**
 * What the React components may do. Every action returns at once; a failure ends up in the
 * shell's toast (`csShell.reportFailure`), so a component never has to catch. A promise settles
 * when the request did.
 */
export interface DocActions {
  /** Make a document with no text (`doc.create`). @returns the new document's id; null on failure. */
  create(this: void, name: string): Promise<string | null>;
  /** Add a link (`doc.add_link`). @returns the new document's id; null on failure. */
  addLink(this: void, url: string, title: string): Promise<string | null>;
  /** Send a file and make a document of it (stage route, then `doc.import`). @returns the id; null on failure. */
  importFile(this: void, file: File): Promise<string | null>;
  /** Save the changed name and/or the whole text (`doc.update`). @returns what it left behind; null on failure. */
  save(this: void, doc: DocEntry, change: DocChange): Promise<SaveResult | null>;
  /** Bring back what a version held (`doc.restore`). */
  restore(this: void, doc: DocEntry, version: DocVersionEntry): Promise<boolean>;
  /** Delete the document (`doc.delete`); the text stays in the store and undo brings it back. */
  remove(this: void, doc: DocEntry): Promise<boolean>;
  /** Read the text of a blob. @returns the text; null on failure (reported). */
  readText(this: void, content: string): Promise<string | null>;
  /** Insert this document's `cs:document/...` mention into the chat draft. */
  cite(this: void, id: string, name: string): void;
}

/** What this view's registration hands its React components. Built once in `apply`. */
export interface DocumentInjected {
  actions: DocActions;
  /** Reach a component as `useProject`, taking a selector. */
  hooks: {
    project: Observable<ProjectFeed>;
  };
}
