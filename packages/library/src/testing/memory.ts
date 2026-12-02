/**
 * In-memory table, blob store, and `CsLibrary`-compatible facade for unit tests.
 *
 * @module @cs/library/testing/memory
 */
import type CsLibrary from "../index.ts";
import { LibraryError, hashBlobBytes, type BlobStore } from "../blobs.ts";
import { LibraryStore, type LibraryStoreOptions, type LibraryTable } from "../store.ts";
import type { LibraryItem } from "../types.ts";

function pause(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/** In-memory storage domain table for tests. */
export interface MemoryLibraryTable extends LibraryTable {
  readonly records: Map<string, unknown>;
  failPuts(count: number): void;
  failDeletes(count: number): void;
}

export function memoryLibraryTable(): MemoryLibraryTable {
  const records = new Map<string, unknown>();
  let failPutCount = 0;
  let failDeleteCount = 0;
  return {
    records,
    failPuts(count) {
      failPutCount = count;
    },
    failDeletes(count) {
      failDeleteCount = count;
    },
    get: (key) => records.get(key),
    entries: () => [...records.entries()],
    async put(key: string, value: LibraryItem) {
      await pause();
      if (failPutCount > 0) {
        failPutCount -= 1;
        throw new Error("memory table: write failed");
      }
      records.set(key, structuredClone(value));
    },
    async delete(key) {
      await pause();
      if (failDeleteCount > 0) {
        failDeleteCount -= 1;
        throw new Error("memory table: delete failed");
      }
      return records.delete(key);
    },
  };
}

/** In-memory content-addressed blob store for tests. */
export interface MemoryBlobStore extends BlobStore {
  readonly blobs: Map<string, Uint8Array>;
  failPuts(count: number): void;
}

export function memoryBlobStore(): MemoryBlobStore {
  const blobs = new Map<string, Uint8Array>();
  let failPutCount = 0;
  return {
    blobs,
    failPuts(count) {
      failPutCount = count;
    },
    async put(bytes: Uint8Array) {
      await pause();
      if (failPutCount > 0) {
        failPutCount -= 1;
        throw new Error("memory blobs: write failed");
      }
      const sha256 = hashBlobBytes(bytes);
      if (!blobs.has(sha256)) blobs.set(sha256, new Uint8Array(bytes));
      return sha256;
    },
    has: (sha256) => blobs.has(sha256),
    read: (sha256) => {
      const found = blobs.get(sha256);
      if (found === undefined) {
        throw new LibraryError("missing_blob", `Shared blob ${sha256.slice(0, 8)} is missing.`);
      }
      return new Uint8Array(found);
    },
    async remove(sha256) {
      await pause();
      blobs.delete(sha256);
    },
  };
}

/** Subset of `CsLibrary` methods used by owner components and tests. */
export type LibraryServiceFace = Pick<
  CsLibrary,
  | "registerProvider"
  | "list"
  | "get"
  | "require"
  | "hasBlob"
  | "readBlob"
  | "publish"
  | "rename"
  | "remove"
>;

/** Create a self-contained in-memory shared library store + service stand-in. */
export function createMemoryLibrary(options: LibraryStoreOptions = {}) {
  const table = memoryLibraryTable();
  const blobs = memoryBlobStore();
  const store = new LibraryStore(table, blobs, options);
  const service: LibraryServiceFace = {
    registerProvider: (provider) => store.registerProvider(provider),
    list: (filter) => store.list(filter),
    get: (id) => store.get(id),
    require: (id, expectedKind) => store.require(id, expectedKind),
    hasBlob: (sha256) => store.hasBlob(sha256),
    readBlob: (sha256) => store.readBlob(sha256),
    publish: (input) => store.publish(input),
    rename: (id, name) => store.rename(id, name),
    remove: (id) => store.remove(id),
  };
  return { table, blobs, store, service };
}
