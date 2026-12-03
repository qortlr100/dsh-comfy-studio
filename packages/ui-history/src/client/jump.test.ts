import type { WireState } from "@cs/api/wire";
import { describe, expect, it } from "vitest";
import { assetId, record, stateAt } from "./fixtures.ts";
import { isAssetInLibrary, resolveNamedItem, rowJumpOf } from "./jump.ts";

function stateWithSlices(base: WireState, extra: Record<string, unknown>): WireState {
  const components: Record<string, unknown> = { ...base.components, ...extra };
  const rebuilt: WireState = {
    ...base,
    components: { ...base.components },
  };
  for (const [key, value] of Object.entries(components)) {
    Reflect.set(rebuilt.components, key, value);
  }
  return rebuilt;
}

describe("ui-history jump resolution", () => {
  it("checks live asset membership and resolves named items", () => {
    const base = stateAt(["r1"]);
    const assetItems: NonNullable<WireState["components"]["asset"]>["items"] = {};
    assetItems[assetId("a1")] = {
      id: assetId("a1"),
      folder: null,
      tags: [],
      review: "pending",
      origin: "output",
      added_at: "",
      record: base.head,
    };
    const withSlices = stateWithSlices(base, {
      asset: { folders: {}, items: assetItems, marks: {} },
      doc: { items: { d1: { id: "d1", name: "대본" } } },
    });
    expect(isAssetInLibrary(null, "a1")).toBe(false);
    expect(isAssetInLibrary(withSlices, "a1")).toBe(true);
    expect(isAssetInLibrary(withSlices, "missing")).toBe(false);
    expect(resolveNamedItem(withSlices, "doc", "대본")).toBe("d1");
  });

  it("resolves live rows to their views and hides undone or deleted targets", () => {
    const rGen = record({ id: "rGen", operation: "gen.run", params: { workflow: "w1" } });
    const rWfUpdate = record({
      id: "rWfUpdate",
      operation: "workflow.update",
      params: { workflow: "w1" },
    });
    const rDoc = record({ id: "d1", operation: "doc.create" });
    const rChar = record({ id: "rChar", operation: "char.update", params: { character: "서연" } });
    const rTag = {
      ...record({ id: "rTag", operation: "asset.tag" }),
      inputs: [{ role: "asset", ref: { asset: assetId("a1") }, resolved_asset: assetId("a1") }],
    };
    const rSched = record({ id: "rSched", operation: "sched.create" });
    const rGenSet = record({ id: "rGenSet", operation: "gen.settings" });
    const rCanvas = record({
      id: "rCanvas",
      operation: "canvas.node_rename",
      params: { node: "n1", name: "새이름" },
    });
    const rGoneDoc = record({ id: "rGone", operation: "doc.update", params: { doc: "gone" } });
    const base = stateAt([
      "rGen",
      "rWfUpdate",
      "d1",
      "rChar",
      "rTag",
      "rSched",
      "rGenSet",
      "rCanvas",
      "rGone",
    ]);
    const assetItems: NonNullable<WireState["components"]["asset"]>["items"] = {};
    assetItems[assetId("a1")] = {
      id: assetId("a1"),
      folder: null,
      tags: [],
      review: "pending",
      origin: "output",
      added_at: "",
      record: base.head,
    };
    const state = stateWithSlices(base, {
      proj: {
        ...base.components.proj,
        records: [rGen, rWfUpdate, rDoc, rChar, rTag, rSched, rGenSet, rCanvas, rGoneDoc],
      },
      asset: { folders: {}, items: assetItems, marks: {} },
      workflow: { items: { w1: { id: "w1", name: "기본" } } },
      doc: { items: { d1: { id: "d1", name: "대본" } } },
      char: { items: { c1: { id: "c1", name: "서연" } } },
      canvas: {
        order: ["n1"],
        assets: {},
        nodes: {
          n1: {
            kind: "document",
            name: "새이름",
            versions: ["d1"],
            position: { x: 40, y: 20, width: null, height: null },
          },
        },
      },
    });
    expect(rowJumpOf(rGen, state)).toEqual({
      viewId: "cs-generation",
      target: { recordId: "rGen" },
    });
    expect(rowJumpOf(rWfUpdate, state)).toEqual({
      viewId: "cs-workflow",
      target: { workflowId: "w1" },
    });
    expect(rowJumpOf(rDoc, state)).toEqual({
      viewId: "cs-document",
      target: { documentId: "d1" },
    });
    expect(rowJumpOf(rChar, state)).toEqual({
      viewId: "cs-character",
      target: { characterId: "c1" },
    });
    expect(rowJumpOf(rTag, state)).toEqual({
      viewId: "cs-gallery",
      target: { assetId: "a1" },
    });
    expect(rowJumpOf(rSched, state)).toEqual({ viewId: "cs-manage", target: {} });
    expect(rowJumpOf(rGenSet, state)).toEqual({ viewId: "cs-manage", target: {} });
    expect(rowJumpOf(rCanvas, state)).toEqual({ viewId: "cs-canvas", target: { nodeId: "n1" } });

    const rCanvasBatch = record({
      id: "rCanvasBatch",
      operation: "canvas.node_position",
      params: { moves: [{ node: "n1", x: 120, y: 40 }] },
    });
    const rEntityPlace = record({
      id: "n1",
      operation: "canvas.place",
      params: { kind: "document", item: "d1" },
    });
    const batchState = stateWithSlices(state, {
      proj: {
        ...state.components.proj,
        records: [...state.components.proj.records, rCanvasBatch, rEntityPlace],
      },
    });
    expect(rowJumpOf(rCanvasBatch, batchState)).toEqual({
      viewId: "cs-canvas",
      target: { nodeId: "n1" },
    });
    expect(rowJumpOf(rEntityPlace, batchState)).toEqual({
      viewId: "cs-canvas",
      target: { nodeId: "n1" },
    });

    const rTlClip = record({
      id: "rTlClip",
      operation: "timeline.clip_trim",
      params: { clip: "cl1" },
    });
    const rTlExport = record({
      id: "rTlExport",
      operation: "timeline.export",
      params: { timeline: "t1" },
    });
    const tlState = stateWithSlices(state, {
      proj: {
        ...state.components.proj,
        records: [...state.components.proj.records, rTlClip, rTlExport],
      },
      timeline: {
        timelines: [
          {
            id: "t1",
            name: "1화",
            clips: [{ id: "cl1", asset: "v1" }],
            sounds: [],
          },
        ],
      },
    });
    expect(rowJumpOf(rTlClip, tlState)).toEqual({
      viewId: "cs-timeline",
      target: { timelineId: "t1", clipId: "cl1" },
    });
    expect(rowJumpOf(rTlExport, tlState)).toEqual({
      viewId: "cs-timeline",
      target: { timelineId: "t1" },
    });

    expect(rowJumpOf(rGoneDoc, state)).toBeNull();
    expect(rowJumpOf(record({ id: "ahead", operation: "gen.run" }), state)).toBeNull();
  });

  it("opens location and style rows in their own sub-tab of the reference view", () => {
    const rLoc = record({ id: "l1", operation: "loc.create" });
    const rLocNote = record({
      id: "rLocNote",
      operation: "loc.set_reference",
      params: { location: "옥상", note: "n" },
    });
    const rStyle = record({
      id: "rStyle",
      operation: "style.sync_shared",
      params: { style: "누아르" },
    });
    const rStyleRoles = record({ id: "rStyleRoles", operation: "style.set_roles" });
    const rLocGone = record({
      id: "rLocGone",
      operation: "loc.update",
      params: { location: "gone" },
    });
    const base = stateAt(["l1", "rLocNote", "rStyle", "rStyleRoles", "rLocGone"]);
    const records = [rLoc, rLocNote, rStyle, rStyleRoles, rLocGone];
    const state = stateWithSlices(base, {
      proj: { ...base.components.proj, records },
      loc: { items: { l1: { id: "l1", name: "옥상" } } },
      style: { items: { s1: { id: "s1", name: "누아르" } } },
    });
    expect(rowJumpOf(rLoc, state)).toEqual({
      viewId: "cs-character",
      target: { locationId: "l1" },
    });
    expect(rowJumpOf(rLocNote, state)).toEqual({
      viewId: "cs-character",
      target: { locationId: "l1" },
    });
    expect(rowJumpOf(rStyle, state)).toEqual({ viewId: "cs-character", target: { styleId: "s1" } });
    expect(rowJumpOf(rStyleRoles, state)).toEqual({
      viewId: "cs-character",
      target: { ref: "style" },
    });
    expect(rowJumpOf(rLocGone, state)).toBeNull();
  });
});
