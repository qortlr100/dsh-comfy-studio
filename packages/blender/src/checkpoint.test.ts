/**
 * Unit tests for the `blender.render` checkpoint schema and parser.
 */
import { describe, expect, it } from "vitest";
import { checkpointValue, readBlenderCheckpoint } from "./checkpoint.ts";

const JOB = "0123456789abcdef0123456789abcdef";
const STARTED = "2026-12-02T00:00:00.000Z";

describe("blender checkpoint", () => {
  it("round-trips a valid version 1 checkpoint without extra fields", () => {
    const value = checkpointValue(JOB, STARTED);
    expect(value).toEqual({ v: 1, job: JOB, started_at: STARTED });
    expect(readBlenderCheckpoint(value)).toEqual({ v: 1, job: JOB, started_at: STARTED });
  });

  it("rejects wrong versions, bad job IDs, bad timestamps, extra keys, and non-objects", () => {
    for (const bad of [
      null,
      "string",
      42,
      [],
      { v: 2, job: JOB, started_at: STARTED },
      { v: 1, job: "../etc/passwd", started_at: STARTED },
      { v: 1, job: JOB.toUpperCase(), started_at: STARTED },
      { v: 1, job: JOB.slice(0, 31), started_at: STARTED },
      { v: 1, job: JOB, started_at: "" },
      { v: 1, job: JOB, started_at: "not-a-date" },
      { v: 1, job: JOB, started_at: "x".repeat(65) },
      { v: 1, job: JOB, started_at: STARTED, url: "http://worker.internal:8188" },
      { v: 1, job: JOB, started_at: STARTED, script: "import bpy" },
    ]) {
      expect(readBlenderCheckpoint(bad)).toBeNull();
    }
  });
});
