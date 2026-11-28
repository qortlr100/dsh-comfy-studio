/**
 * In-memory tables for the preset store's unit tests. Each write yields to the event loop before it lands, as a
 * durable write does, so calls that run at the same time interleave; a test can make the next puts or deletes of a
 * table fail.
 *
 * @module @cs/preset/testing/memory-tables
 */
import type { PresetTables, StoreTable } from "../store.ts";
import type { Preset, PresetProposal, PresetVersion } from "../types.ts";

/** A memory table and its failure switch. */
export interface MemoryTable<V> extends StoreTable<V> {
  /** The stored records, read without copying. */
  readonly records: Map<string, V>;
  /** Make the next `count` puts reject. */
  failPuts(count: number): void;
  /** Make the next `count` deletes reject. */
  failDeletes(count: number): void;
}

/** The three memory tables. */
export interface MemoryTables extends PresetTables {
  presets: MemoryTable<Preset>;
  versions: MemoryTable<PresetVersion>;
  proposals: MemoryTable<PresetProposal>;
}

/** One write's wait: a macrotask, so other promise chains run in between. */
function pause(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/** @returns a memory table. */
export function memoryTable<V>(): MemoryTable<V> {
  const records = new Map<string, V>();
  let failing = 0;
  let failingDeletes = 0;
  return {
    records,
    failPuts(count) {
      failing = count;
    },
    failDeletes(count) {
      failingDeletes = count;
    },
    get: (key) => records.get(key),
    entries: () => [...records.entries()],
    async put(key, value) {
      await pause();
      if (failing > 0) {
        failing -= 1;
        throw new Error("memory table: write failed");
      }
      records.set(key, structuredClone(value));
    },
    async delete(key) {
      await pause();
      if (failingDeletes > 0) {
        failingDeletes -= 1;
        throw new Error("memory table: delete failed");
      }
      return records.delete(key);
    },
    async update(key, fn) {
      await pause();
      const current = records.get(key);
      if (current === undefined) throw new Error(`memory table: missing key ${key}`);
      const next = fn(current);
      records.set(key, next);
      return next;
    },
  };
}

/** @returns the three tables, empty. */
export function memoryTables(): MemoryTables {
  return {
    presets: memoryTable<Preset>(),
    versions: memoryTable<PresetVersion>(),
    proposals: memoryTable<PresetProposal>(),
  };
}
