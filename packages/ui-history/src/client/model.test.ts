import { describe, expect, it } from "vitest";
import type { WireState } from "@cs/api/wire";
import type { ProjectRecord } from "@cs/project/types";
import type { HistoryListState } from "./contract.ts";
import { assetId, entries, record, recordId, stateAt, wireAsset } from "./fixtures.ts";
import {
  DEFAULT_FILTER,
  acceptDiscardsSteps,
  MAX_THUMBS,
  MAX_VALUE_CHARS,
  describeValue,
  detailOf,
  mergeAssets,
  mergeFirstPage,
  mergeOlder,
  moveDistance,
  queryOf,
  rowsOf,
} from "./model.ts";

function listOf(partial: Partial<HistoryListState>): HistoryListState {
  return {
    projectId: "p",
    filter: DEFAULT_FILTER,
    entries: [],
    assets: {},
    hasMore: false,
    phase: "ready",
    loadingMore: false,
    error: null,
    ...partial,
  };
}

function ids(list: { entries: readonly { record: { id: string } }[] }): string[] {
  return list.entries.map((e) => e.record.id);
}

describe("queryOf", () => {
  it("sends the limit, the set filters and the cursor", () => {
    expect(queryOf(DEFAULT_FILTER, 50)).toEqual({ limit: 50 });
    expect(queryOf({ actor: "agent", status: "failed" }, 20, "r9")).toEqual({
      limit: 20,
      actor: "agent",
      status: "failed",
      before: "r9",
    });
  });
});

describe("mergeFirstPage", () => {
  it("takes a short page as the whole list", () => {
    const merged = mergeFirstPage(entries(["c", "b", "a"], "c"), entries(["d", "c"], "d"), 5, true);
    expect(ids(merged)).toEqual(["d", "c"]);
    expect(merged.hasMore).toBe(false);
  });

  it("keeps the older pages when the page reaches back into them", () => {
    const existing = entries(["e", "d", "c", "b", "a"], "e");
    const page = entries(["g", "f", "e"], "g");
    const merged = mergeFirstPage(existing, page, 3, true);
    expect(ids(merged)).toEqual(["g", "f", "e", "d", "c", "b", "a"]);
    expect(merged.hasMore).toBe(true);
  });

  it("drops the older pages when the page no longer joins them", () => {
    const existing = entries(["c", "b", "a"], "c");
    const page = entries(["i", "h", "g"], "i");
    const merged = mergeFirstPage(existing, page, 3, false);
    expect(ids(merged)).toEqual(["i", "h", "g"]);
    expect(merged.hasMore).toBe(true);
  });
});

describe("mergeOlder", () => {
  it("appends a page that follows the last entry", () => {
    const merged = mergeOlder(entries(["c", "b"], "c"), entries(["a"], "c"), "b", 2);
    expect(merged === null ? null : ids(merged)).toEqual(["c", "b", "a"]);
    expect(merged?.hasMore).toBe(false);
  });

  it("drops a page when the list no longer ends at the cursor", () => {
    expect(mergeOlder(entries(["d", "c"], "d"), entries(["a"], "d"), "b", 2)).toBeNull();
  });

  it("skips entries already read and keeps asking while pages are full", () => {
    const merged = mergeOlder(entries(["c", "b"], "c"), entries(["b", "a"], "c"), "b", 2);
    expect(merged === null ? null : ids(merged)).toEqual(["c", "b", "a"]);
    expect(merged?.hasMore).toBe(true);
  });
});

describe("mergeAssets", () => {
  it("returns the same object when nothing is added", () => {
    const current = { a: wireAsset("a") };
    expect(mergeAssets(current, [])).toBe(current);
    expect(Object.keys(mergeAssets(current, [wireAsset("b")]))).toEqual(["a", "b"]);
  });
});

/** A state with its records replaced. */
function withRecords(state: WireState, records: ProjectRecord[]): WireState {
  return {
    ...state,
    components: { ...state.components, proj: { ...state.components.proj, records } },
  };
}

describe("rowsOf", () => {
  const labels = { "asset.folder_create": "폴더 만들기" };

  it("labels the rows and takes the place from the state", () => {
    // The route said `c` is current, but the state has moved back to `b`.
    const list = listOf({ entries: entries(["c", "b", "a"], "c") });
    const rows = rowsOf(list, stateAt(["a", "b"]), labels);
    expect(rows.map((r) => [r.id, r.place])).toEqual([
      ["c", "after"],
      ["b", "current"],
      ["a", "before"],
    ]);
    expect(rows[0]?.label).toBe("폴더 만들기");
  });

  it("falls back to the route's place before the state lands, and to the operation name", () => {
    const first = record({ id: "x", operation: "gen.run" });
    const list = listOf({ entries: [{ record: first, place: "current" }] });
    const rows = rowsOf(list, null, {});
    expect(rows[0]?.place).toBe("current");
    expect(rows[0]?.label).toBe("gen.run");
    expect(rows[0]?.stale).toBe(false);
  });

  it("marks stale and superseded records and the unfinished ones", () => {
    const list = listOf({
      entries: [
        { record: record({ id: "c", status: "running" }), place: "current" },
        { record: record({ id: "b" }), place: "before" },
        { record: record({ id: "a" }), place: "before" },
      ],
    });
    const state = withRecords(
      stateAt(["a", "b", "c"], { stale: { b: "a" }, superseded: { a: "b" } }),
      [record({ id: "a" }), record({ id: "b" }), record({ id: "c", status: "running" })],
    );
    const rows = rowsOf(list, state, labels);
    expect(rows.map((r) => [r.stale, r.superseded, r.unfinished])).toEqual([
      [false, false, true],
      [true, false, false],
      [false, true, false],
    ]);
  });

  it("draws a row from the state's record: one read as running that has finished since", () => {
    // The page that holds `a` was read while it ran and is not read again (it is past the first
    // page); the state has it as it is now, with its output.
    const list = listOf({
      entries: [
        { record: record({ id: "b" }), place: "current" },
        { record: record({ id: "a", status: "running" }), place: "before" },
      ],
    });
    const state = withRecords(stateAt(["a", "b"]), [
      record({ id: "a", status: "done", outputs: ["out1"] }),
      record({ id: "b" }),
    ]);
    const withAsset = { ...state, assets: [{ ...wireAsset("out1", "image/png"), made_by: null }] };
    const [, row] = rowsOf(list, withAsset, labels);
    expect(row?.status).toBe("done");
    expect(row?.unfinished).toBe(false);
    expect(row?.thumbs.map((thumb) => thumb.id)).toEqual(["out1"]);
    // A record ahead of the current position is not in the state: the list's own stays.
    const ahead = rowsOf(list, withRecords(stateAt(["a"]), [record({ id: "a" })]), labels);
    expect(ahead[0]?.id).toBe("b");
    expect(ahead[0]?.place).toBe("after");
  });

  it("shows at most four thumbnails and counts the rest, skipping unknown assets", () => {
    const outputs = ["a1", "a2", "a3", "a4", "a5", "a6", "gone"];
    const list = listOf({
      entries: [{ record: record({ id: "r", outputs }), place: "current" }],
      assets: Object.fromEntries(
        outputs
          .slice(0, 6)
          .map((id) => [id, wireAsset(id, id === "a2" ? "video/mp4" : "image/png")]),
      ),
    });
    const [row] = rowsOf(list, null, {});
    expect(row?.thumbs).toHaveLength(MAX_THUMBS);
    expect(row?.thumbs[1]?.kind).toBe("video");
    expect(row?.thumbs[1]?.src).toBeNull();
    expect(row?.thumbs[0]?.src).toBe("/api/cs/asset?id=a1");
    expect(row?.moreOutputs).toBe(3);
  });

  it("populates jump and inLibrary for live rows only and suppresses ahead rows", () => {
    const rCurrent = record({ id: "r1", operation: "gen.run", outputs: ["a1"] });
    const rAhead = record({ id: "r2", operation: "gen.run", outputs: ["a1"] });
    const list = listOf({
      entries: [
        { record: rAhead, place: "after" },
        { record: rCurrent, place: "current" },
      ],
      assets: { a1: wireAsset("a1") },
    });
    const base = stateAt(["r1"]);
    const items: NonNullable<WireState["components"]["asset"]>["items"] = {};
    items[assetId("a1")] = {
      id: assetId("a1"),
      folder: null,
      tags: [],
      review: "pending",
      origin: "output",
      added_at: "",
      record: recordId("r1"),
    };
    const state: WireState = {
      ...base,
      components: {
        ...base.components,
        proj: { ...base.components.proj, records: [rCurrent] },
        asset: { folders: {}, items, marks: {} },
      },
      assets: [{ ...wireAsset("a1"), made_by: "gen.run" }],
    };
    const [aheadRow, currentRow] = rowsOf(list, state, {});
    expect(aheadRow?.place).toBe("after");
    expect(aheadRow?.jump).toBeNull();
    expect(aheadRow?.thumbs[0]?.inLibrary).toBe(false);
    expect(currentRow?.place).toBe("current");
    expect(currentRow?.jump).toEqual({ viewId: "cs-generation", target: { recordId: "r1" } });
    expect(currentRow?.thumbs[0]?.inLibrary).toBe(true);
  });
});

describe("moveDistance", () => {
  const list = listOf({ entries: entries(["d", "c", "b", "a"], "c") });
  const state = stateAt(["a", "b", "c"]);
  const rows = rowsOf(list, state, {});

  it("counts the steps back from the state's records", () => {
    expect(moveDistance(rows, "a", state, true)).toEqual({ direction: "back", steps: 2 });
    expect(moveDistance(rows, "b", state, false)).toEqual({ direction: "back", steps: 1 });
  });

  it("counts the steps forward only when the rows are the whole list", () => {
    expect(moveDistance(rows, "d", state, true)).toEqual({ direction: "forward", steps: 1 });
    expect(moveDistance(rows, "d", state, false)).toEqual({ direction: "forward", steps: null });
  });
});

describe("describeValue and detailOf", () => {
  it("cuts long values and writes non-strings as JSON", () => {
    expect(describeValue("short")).toBe("short");
    expect(describeValue({ a: 1 })).toBe('{"a":1}');
    const cut = describeValue("x".repeat(MAX_VALUE_CHARS + 10));
    expect(cut).toHaveLength(MAX_VALUE_CHARS + 1);
    expect(cut.endsWith("…")).toBe(true);
  });

  it("lists params, inputs and the error of a record", () => {
    const failed = record({
      id: "f",
      status: "failed",
      params: { name: "x", count: 2 },
      error: { code: "operation_failed", message: "no" },
    });
    const detail = detailOf(failed);
    expect(detail.params).toEqual([
      { key: "name", value: "x" },
      { key: "count", value: "2" },
    ]);
    expect(detail.error).toEqual({ code: "operation_failed", message: "no" });
    expect(detail.wallSeconds).toBeNull();
  });
});

describe("acceptDiscardsSteps", () => {
  it("is true only when steps lie ahead of the current position", () => {
    const state = stateAt(["a", "b"]);
    expect(acceptDiscardsSteps(null)).toBe(false);
    expect(acceptDiscardsSteps(state)).toBe(false);
    expect(acceptDiscardsSteps({ ...state, tip: recordId("c") })).toBe(true);
  });
});
