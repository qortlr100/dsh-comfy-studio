/**
 * Shared library store: metadata, revision numbers (`rev`), per-kind name uniqueness, serialized
 * writes, provider extraction, and garbage-collected content-addressed blobs. Runs against narrow
 * table/blob interfaces so unit tests drive it in memory without dsh.
 *
 * The design is `docs/PLAN_5-4.md`.
 *
 * @module @cs/library/store
 */
import { randomInt } from "node:crypto";
import { z } from "zod";
import { LibraryError, SHA256_RE, hashBlobBytes, type BlobStore } from "./blobs.ts";
import {
  LIBRARY_KINDS,
  LIBRARY_LIMITS,
  type LibraryBlobMeta,
  type LibraryItem,
  type LibraryItemInfo,
  type LibraryKind,
  type LibraryOrigin,
} from "./types.ts";

/** Storage table subset required from dsh's storage domain (or memory test table). */
export interface LibraryTable {
  get(key: string): unknown;
  entries(): Iterable<[string, unknown]>;
  put(key: string, value: LibraryItem): Promise<void>;
  delete(key: string): Promise<boolean>;
}

/** Staged blob metadata + bytes held in memory while preparing a publish. */
export interface StagedBlobInput {
  mime: string;
  name: string;
  width?: number;
  height?: number;
}

/** Callback passed to a {@link LibraryKindProvider} to stage referenced blobs during extraction. */
export type LibraryBlobStager = (bytes: Uint8Array, meta: StagedBlobInput) => string;

/** Canonical snapshot extracted from a project item by its owner component. */
export interface LibraryExtractedItem {
  /** Authoritative ID of the item inside the source project. */
  sourceItemId: string;
  name: string;
  summary: string;
  /** Shared library ID already linked on the source project item, if any. */
  sharedId?: string;
  payload: Record<string, unknown>;
}

/** Adapter registered by each owner component to read and package items of its kind for publishing. */
export interface LibraryKindProvider {
  kind: LibraryKind;
  extract: (
    project: string,
    item: string,
    addBlob: LibraryBlobStager,
  ) => Promise<LibraryExtractedItem> | LibraryExtractedItem;
}

/** Input to {@link LibraryStore.publish}. */
export interface PublishInput {
  kind: LibraryKind;
  project: string;
  item: string;
  id?: string;
  name?: string;
  asNew?: boolean;
}

/** Options for {@link LibraryStore}. */
export interface LibraryStoreOptions {
  now?: () => Date;
  newId?: () => string;
  onInvalidRecord?: (key: string) => void;
  onWriteError?: (message: string) => void;
}

/** Shared item ID format: `lib-` followed by 10 `[a-z0-9]` characters. */
export const LIBRARY_ID_RE = /^lib-[a-z0-9]{10}$/;
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** A line break of any kind: CR, LF, VT, FF, NEL, and Unicode line/paragraph separators. */
const LINE_BREAK = /[\r\n\v\f\u{0085}\u{2028}\u{2029}]/u;
// oxlint-disable-next-line no-control-regex -- explicitly rejects ASCII control characters in names
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Zod schema allowing any JSON value inside dsh `storageDomain` tables; records are validated on read/write. */
export const storedValueSchema: z.ZodType = z.unknown();

const blobMetaSchema: z.ZodType<LibraryBlobMeta> = z.object({
  sha256: z.string().regex(SHA256_RE),
  mime: z.string().min(1),
  name: z.string(),
  size_bytes: z.number().int().nonnegative(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

const originSchema: z.ZodType<LibraryOrigin> = z.object({
  project: z.string().min(1),
  item: z.string().min(1),
});

/** Stored shared library item record schema. */
export const recordSchema: z.ZodType<LibraryItem> = z.object({
  id: z.string().min(1),
  kind: z.enum(LIBRARY_KINDS),
  name: z.string().min(1),
  summary: z.string(),
  rev: z.number().int().positive(),
  blob_count: z.number().int().nonnegative(),
  origin: originSchema.optional(),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  blobs: z.record(z.string().regex(SHA256_RE), blobMetaSchema),
});

/** @returns random shared library ID matching {@link LIBRARY_ID_RE}. */
export function randomLibraryId(): string {
  let suffix = "";
  for (let i = 0; i < 10; i += 1) suffix += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
  return `lib-${suffix}`;
}

/** Async mutex serializing writes in FIFO order. */
class Serial {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work, work);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/** Maximum name length (code points) allowed for `kind`. */
export function maxNameChars(kind: LibraryKind): number {
  return kind === "workflow" ? LIBRARY_LIMITS.workflowNameChars : LIBRARY_LIMITS.entityNameChars;
}

/**
 * Clean and validate a shared item name according to its kind's limit.
 * @param kind - item kind.
 * @param raw - raw input name.
 * @returns NFC-normalized trimmed name.
 * @throws LibraryError `invalid_params` when empty, multi-line, containing control chars, or too long.
 */
export function cleanLibraryName(kind: LibraryKind, raw: string): string {
  const clean = raw.normalize("NFC").trim();
  if (clean === "") throw new LibraryError("invalid_params", "The shared item name is empty.");
  if (LINE_BREAK.test(clean) || CONTROL_CHARS.test(clean)) {
    throw new LibraryError("invalid_params", "The shared item name must fit on one line.");
  }
  const max = maxNameChars(kind);
  if (Array.from(clean).length > max) {
    throw new LibraryError(
      "invalid_params",
      `The shared item name is longer than ${String(max)} characters.`,
    );
  }
  return clean;
}

/** Normalized key for case-insensitive name uniqueness per kind. */
export function nameKey(name: string): string {
  return name.normalize("NFC").trim().toLowerCase();
}

/** Collapse whitespace and truncate summary to {@link LIBRARY_LIMITS.summaryChars}. */
function cleanSummary(raw: string): string {
  const flat = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length <= LIBRARY_LIMITS.summaryChars
    ? flat
    : `${chars.slice(0, LIBRARY_LIMITS.summaryChars - 1).join("")}…`;
}

/** Project summary view (`LibraryItemInfo`) from a stored {@link LibraryItem}. */
export function itemInfo(item: LibraryItem): LibraryItemInfo {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    summary: item.summary,
    rev: item.rev,
    blob_count: Object.keys(item.blobs).length,
    ...(item.origin === undefined ? {} : { origin: { ...item.origin } }),
    created_at: item.created_at,
    updated_at: item.updated_at,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Shared library business rules over a durable table and content-addressed blob store. */
export class LibraryStore {
  private readonly table: LibraryTable;
  private readonly blobs: BlobStore;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly onInvalidRecord: ((key: string) => void) | undefined;
  private readonly onWriteError: ((message: string) => void) | undefined;
  private readonly providers = new Map<LibraryKind, LibraryKindProvider>();
  private readonly loggedInvalid = new Set<string>();
  private readonly lock = new Serial();

  constructor(table: LibraryTable, blobs: BlobStore, options: LibraryStoreOptions = {}) {
    this.table = table;
    this.blobs = blobs;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomLibraryId;
    this.onInvalidRecord = options.onInvalidRecord;
    this.onWriteError = options.onWriteError;
  }

  /**
   * Register the exporter adapter for one library kind.
   * @param provider - kind adapter.
   * @returns disposer removing this registration if still current.
   */
  registerProvider(provider: LibraryKindProvider): () => void {
    const existing = this.providers.get(provider.kind);
    if (existing !== undefined) {
      throw new LibraryError(
        "invalid_params",
        `A shared library provider for '${provider.kind}' is already registered.`,
      );
    }
    this.providers.set(provider.kind, provider);
    return () => {
      if (this.providers.get(provider.kind) === provider) {
        this.providers.delete(provider.kind);
      }
    };
  }

  /** Parse all valid records from the backing table, logging corrupt keys once. */
  private readAll(): LibraryItem[] {
    const out: LibraryItem[] = [];
    for (const [key, raw] of this.table.entries()) {
      const parsed = recordSchema.safeParse(raw);
      if (parsed.success) {
        out.push(parsed.data);
      } else if (!this.loggedInvalid.has(key)) {
        this.loggedInvalid.add(key);
        this.onInvalidRecord?.(key);
      }
    }
    return out;
  }

  /** List shared items filtered by kind/query, newest `updated_at` first. */
  list(filter: { kind?: LibraryKind; query?: string } = {}): LibraryItemInfo[] {
    const words = (filter.query ?? "")
      .normalize("NFC")
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter((word) => word !== "");
    return this.readAll()
      .filter((item) => {
        if (filter.kind !== undefined && item.kind !== filter.kind) return false;
        if (words.length === 0) return true;
        const haystack = `${item.name}\n${item.summary}`.normalize("NFC").toLowerCase();
        return words.every((word) => haystack.includes(word));
      })
      .toSorted(
        (a, b) =>
          (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0) ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )
      .map(itemInfo);
  }

  /** Read one shared item, or undefined if missing or unparseable. */
  get(id: string): LibraryItem | undefined {
    const raw = this.table.get(id);
    if (raw === undefined) return undefined;
    const parsed = recordSchema.safeParse(raw);
    if (!parsed.success) {
      if (!this.loggedInvalid.has(id)) {
        this.loggedInvalid.add(id);
        this.onInvalidRecord?.(id);
      }
      return undefined;
    }
    return parsed.data;
  }

  /**
   * Read one shared item or throw `unknown_item` / `kind_mismatch`.
   * @param id - shared item ID.
   * @param expectedKind - optional kind check.
   * @returns the parsed item.
   */
  require(id: string, expectedKind?: LibraryKind): LibraryItem {
    const item = this.get(id);
    if (item === undefined) {
      throw new LibraryError("unknown_item", `Unknown shared library item '${id}'.`);
    }
    if (expectedKind !== undefined && item.kind !== expectedKind) {
      throw new LibraryError(
        "kind_mismatch",
        `Shared item '${id}' is a ${item.kind}, expected ${expectedKind}.`,
      );
    }
    return item;
  }

  /** Check whether a shared blob digest exists and is valid. */
  hasBlob(sha256: string): boolean {
    return this.blobs.has(sha256);
  }

  /** Read bytes of a shared blob; throws `LibraryError("missing_blob")` when absent or corrupt. */
  readBlob(sha256: string): Uint8Array {
    return this.blobs.read(sha256);
  }

  /**
   * Extract an item from a project and create or update its entry in the shared library.
   * Serialized under the store lock so concurrent publishes cannot collide or leave orphans.
   */
  publish(input: PublishInput): Promise<LibraryItem> {
    if (input.id !== undefined && input.asNew === true) {
      return Promise.reject(
        new LibraryError("invalid_params", "Pass either 'id' or 'as_new', not both."),
      );
    }
    return this.lock.run(async () => {
      const provider = this.providers.get(input.kind);
      if (provider === undefined) {
        throw new LibraryError(
          "unknown_kind",
          `No shared library provider is registered for '${input.kind}'.`,
        );
      }
      const staged = new Map<string, { meta: LibraryBlobMeta; bytes: Uint8Array }>();
      const addBlob: LibraryBlobStager = (bytes, meta) => {
        if (bytes.byteLength > LIBRARY_LIMITS.blobBytes) {
          throw new LibraryError(
            "limit_exceeded",
            `Shared blob exceeds the ${String(LIBRARY_LIMITS.blobBytes / (1024 * 1024))} MiB limit.`,
          );
        }
        const sha256 = hashBlobBytes(bytes);
        if (!staged.has(sha256)) {
          if (staged.size >= LIBRARY_LIMITS.blobsPerItem) {
            throw new LibraryError(
              "limit_exceeded",
              `A shared item may include at most ${String(LIBRARY_LIMITS.blobsPerItem)} blobs.`,
            );
          }
          staged.set(sha256, {
            bytes: new Uint8Array(bytes),
            meta: {
              sha256,
              mime: meta.mime,
              name: meta.name,
              size_bytes: bytes.byteLength,
              ...(typeof meta.width === "number" && meta.width > 0 ? { width: meta.width } : {}),
              ...(typeof meta.height === "number" && meta.height > 0
                ? { height: meta.height }
                : {}),
            },
          });
        }
        return sha256;
      };
      const extracted = await provider.extract(input.project, input.item, addBlob);
      const all = this.readAll();
      let existing: LibraryItem | undefined;
      if (input.id !== undefined) {
        existing = this.require(input.id, input.kind);
      } else if (input.asNew !== true) {
        if (extracted.sharedId !== undefined) {
          const linked = this.get(extracted.sharedId);
          if (linked !== undefined) {
            if (linked.kind !== input.kind) {
              throw new LibraryError(
                "kind_mismatch",
                `Shared item '${linked.id}' is a ${linked.kind}, expected ${input.kind}.`,
              );
            }
            existing = linked;
          }
        }
        if (existing === undefined) {
          existing = all.find(
            (candidate) =>
              candidate.kind === input.kind &&
              candidate.origin?.project === input.project &&
              candidate.origin.item === extracted.sourceItemId,
          );
        }
      }
      if (existing === undefined && all.length >= LIBRARY_LIMITS.items) {
        throw new LibraryError(
          "limit_exceeded",
          `The shared library holds at most ${String(LIBRARY_LIMITS.items)} items.`,
        );
      }
      const name = cleanLibraryName(input.kind, input.name ?? extracted.name);
      const key = nameKey(name);
      if (
        all.some(
          (candidate) =>
            candidate.kind === input.kind &&
            candidate.id !== existing?.id &&
            nameKey(candidate.name) === key,
        )
      ) {
        throw new LibraryError(
          "name_taken",
          `The shared library already has a ${input.kind} named ${JSON.stringify(name)}.`,
        );
      }
      const id = existing?.id ?? this.allocateId();
      const nowIso = this.now().toISOString();
      const blobs: Record<string, LibraryBlobMeta> = {};
      for (const [sha, entry] of staged) {
        blobs[sha] = entry.meta;
      }
      const next: LibraryItem = recordSchema.parse({
        id,
        kind: input.kind,
        name,
        summary: cleanSummary(extracted.summary),
        rev: existing === undefined ? 1 : existing.rev + 1,
        blob_count: staged.size,
        origin: existing?.origin ?? { project: input.project, item: extracted.sourceItemId },
        created_at: existing?.created_at ?? nowIso,
        updated_at: nowIso,
        payload: structuredClone(extracted.payload),
        blobs,
      });
      // Write new blobs before persisting the metadata record so readers never observe dangling digests.
      try {
        for (const entry of staged.values()) {
          await this.blobs.put(entry.bytes);
        }
        await this.table.put(id, next);
      } catch (error) {
        await this.gcUnreferenced([...staged.keys()]);
        throw error;
      }
      if (existing !== undefined) {
        await this.gcUnreferenced(Object.keys(existing.blobs));
      }
      return next;
    });
  }

  /** Rename a shared library item and bump its revision. */
  rename(id: string, rawName: string): Promise<LibraryItem> {
    return this.lock.run(async () => {
      const existing = this.require(id);
      const name = cleanLibraryName(existing.kind, rawName);
      if (name === existing.name) {
        throw new LibraryError("invalid_params", "The new name is the same as the current name.");
      }
      const key = nameKey(name);
      if (
        this.readAll().some(
          (candidate) =>
            candidate.kind === existing.kind &&
            candidate.id !== existing.id &&
            nameKey(candidate.name) === key,
        )
      ) {
        throw new LibraryError(
          "name_taken",
          `The shared library already has a ${existing.kind} named ${JSON.stringify(name)}.`,
        );
      }
      const next: LibraryItem = recordSchema.parse({
        ...existing,
        name,
        rev: existing.rev + 1,
        updated_at: this.now().toISOString(),
      });
      await this.table.put(existing.id, next);
      return next;
    });
  }

  /** Delete a shared library item and collect any blobs no longer referenced by remaining items. */
  remove(id: string): Promise<void> {
    return this.lock.run(async () => {
      const existing = this.require(id);
      await this.table.delete(existing.id);
      await this.gcUnreferenced(Object.keys(existing.blobs));
    });
  }

  private allocateId(): string {
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const candidate = this.newId();
      if (this.table.get(candidate) === undefined) return candidate;
    }
    throw new LibraryError("limit_exceeded", "Could not allocate a unique shared library ID.");
  }

  private async gcUnreferenced(candidates: readonly string[]): Promise<void> {
    if (candidates.length === 0) return;
    const referenced = new Set<string>();
    for (const [, raw] of this.table.entries()) {
      if (typeof raw !== "object" || raw === null || !("blobs" in raw)) continue;
      const blobs: unknown = Reflect.get(raw, "blobs");
      if (typeof blobs !== "object" || blobs === null || Array.isArray(blobs)) continue;
      for (const digest of Object.keys(blobs)) referenced.add(digest);
    }
    for (const sha of candidates) {
      if (referenced.has(sha)) continue;
      try {
        await this.blobs.remove(sha);
      } catch (error) {
        this.onWriteError?.(errorMessage(error));
      }
    }
  }
}
