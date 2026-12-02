/**
 * Types and HTTP/tool constants of `@cs/library`: the cross-episode shared library for workflows,
 * characters, locations, and visual styles kept in `$DSH_HOME/storages/cs_library/`.
 *
 * This file is the client face `@cs/library/types`: it imports no host module or runtime library, so
 * a browser half can read it safely. The design is `docs/PLAN_5-4.md`.
 *
 * @module @cs/library/types
 */

/** The dsh storage domain of the shared library (`$DSH_HOME/storages/cs_library/`). */
export const LIBRARY_DOMAIN = "cs_library";

/** The folder name under `$DSH_HOME` holding content-addressed shared blobs. */
export const LIBRARY_BLOBS_DIR = "cs-library-blobs";

/** The four item kinds managed by the shared library. */
export const LIBRARY_KINDS = ["workflow", "character", "location", "style"] as const;

/** One shared library item kind. */
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

/** View HTTP routes registered by `@cs/library` (owner only). */
export const LIBRARY_ROUTES = {
  list: "/api/cs/library",
  item: "/api/cs/library/item",
  publish: "/api/cs/library/publish",
  rename: "/api/cs/library/rename",
  delete: "/api/cs/library/delete",
} as const;

/** Agent tool names registered by `@cs/library` (read-only list only). */
export const LIBRARY_TOOLS = {
  list: "cs_library_list",
} as const;

/** Bounds enforced by the shared library store. */
export const LIBRARY_LIMITS = {
  /** Maximum number of shared items stored across all kinds. */
  items: 1000,
  /** Maximum name length (code points) for workflow items, matching `@cs/workflow`. */
  workflowNameChars: 100,
  /** Maximum name length (code points) for entity items, matching character/location/style. */
  entityNameChars: 60,
  /** Maximum characters of the summary field shown in listings. */
  summaryChars: 200,
  /** Maximum blobs attached to one shared item. */
  blobsPerItem: 210,
  /** Maximum byte size of a single shared blob (50 MiB). */
  blobBytes: 50 * 1024 * 1024,
  /** Maximum items returned by a single `cs_library_list` tool call. */
  toolListItems: 100,
  /** Maximum query length accepted by list routes and tool calls. */
  queryChars: 100,
} as const;

/** Metadata of one content-addressed blob referenced by a shared library item. */
export interface LibraryBlobMeta {
  sha256: string;
  mime: string;
  name: string;
  size_bytes: number;
  width?: number;
  height?: number;
}

/** Which project item a shared library item was originally published from. */
export interface LibraryOrigin {
  project: string;
  item: string;
}

/** Shared item metadata without the full kind-specific payload (used in listings). */
export interface LibraryItemInfo {
  id: string;
  kind: LibraryKind;
  name: string;
  summary: string;
  /** Monotonic revision number starting at 1 and incremented on publish/rename updates. */
  rev: number;
  blob_count: number;
  origin?: LibraryOrigin;
  created_at: string;
  updated_at: string;
}

/** Full shared library item, including kind-specific payload and blob manifests. */
export interface LibraryItem extends LibraryItemInfo {
  payload: Record<string, unknown>;
  /** Blob manifest keyed by sha256 digest. */
  blobs: Record<string, LibraryBlobMeta>;
}

/** Error codes thrown by `@cs/library` and mapped by HTTP routes. */
export type LibraryErrorCode =
  | "invalid_params"
  | "unknown_item"
  | "unknown_project"
  | "unknown_kind"
  | "kind_mismatch"
  | "name_taken"
  | "missing_blob"
  | "limit_exceeded";

/** Error JSON body returned by `/api/cs/library/*` routes. */
export interface LibraryErrorBody {
  error: string;
  code: LibraryErrorCode;
}
