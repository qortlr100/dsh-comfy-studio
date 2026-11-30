/**
 * Tests of the checkpoint files: where they live, a write that replaces the whole value, reads that treat a missing,
 * corrupt or `null` file as no checkpoint, removal, and the sweep at start.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import {
  checkpointDir,
  checkpointFile,
  readCheckpoint,
  removeCheckpoint,
  sweepCheckpoints,
  writeCheckpoint,
} from "./checkpoints.ts";
import { tempRoot } from "./testing/support.ts";
import type { RecordId } from "./types.ts";

const RECORD = brandString<RecordId>("record-1");

describe("checkpoint files", () => {
  it("live in the project folder's .comfy-studio/checkpoints directory, one per record", () => {
    expect(checkpointDir("/projects/a")).toBe(join("/projects/a", ".comfy-studio", "checkpoints"));
    expect(checkpointFile("/projects/a", RECORD)).toBe(
      join("/projects/a", ".comfy-studio", "checkpoints", "record-1.json"),
    );
  });

  it("writes a value, replaces it with the next one, and removes it", () => {
    const file = checkpointFile(tempRoot(), RECORD);
    writeCheckpoint(file, { v: 1, runs: [] });
    expect(readCheckpoint(file)).toEqual({ v: 1, runs: [] });
    writeCheckpoint(file, { v: 1, runs: ["a"] });
    expect(readCheckpoint(file)).toEqual({ v: 1, runs: ["a"] });
    // The write leaves no temporary file behind.
    expect(readdirSync(join(file, ".."))).toEqual(["record-1.json"]);
    removeCheckpoint(file);
    expect(existsSync(file)).toBe(false);
    expect(readCheckpoint(file)).toBeNull();
    // Removing a missing file is no error.
    removeCheckpoint(file);
  });

  it("reads a corrupt file, a null value, or a missing file as no checkpoint", () => {
    const folder = tempRoot();
    const file = checkpointFile(folder, RECORD);
    expect(readCheckpoint(file)).toBeNull();
    mkdirSync(checkpointDir(folder), { recursive: true });
    writeFileSync(file, '{"v": 1, "runs": [');
    expect(readCheckpoint(file)).toBeNull();
    writeCheckpoint(file, null);
    expect(readCheckpoint(file)).toBeNull();
  });

  it("ignores a leftover temporary file when reading, and the removal and the sweep take it away", () => {
    const folder = tempRoot();
    const file = checkpointFile(folder, RECORD);
    writeCheckpoint(file, { v: 1 });
    // A write that stopped between the temporary file and the rename.
    writeFileSync(`${file}.tmp`, '{"v": 2');
    expect(readCheckpoint(file)).toEqual({ v: 1 });
    sweepCheckpoints(checkpointDir(folder), () => true);
    expect(readdirSync(checkpointDir(folder))).toEqual(["record-1.json"]);
    writeFileSync(`${file}.tmp`, '{"v": 2');
    removeCheckpoint(file);
    expect(readdirSync(checkpointDir(folder))).toEqual([]);
  });

  it("sweeps the checkpoints of the records the caller does not keep, and leaves other files", () => {
    const folder = tempRoot();
    const dir = checkpointDir(folder);
    for (const id of ["kept", "gone"])
      writeCheckpoint(checkpointFile(folder, brandString<RecordId>(id)), { id });
    writeFileSync(join(dir, "notes.txt"), "not a checkpoint");
    const asked: string[] = [];
    sweepCheckpoints(dir, (record) => {
      asked.push(record);
      return record === "kept";
    });
    expect(asked.toSorted()).toEqual(["gone", "kept"]);
    expect(readdirSync(dir).toSorted()).toEqual(["kept.json", "notes.txt"]);
    // A folder without checkpoints is no error.
    sweepCheckpoints(checkpointDir(tempRoot()), () => false);
  });
});
