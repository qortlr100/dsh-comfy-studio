/**
 * The contract of the export plugin: the archive writer's interface and the routes. Stage plan: `docs/PLAN_2-8.md`.
 *
 * @module @cs/export/types
 */

/** The routes of the plugin: for the signed-in user's screens, not agent tools. */
export const EXPORT_ROUTES = {
  /**
   * `GET ?project=<id>`: the project as files a person can read, a ZIP of what every component contributes and a
   * `manifest.json`. `POST` with `{ project, assets: [<id>…] }`: the same for the named assets only.
   */
  export: "/api/cs/export",
  /** `GET ?project=<id>`: the project's own `.comfy-studio` folder as it is, a ZIP that restores the project. */
  backup: "/api/cs/backup",
} as const;

/** The limits of the plugin. */
export const EXPORT_LIMITS = {
  /** The most assets a partial export may name. */
  selectedAssets: 500,
} as const;

/** One file of an archive. */
export interface ZipEntry {
  /**
   * The path inside the archive with `/` separators. The writer makes it safe ({@link safeArchivePath} in `zip.ts`)
   * and tells apart two entries that end up with the same path.
   */
  name: string;
  /**
   * The content: bytes, or a file that is read as a stream when the archive reaches it. `maxBytes` reads only the
   * head of a file that may grow meanwhile (an append-only log).
   */
  source: { bytes: Uint8Array } | { file: string; maxBytes?: number };
  /** The file time written into the archive; the time of writing when absent. */
  modified?: Date;
}

/** What the archive writer tells its caller. */
export interface ZipOptions {
  /** Stops the archive: the stream errors and open files are closed. */
  signal?: AbortSignal;
  /**
   * Called for an entry whose file cannot be opened or read; the entry is left out and the archive goes on. Without
   * it the stream errors.
   */
  onMissing?(entry: ZipEntry, error: unknown): void;
}

/**
 * The archive writer (`zip.ts`): a ZIP written as a stream, entries stored without compression, with data
 * descriptors, UTF-8 names and ZIP64 where a size, an offset or the entry count needs it. The entries are pulled one
 * at a time as the reader takes bytes, so a caller's generator can decide a late entry (a manifest that lists what
 * was missing) from what `onMissing` told it.
 */
export type ZipStream = (
  entries: Iterable<ZipEntry> | AsyncIterable<ZipEntry>,
  options?: ZipOptions,
) => ReadableStream<Uint8Array>;
