/**
 * Types of the document feature component: the `doc` state slice (a project's documents: Markdown and plain-text
 * documents and links) and what its operations report.
 *
 * This file is the client face `@cs/document/types`: it imports no host module, so a browser half can read it. The
 * design is `docs/archive/PLAN_2-3g.md`.
 *
 * @module @cs/document/types
 */
import type { AssetId, RecordId, RecordInputRef } from "@cs/project/types";

/** The component key, the prefix of every operation name, and the key of the state slice. */
export const DOC_COMPONENT = "doc";

/** The reference kind key documents register in Project (`<id>@<version>`). */
export const DOCUMENT_REFERENCE_KIND = "document";

/** The operation names of the component. */
export const DOC_OPERATIONS = {
  create: "doc.create",
  update: "doc.update",
  addLink: "doc.add_link",
  delete: "doc.delete",
  restore: "doc.restore",
  import: "doc.import",
  list: "doc.list",
  read: "doc.read",
} as const;

/** The limits the operations enforce before a record is written. Lengths are UTF-16 code units. */
export const DOC_LIMITS = {
  nameChars: 200,
  /** The most characters of text one call carries in its params (`content`, or all `old_text` and `new_text` of its edits). */
  callChars: 100_000,
  /** The most bytes of an uploaded document file. */
  fileBytes: 2 * 1024 * 1024,
  /** The most characters of one document's text. */
  contentChars: 2_000_000,
  /** The most edits of one `doc.update` call. */
  edits: 50,
  urlChars: 2000,
  /** The versions kept for one document. */
  versions: 20,
  /** The most documents of a project. */
  documents: 500,
  /** The most characters `doc.read` answers in one call. */
  readChars: 18_000,
  /** Documents the agent summary lists. */
  summaryItems: 30,
  /** The most documents `doc.list` answers. */
  listItems: 200,
} as const;

/** `markdown` and `text` are documents with a text; `link` is a bookmark of an address. */
export type DocKind = "markdown" | "text" | "link";

/** The name and text a document had before a change. */
export interface DocVersion {
  /** The blob that holds the text. */
  content: AssetId;
  name: string;
  chars: number;
  /** The record of the change that replaced this text. */
  record: RecordId;
  /** Who made that change. */
  actor: "user" | "agent";
  created_at: string;
}

/** One document of the project. */
export interface DocItem {
  /** The record that created the document. */
  id: RecordId;
  kind: DocKind;
  /** 1 to 200 characters, one line; names may repeat. */
  name: string;
  /** The blob that holds the text (UTF-8); null for a link. */
  content: AssetId | null;
  /** The length of the text in characters; 0 for a link. */
  chars: number;
  /** The address of a link (http or https); null for a document with a text. */
  url: string | null;
  /** What earlier changes replaced, newest first; at most `DOC_LIMITS.versions`. */
  versions: DocVersion[];
  created_at: string;
  updated_at: string;
}

/** One body revision of a document tracked in slice state for lineage and `stale` propagation. */
export interface DocRevision {
  /** The record that wrote this revision (`doc.create`/`add_link`/`import`, `doc.update`, or `doc.restore`). */
  record: RecordId;
  /** The text blob of this revision; null for a link. */
  content: AssetId | null;
  /** Distinct source references (`role: "source"`) recorded when writing this revision. */
  sources: RecordInputRef[];
}

/** The `doc` slice of the project state. */
export interface DocSlice {
  /** The documents by ID. */
  items: Record<string, DocItem>;
  /**
   * Body revisions per document ID, oldest first (optional so hand-built test slices need not include it; absent when
   * no document has been written yet). Retained after `doc.delete` so `createdBy` still resolves deleted producers.
   */
  revisions?: Record<string, DocRevision[]>;
}

/** The report of `doc.create`, `doc.add_link` and `doc.import`: the document as it enters the slice. */
export interface DocMadeReport {
  document: DocItem;
}

/**
 * The report of `doc.update` and `doc.restore`: the document's new name and text, and the version that holds what
 * they replaced. A call that would change neither the name nor the text is refused, so there is always one.
 */
export interface DocChangedReport {
  document: RecordId;
  name: string;
  content: AssetId;
  chars: number;
  /** What the change replaced. */
  replaced: DocVersion;
  /** For `doc.update` with edits: how many edits were applied. */
  edits?: number;
}

/** One line of `doc.list` and of the agent summary. */
export interface DocListEntry {
  id: RecordId;
  name: string;
  kind: DocKind;
  chars: number;
  url: string | null;
  updated_at: string;
  /** The number of versions kept. */
  versions: number;
  /** Present and true when this document's latest body revision is marked stale in `proj.stale`. */
  stale?: true;
  /** Record ID of the document revision carrying the stale mark; present only when stale. */
  stale_record?: RecordId;
  /** Record ID that superseded the upstream source/input causing staleness; present only when stale. */
  stale_by?: RecordId;
}

/** The answer of `doc.list`. */
export interface DocListReport {
  documents: DocListEntry[];
  /** Documents that matched and are not listed. */
  more: number;
}

/** The answer of `doc.read`. */
export interface DocReadReport {
  id: RecordId;
  name: string;
  kind: DocKind;
  /** The address, for a link. */
  url: string | null;
  /** The length of the whole text in characters. */
  chars: number;
  /** Where this part starts. */
  offset: number;
  /** The part of the text; empty for a link. */
  text: string;
  /** The offset to read next, or null when this part reaches the end. */
  next_offset: number | null;
  updated_at: string;
  /** Present and true when this document's latest body revision is marked stale in `proj.stale`. */
  stale?: true;
  /** Record ID of the document revision carrying the stale mark; present only when stale. */
  stale_record?: RecordId;
  /** Record ID that superseded the upstream source/input causing staleness; present only when stale. */
  stale_by?: RecordId;
}

// Declared here, not in the host entry, so that a browser half that reads this module sees the slice typed.
declare module "@cs/project/types" {
  interface ComponentStates {
    /** The project's documents; absent while the document component is not loaded. */
    doc?: DocSlice;
  }
  interface ReferenceKinds {
    /** Versioned document reference (`<docId>@<version>`). */
    document: RecordId;
  }
}
