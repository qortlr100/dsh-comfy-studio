/**
 * Stand-ins for the registry's unit tests: a memory table and a memory credential store, each of
 * whose writes yields to the event loop before it lands (as a durable write does, so calls that
 * run at the same time interleave) and can be made to fail; and a fake backend.
 *
 * @module @cs/comfy-servers/testing/memory
 */
import type { ComfyBackend, SystemStats } from "@cs/comfy/backend";
import type { ServerCredentials } from "../registry.ts";
import type { ServerRecord } from "../types.ts";

/** One write's wait: a macrotask, so other promise chains run in between. */
function pause(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/**
 * A memory table and its failure switches: the registry's `ServerTable` with `T` a server record,
 * the family store's `FamilyTable` with `T` a families record.
 */
export interface MemoryTable<T = ServerRecord> {
  get(key: string): unknown;
  entries(): Iterable<[string, unknown]>;
  put(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  /** The stored records, read without copying; a test may put a broken one in. */
  readonly records: Map<string, unknown>;
  /** Make the next `count` puts reject. */
  failPuts(count: number): void;
  /** Make the next `count` deletes reject. */
  failDeletes(count: number): void;
}

/** @returns an empty memory table. */
export function memoryTable<T = ServerRecord>(): MemoryTable<T> {
  const records = new Map<string, unknown>();
  let puts = 0;
  let deletes = 0;
  return {
    records,
    failPuts(count) {
      puts = count;
    },
    failDeletes(count) {
      deletes = count;
    },
    get: (key) => records.get(key),
    entries: () => [...records.entries()],
    async put(key: string, value: T) {
      await pause();
      if (puts > 0) {
        puts -= 1;
        throw new Error("memory table: write failed");
      }
      records.set(key, structuredClone(value));
    },
    async delete(key) {
      await pause();
      if (deletes > 0) {
        deletes -= 1;
        throw new Error("memory table: delete failed");
      }
      return records.delete(key);
    },
  };
}

/** A memory credential store, its failure switches and what was done to it. */
export interface MemoryCredentials extends ServerCredentials {
  /** The stored values by reference name. */
  readonly values: Map<string, string>;
  /**
   * Values the environment gives, read after the stored ones with source `env` (as dsh's local
   * provider does), so that tests can show the registry ignores them.
   */
  readonly environment: Map<string, string>;
  /** Every write, in order: `set <name>` or `unset <name>`. */
  readonly log: string[];
  /** Make the next `count` sets reject, with the value in the error's message. */
  failSets(count: number): void;
  /** Make the next `count` unsets reject. */
  failUnsets(count: number): void;
}

/** @returns an empty memory credential store. */
export function memoryCredentials(): MemoryCredentials {
  const values = new Map<string, string>();
  const environment = new Map<string, string>();
  const log: string[] = [];
  let sets = 0;
  let unsets = 0;
  const lookup = (name: string): { value: string; source: string } | undefined => {
    const stored = values.get(name);
    if (stored !== undefined) return { value: stored, source: "file" };
    const ambient = environment.get(name);
    return ambient === undefined ? undefined : { value: ambient, source: "env" };
  };
  return {
    values,
    environment,
    log,
    failSets(count) {
      sets = count;
    },
    failUnsets(count) {
      unsets = count;
    },
    async set(ref, value) {
      await pause();
      if (sets > 0) {
        sets -= 1;
        // A failure that repeats the value, as a careless store might: the registry must not pass it on.
        throw new Error(`memory credentials: could not write ${ref}=${value}`);
      }
      if (value === "") throw new Error("memory credentials: empty value");
      values.set(ref, value);
      log.push(`set ${ref}`);
    },
    async unset(ref) {
      await pause();
      if (unsets > 0) {
        unsets -= 1;
        throw new Error(`memory credentials: could not remove ${ref}`);
      }
      values.delete(ref);
      log.push(`unset ${ref}`);
    },
    describe(ref) {
      const found = lookup(ref);
      return Promise.resolve(
        found === undefined
          ? { configured: false, writable: true }
          : { configured: true, source: found.source, writable: true },
      );
    },
    resolve(ref) {
      return Promise.resolve(lookup(ref));
    },
  };
}

/** What a fake backend does. */
export interface FakeBackendOptions {
  /** What `systemStats` resolves to or how it fails; default a version and one device. */
  stats?: () => Promise<SystemStats>;
  /** `listModels`; null leaves it out, as for a kind without a listing. Default: two files. */
  models?: ((folder: string) => Promise<string[]>) | null;
}

/** The answer of a fake server's `/system_stats`. */
export const FAKE_STATS: SystemStats = {
  comfyuiVersion: "0.3.60",
  pythonVersion: "3.12.3",
  os: "posix",
  devices: [{ name: "cuda:0 Fake GPU", type: "cuda", vramTotal: 1, vramFree: 1 }],
};

/** A backend call no test uses. */
function unused(): Promise<never> {
  return Promise.reject(new Error("fake backend: not used"));
}

/**
 * @param options - what the backend does.
 * @returns a backend whose other calls reject.
 */
export function fakeBackend(options: FakeBackendOptions = {}): ComfyBackend {
  const models =
    options.models === undefined
      ? (folder: string) => Promise.resolve([`${folder}/a.safetensors`, "b.safetensors"])
      : options.models;
  return {
    systemStats: options.stats ?? (() => Promise.resolve(FAKE_STATS)),
    objectInfo: unused,
    listNodeClasses: unused,
    queuePrompt: unused,
    result: unused,
    cancel: unused,
    uploadImage: unused,
    view: unused,
    ...(models === null ? {} : { listModels: models }),
  };
}
