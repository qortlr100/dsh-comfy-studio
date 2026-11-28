/**
 * Tests of the schedule reducer on hand-made records: what it interprets, what it skips, IDs that are names of
 * prototype members, and the agent summary.
 */
import { describe, expect, it } from "vitest";
import { brandString } from "@deepseek-ai/dsh-brand";
import type { ProjectRecord, RecordId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { schedReducer } from "./reducer.ts";
import { SCHED_OPERATIONS, type SchedSlice } from "./types.ts";

/** A record of an operation with a report. */
function record(
  operation: string,
  report: unknown,
  status: ProjectRecord["status"] = "done",
): ProjectRecord {
  return standIn<ProjectRecord>({ operation, report, status, id: brandString<RecordId>("r1") });
}

/** A create report for a schedule. */
function created(id: string, title = "T", at = "2026-11-29T09:00:00.000Z") {
  return {
    schedule: {
      id,
      title,
      target: "new_once",
      session: null,
      record: "r1",
      created_at: at,
    },
    next_at: null,
  };
}

/** The slice after the records. */
function reduce(...records: ProjectRecord[]): SchedSlice {
  return (
    records.reduce<SchedSlice | undefined>(
      (slice, rec) => schedReducer.reduce(slice, rec),
      schedReducer.initial(),
    ) ?? { items: {} }
  );
}

describe("the sched reducer", () => {
  it("starts empty and interprets only done records with a report that parses", () => {
    expect(schedReducer.initial()).toEqual({ items: {} });
    const slice = reduce(
      record(SCHED_OPERATIONS.create, created("a")),
      record(SCHED_OPERATIONS.create, created("b"), "failed"),
      record(SCHED_OPERATIONS.create, created("c"), "pending"),
      record(SCHED_OPERATIONS.create, { schedule: { id: "d" } }),
      record(SCHED_OPERATIONS.create, null),
      record("char.create", created("e")),
    );
    expect(Object.keys(slice.items)).toEqual(["a"]);
  });

  it("renames on update, forgets on delete, and ignores what it does not own", () => {
    const slice = reduce(
      record(SCHED_OPERATIONS.create, created("a", "A")),
      record(SCHED_OPERATIONS.create, created("b", "B")),
      record(SCHED_OPERATIONS.update, { schedule: "a", title: "A2", status: "active" }),
      record(SCHED_OPERATIONS.update, { schedule: "nope", title: "X" }),
      record(SCHED_OPERATIONS.update, { schedule: "b" }),
      record(SCHED_OPERATIONS.delete, { schedule: "b", title: "B", existed: false }),
      record(SCHED_OPERATIONS.delete, { schedule: "never" }),
    );
    expect(Object.values(slice.items).map((item) => [item.id, item.title])).toEqual([["a", "A2"]]);
  });

  it("drops the schedules a create reports forgotten, and reads a create report without the field", () => {
    const slice = reduce(
      record(SCHED_OPERATIONS.create, created("a")),
      record(SCHED_OPERATIONS.create, created("b")),
      record(SCHED_OPERATIONS.create, { ...created("c"), forgotten: ["a", "never", "__proto__"] }),
      record(SCHED_OPERATIONS.create, { ...created("d"), forgotten: "a" }),
    );
    expect(Object.keys(slice.items)).toEqual(["b", "c"]);
  });

  it("returns the same slice for a record that changes nothing", () => {
    const slice = reduce(record(SCHED_OPERATIONS.create, created("a")));
    expect(schedReducer.reduce(slice, record(SCHED_OPERATIONS.delete, { schedule: "zzz" }))).toBe(
      slice,
    );
    expect(
      schedReducer.reduce(slice, record(SCHED_OPERATIONS.update, { schedule: "a", title: "T" })),
    ).toBe(slice);
  });

  it("keeps IDs that are names of prototype members as ordinary keys", () => {
    const slice = reduce(
      record(SCHED_OPERATIONS.create, created("__proto__", "P")),
      record(SCHED_OPERATIONS.create, created("constructor", "C")),
      record(SCHED_OPERATIONS.update, { schedule: "toString", title: "X" }),
      record(SCHED_OPERATIONS.delete, { schedule: "hasOwnProperty" }),
    );
    expect(Object.keys(slice.items).toSorted()).toEqual(["__proto__", "constructor"]);
    expect(Object.getPrototypeOf(slice.items)).toBe(Object.prototype);
    const renamed = schedReducer.reduce(
      slice,
      record(SCHED_OPERATIONS.update, { schedule: "__proto__", title: "P2" }),
    );
    expect(
      Object.entries(renamed?.items ?? {}).find(([key]) => key === "__proto__")?.[1].title,
    ).toBe("P2");
    const removed = schedReducer.reduce(
      renamed,
      record(SCHED_OPERATIONS.delete, { schedule: "__proto__" }),
    );
    expect(Object.keys(removed?.items ?? {})).toEqual(["constructor"]);
  });

  it("summarizes at most 20 schedules, newest first, and nothing for none", () => {
    const assets = { url: () => "" };
    const none = schedReducer.agentSummary?.(
      schedReducer.initial(),
      assets,
      standIn({}),
      standIn("s"),
    );
    expect(none).toEqual({});
    const records = Array.from({ length: 23 }, (_, index) =>
      record(
        SCHED_OPERATIONS.create,
        created(
          `s${String(index)}`,
          `T${String(index)}`,
          `2026-11-29T09:00:${String(index).padStart(2, "0")}.000Z`,
        ),
      ),
    );
    const summary = schedReducer.agentSummary?.(
      reduce(...records),
      assets,
      standIn({}),
      standIn("s"),
    );
    const schedules = summary?.["schedules"];
    expect(Array.isArray(schedules) ? schedules.length : -1).toBe(20);
    expect(Array.isArray(schedules) ? schedules[0] : null).toEqual({
      id: "s22",
      title: "T22",
      target: "new_once",
    });
    expect(summary?.["schedules_more"]).toBe(3);
    const few = schedReducer.agentSummary?.(
      reduce(...records.slice(0, 2)),
      assets,
      standIn({}),
      standIn("s"),
    );
    expect(few?.["schedules_more"]).toBeUndefined();
  });
});
