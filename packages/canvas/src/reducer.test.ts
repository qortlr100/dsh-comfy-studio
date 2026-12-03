/**
 * Unit tests for `@cs/canvas/reducer`: auto-layout columns & sub-column spillover, `based_on` version
 * stacking across statuses, entity `item_id` update/delete lifecycle, `asset.delete` cleanup,
 * `canvas.place` for assets and entities, `canvas.node_position`, `canvas.node_rename`,
 * `canvas.node_remove`, `mentions`, and `agentSummary`.
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import type { AssetId, ProjectRecord, ProjectState, RecordId, SessionId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import {
  COLUMN,
  ROW,
  canvasReducer,
  emptySlice,
  nodeName,
  type CanvasRegistrations,
} from "./reducer.ts";
import { defined } from "@cs/project/testing/support";
import { CANVAS_OPERATIONS, type CanvasState, type NodeMaker } from "./types.ts";

const SESSION = brandString<SessionId>("sess_canvas");
const rid = (id: string) => brandString<RecordId>(id);
const aid = (id: string) => brandString<AssetId>(id);

function rec(id: string, operation: string, extra: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: rid(id),
    kind: "operation",
    component: operation.split(".")[0] ?? "canvas",
    operation,
    operation_version: "1",
    parents: [],
    based_on: null,
    supersedes: [],
    params: {},
    inputs: [],
    outputs: [],
    actor: "user",
    surface: "view",
    session: SESSION,
    turn: null,
    tool_call: null,
    intent: operation,
    deterministic: false,
    status: "done",
    created_at: "2026-12-03T00:00:00.000Z",
    ...extra,
  };
}

function makeRegistry(
  makers: readonly NodeMaker[],
  options?: { assetDelete?: string; placeColumns?: Record<string, number> },
): CanvasRegistrations {
  const byCreate = new Map<string, NodeMaker>();
  const byUpdate = new Map<string, NodeMaker>();
  const byDelete = new Map<string, NodeMaker>();
  for (const maker of makers) {
    for (const op of maker.operations) byCreate.set(op, maker);
    for (const op of maker.updateOperations ?? []) byUpdate.set(op, maker);
    for (const op of maker.deleteOperations ?? []) byDelete.set(op, maker);
  }
  return {
    maker: (op) => byCreate.get(op),
    updater: (op) => byUpdate.get(op),
    deleter: (op) => byDelete.get(op),
    isAssetDelete: (op) => op === (options?.assetDelete ?? "asset.delete"),
    renameOperation: (kind) => makers.find((m) => m.kind === kind)?.renameOperation,
    size: (kind) => makers.find((m) => m.kind === kind)?.size,
    placeableColumn: (kind) =>
      options?.placeColumns?.[kind] ?? makers.find((m) => m.kind === kind)?.column ?? 1,
  };
}

const DEFAULT_MAKERS: NodeMaker[] = [
  {
    operations: ["doc.create", "doc.add_link"],
    kind: "document",
    column: 0,
    makes: (r) => r.status === "done",
    itemId: (r) => r.id,
    updateOperations: ["doc.update"],
    updatedItemId: (r) =>
      typeof r.report?.["document"] === "string" ? r.report["document"] : null,
    deleteOperations: ["doc.delete"],
    deletedItemIds: (r) =>
      typeof r.report?.["document"] === "string" ? [r.report["document"]] : [],
  },
  {
    operations: ["gen.run"],
    kind: "generation",
    column: 2,
  },
  {
    operations: ["timeline.create"],
    kind: "timeline",
    column: 3,
    size: { width: 640, height: 360 },
    makes: (r) => r.status === "done",
    itemId: (r) => (typeof r.params["timeline"] === "string" ? r.params["timeline"] : "t1"),
    deleteOperations: ["timeline.delete"],
    deletedItemIds: (r) => (typeof r.params["timeline"] === "string" ? [r.params["timeline"]] : []),
    renameOperation: "timeline.rename",
  },
];

function reduceAll(
  reducer: ReturnType<typeof canvasReducer>,
  records: readonly ProjectRecord[],
): CanvasState {
  let state = defined(reducer.initial());
  for (const record of records) {
    state = defined(reducer.reduce(state, record));
  }
  return state;
}

describe("canvasReducer", () => {
  it("lays out new maker nodes in free rows of their column and spills right after 6 rows", () => {
    const reducer = canvasReducer(makeRegistry(DEFAULT_MAKERS));
    const records = Array.from({ length: 7 }, (_, index) =>
      rec(`g${String(index + 1)}`, "gen.run", { outputs: [aid(`out_${String(index + 1)}`)] }),
    );
    const slice = reduceAll(reducer, records);
    expect(slice.order).toHaveLength(7);
    expect(slice.nodes["g1"]?.position).toEqual({
      x: 2 * COLUMN,
      y: 0,
      width: null,
      height: null,
    });
    expect(slice.nodes["g6"]?.position).toEqual({
      x: 2 * COLUMN,
      y: 5 * ROW,
      width: null,
      height: null,
    });
    expect(slice.nodes["g7"]?.position).toEqual({
      x: 6 * COLUMN,
      y: 0,
      width: null,
      height: null,
    });
    expect(slice.assets["out_1"]).toBe("g1");
    expect(slice.assets["out_7"]).toBe("g7");
  });

  it("avoids declared frame sizes such as wide timelines when placing subsequent nodes", () => {
    const reducer = canvasReducer(makeRegistry(DEFAULT_MAKERS));
    const slice = reduceAll(reducer, [
      rec("tl1", "timeline.create", { params: { timeline: "t1" } }),
      rec("tl2", "timeline.create", { params: { timeline: "t2" } }),
    ]);
    expect(slice.nodes["tl1"]?.position).toEqual({
      x: 3 * COLUMN,
      y: 0,
      width: null,
      height: null,
    });
    // A timeline frame is 360 + 20 = 380 units tall (< 2*ROW = 420), so row 0 & row 1 are covered -> row 2 (2*ROW).
    expect(slice.nodes["tl2"]?.position).toEqual({
      x: 3 * COLUMN,
      y: 2 * ROW,
      width: null,
      height: null,
    });
  });

  it("stacks based_on retakes across running, failed, and done statuses onto one node", () => {
    const reducer = canvasReducer(makeRegistry(DEFAULT_MAKERS));
    const slice = reduceAll(reducer, [
      rec("g1", "gen.run", { status: "done", outputs: [aid("a1")] }),
      rec("g2", "gen.run", { status: "running", based_on: rid("g1"), outputs: [] }),
      rec("g3", "gen.run", { status: "done", based_on: rid("g2"), outputs: [aid("a2")] }),
      rec("g4", "gen.run", { status: "failed", based_on: rid("g1"), outputs: [] }),
    ]);
    expect(slice.order).toEqual(["g1"]);
    expect(slice.nodes["g1"]?.versions).toEqual(["g1", "g2", "g3", "g4"]);
    // While g2 had no outputs and g4 failed with no outputs, a2 stays mapped from g3.
    expect(slice.assets["a2"]).toBe("g1");
    expect(slice.assets["a1"]).toBeUndefined();
  });

  it("keeps entity edits on the existing node and removes nodes when entity or placed asset is deleted", () => {
    const reducer = canvasReducer(makeRegistry(DEFAULT_MAKERS));
    const slice = reduceAll(reducer, [
      rec("d1", "doc.create", { report: { document: { id: "d1", name: "Script" } } }),
      rec("u1", "doc.update", { report: { document: "d1", name: "Script v2" } }),
      rec("p1", CANVAS_OPERATIONS.place, {
        inputs: [{ role: "asset", ref: { asset: aid("photo1") }, resolved_asset: aid("photo1") }],
      }),
    ]);
    expect(slice.order).toEqual(["d1", "p1"]);
    expect(slice.nodes["d1"]?.versions).toEqual(["d1", "u1"]);
    expect(slice.nodes["p1"]?.kind).toBe("asset");
    expect(slice.nodes["p1"]?.asset).toBe("photo1");
    expect(reducer.mentions?.(slice)).toEqual(["photo1"]);

    const afterDelete = reduceAll(reducer, [
      rec("d1", "doc.create"),
      rec("u1", "doc.update", { report: { document: "d1" } }),
      rec("p1", CANVAS_OPERATIONS.place, {
        inputs: [{ role: "asset", ref: { asset: aid("photo1") }, resolved_asset: aid("photo1") }],
      }),
      rec("del_doc", "doc.delete", { report: { document: "d1" } }),
      rec("del_asset", "asset.delete", {
        inputs: [{ role: "asset", ref: { asset: aid("photo1") }, resolved_asset: aid("photo1") }],
      }),
    ]);
    expect(afterDelete.order).toEqual([]);
    expect(afterDelete.nodes).toEqual({});
    expect(afterDelete.assets).toEqual({});
  });

  it("places existing entities via canvas.place idempotently and respects explicit coordinates", () => {
    const reducer = canvasReducer(makeRegistry(DEFAULT_MAKERS));
    const slice = reduceAll(reducer, [
      rec("d1", "doc.create"),
      rec("rm", CANVAS_OPERATIONS.remove, { params: { nodes: ["d1"] } }),
      rec("pl1", CANVAS_OPERATIONS.place, {
        params: { kind: "document", item: "d1", x: 520, y: 140 },
        report: {
          placed: {
            kind: "document",
            item_id: "d1",
            label: "Script",
            record_id: "d2_body",
            assets: [],
          },
        },
      }),
      // Updating the re-placed document still joins its canvas node!
      rec("u2", "doc.update", { report: { document: "d1" } }),
    ]);
    expect(slice.order).toEqual(["pl1"]);
    expect(slice.nodes["pl1"]).toMatchObject({
      kind: "document",
      item_id: "d1",
      versions: ["d2_body", "u2"],
      position: { x: 520, y: 140, width: null, height: null },
    });
  });

  it("places multiple assets on one canvas.place with cascaded explicit coordinates and unique IDs", () => {
    const reducer = canvasReducer(makeRegistry(DEFAULT_MAKERS));
    const slice = defined(
      reducer.reduce(
        emptySlice(),
        rec("p1", CANVAS_OPERATIONS.place, {
          params: { x: 100, y: 80 },
          inputs: [
            { role: "asset", ref: { asset: aid("a1") }, resolved_asset: aid("a1") },
            { role: "asset", ref: { asset: aid("a2") }, resolved_asset: aid("a2") },
            // Duplicate input asset is deduplicated.
            { role: "asset", ref: { asset: aid("a1") }, resolved_asset: aid("a1") },
          ],
        }),
      ),
    );
    expect(slice.order).toEqual(["p1", "p1.2"]);
    expect(slice.nodes["p1"]?.position).toEqual({ x: 100, y: 80, width: null, height: null });
    expect(slice.nodes["p1.2"]?.position).toEqual({ x: 132, y: 112, width: null, height: null });
  });

  it("handles node_position, node_rename (blocking renameOperation kinds), and node_remove", () => {
    const reducer = canvasReducer(makeRegistry(DEFAULT_MAKERS));
    const afterOps = reduceAll(reducer, [
      rec("g1", "gen.run", { outputs: [aid("a1")] }),
      rec("tl1", "timeline.create", { params: { timeline: "t1" } }),
      rec("pos1", CANVAS_OPERATIONS.position, {
        params: { node: "g1", x: 120, y: 340, width: 320, height: 180 },
      }),
      rec("ren1", CANVAS_OPERATIONS.rename, {
        params: { node: "g1", name: "  Hero \n Shot  " },
      }),
      rec("ren_tl", CANVAS_OPERATIONS.rename, {
        params: { node: "tl1", name: "Custom" },
      }),
    ]);
    expect(afterOps.nodes["g1"]?.position).toEqual({ x: 120, y: 340, width: 320, height: 180 });
    expect(afterOps.nodes["g1"]?.name).toBe("Hero Shot");
    expect(afterOps.nodes["tl1"]?.name).toBeNull();

    const cleared = defined(
      reducer.reduce(
        afterOps,
        rec("ren2", CANVAS_OPERATIONS.rename, { params: { node: "g1", name: "" } }),
      ),
    );
    expect(cleared.nodes["g1"]?.name).toBeNull();

    const removed = defined(
      reducer.reduce(cleared, rec("rm1", CANVAS_OPERATIONS.remove, { params: { nodes: ["g1"] } })),
    );
    expect(removed.order).toEqual(["tl1"]);
    expect(removed.assets).toEqual({});
  });

  it("applies atomic multi-node moves in one canvas.node_position record", () => {
    const reducer = canvasReducer(makeRegistry(DEFAULT_MAKERS));
    const afterMake = reduceAll(reducer, [
      rec("g1", "gen.run", { status: "done", outputs: [aid("a1")] }),
      rec("tl1", "timeline.create", { params: { timeline: "t1" } }),
      rec("batch_pos", CANVAS_OPERATIONS.position, {
        params: {
          moves: [
            { node: "g1", x: 111, y: 222 },
            { node: "tl1", x: 444, y: 555, width: 700 },
          ],
        },
      }),
    ]);
    expect(afterMake.nodes["g1"]?.position).toEqual({ x: 111, y: 222, width: null, height: null });
    expect(afterMake.nodes["tl1"]?.position).toEqual({ x: 444, y: 555, width: 700, height: null });
  });

  it("emits empty object from agentSummary when empty and caps at summaryItems", () => {
    const reducer = canvasReducer(makeRegistry(DEFAULT_MAKERS));
    const empty = reducer.agentSummary?.(
      emptySlice(),
      { url: () => "" },
      standIn<ProjectState>({}),
      SESSION,
    );
    expect(empty).toEqual({});

    const many = reduceAll(
      reducer,
      Array.from({ length: 45 }, (_, index) => rec(`g${String(index + 1)}`, "gen.run")),
    );
    const summary = reducer.agentSummary?.(
      many,
      { url: () => "" },
      standIn<ProjectState>({}),
      SESSION,
    );
    expect(Array.isArray(summary?.["canvas"]) && summary["canvas"]).toHaveLength(40);
    expect(summary?.["canvas_more"]).toBe(5);
  });

  it("normalizes names cleanly", () => {
    expect(nodeName("  line1 \r\n\t line2  ")).toBe("line1 line2");
    expect(nodeName("   \n  ")).toBeNull();
    expect(nodeName(null)).toBeNull();
  });
});
