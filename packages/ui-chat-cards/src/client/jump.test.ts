import type { ProjectAsset, WireState } from "@cs/api/wire";
import type { NodeId } from "@cs/canvas/types";
import type {
  AssetId,
  ProjectId,
  ProjectRecord,
  Proposal,
  RecordId,
  RecordInput,
  SessionId,
  TurnId,
} from "@cs/project/types";
import { describe, expect, it } from "vitest";
import {
  isAssetInLibrary,
  proposalJumpOf,
  recordJumpOf,
  referenceJumpOf,
  resolveNamedItem,
} from "./jump.ts";

function isAssetId(value: string): value is AssetId {
  return value !== "";
}
function isRecordId(value: string): value is RecordId {
  return value !== "";
}
function isProjectId(value: string): value is ProjectId {
  return value !== "";
}
function isSessionId(value: string): value is SessionId {
  return value !== "";
}
function isTurnId(value: string): value is TurnId {
  return value !== "";
}
function isNodeId(value: string): value is NodeId {
  return value !== "";
}
function nodeId(value: string): NodeId {
  if (!isNodeId(value)) throw new Error("empty");
  return value;
}
function assetId(value: string): AssetId {
  if (!isAssetId(value)) throw new Error("empty");
  return value;
}
function recordId(value: string): RecordId {
  if (!isRecordId(value)) throw new Error("empty");
  return value;
}
function projectId(value: string): ProjectId {
  if (!isProjectId(value)) throw new Error("empty");
  return value;
}
function sessionId(value: string): SessionId {
  if (!isSessionId(value)) throw new Error("empty");
  return value;
}
function turnId(value: string): TurnId {
  if (!isTurnId(value)) throw new Error("empty");
  return value;
}

function makeRecord(
  id: string,
  operation: string | null,
  params: Record<string, unknown> = {},
  outputs: string[] = [],
  inputs: RecordInput[] = [],
): ProjectRecord {
  return {
    id: recordId(id),
    parents: [],
    kind: "operation",
    component: "proj",
    operation,
    operation_version: "1",
    actor: "agent",
    surface: "chat",
    turn: null,
    session: null,
    tool_call: null,
    intent: "",
    params,
    inputs,
    outputs: outputs.map(assetId),
    based_on: null,
    supersedes: [],
    deterministic: false,
    status: "done",
    created_at: "2026-01-01T00:00:00.000Z",
  };
}

function makeProposal(
  id: string,
  operation: string,
  params: Record<string, unknown>,
  inputs: Proposal["inputs"] = [],
): Proposal {
  return {
    id: recordId(id),
    operation,
    operation_version: "1",
    params,
    inputs,
    based_on: null,
    supersedes: [],
    intent: "try",
    session: sessionId("s1"),
    turn: turnId("1"),
    tool_call: null,
    created_at: "2026-01-01T00:00:00.000Z",
    status: "pending",
  };
}

function makeState(records: ProjectRecord[], extra: Record<string, unknown> = {}): WireState {
  const assets: ProjectAsset[] = [];
  return {
    project: {
      id: projectId("p"),
      title: "P",
      created_at: "2026-01-01T00:00:00.000Z",
      path: "/p",
    },
    head: recordId("r0"),
    tip: recordId("r0"),
    components: {
      proj: {
        records,
        stale: {},
        superseded: {},
        created_by: {},
        proposals: {},
      },
      ...extra,
    },
    progress: {},
    assets,
  };
}

describe("ui-chat-cards jump resolution", () => {
  it("resolves named items by id or display name", () => {
    const state = makeState([], {
      doc: { items: { d1: { id: "d1", name: "시놉시스" } } },
    });
    expect(resolveNamedItem(state, "doc", "d1")).toBe("d1");
    expect(resolveNamedItem(state, "doc", "시놉시스")).toBe("d1");
    expect(resolveNamedItem(state, "doc", "missing")).toBeNull();
  });

  it("checks live asset membership", () => {
    const state = makeState([], {
      asset: { items: { a1: { id: "a1" } } },
    });
    expect(isAssetInLibrary(null, "a1")).toBe(false);
    expect(isAssetInLibrary(state, "a1")).toBe(true);
    expect(isAssetInLibrary(state, "gone")).toBe(false);
  });

  it("resolves record jumps across workflows, generations, characters, docs, assets, and settings", () => {
    const rGen = makeRecord("r-gen", "gen.run", { workflow: "w1" });
    const rWfCreate = makeRecord("w1", "workflow.create");
    const rWfEdit = makeRecord("r-wf-edit", "workflow.update", { workflow: "기본 워크플로" });
    const rCharCreate = makeRecord("c1", "char.create");
    const rCharEdit = makeRecord("r-char-edit", "char.update", { character: "서연" });
    const rDocCreate = makeRecord("d1", "doc.create");
    const rDocEdit = makeRecord("r-doc-edit", "doc.update", { doc: "시놉시스" });
    const rDocMissing = makeRecord("r-doc-gone", "doc.update", { doc: "deleted-doc" });
    const rAssetOut = makeRecord("r-asset", "speech.synthesize", {}, ["a1"]);
    const rAssetTag = makeRecord(
      "r-asset-tag",
      "asset.tag",
      {},
      [],
      [{ role: "asset", ref: { asset: assetId("a1") }, resolved_asset: assetId("a1") }],
    );
    const rAssetGone = makeRecord("r-asset-gone", "asset.delete", { asset: "gone" });
    const rFolder = makeRecord("r-folder", "asset.folder_create", { name: "f" });
    const rManage = makeRecord("r-sched", "sched.create", {});
    const rGenSettings = makeRecord("r-gen-set", "gen.settings", {});

    const state = makeState(
      [
        rGen,
        rWfCreate,
        rWfEdit,
        rCharCreate,
        rCharEdit,
        rDocCreate,
        rDocEdit,
        rDocMissing,
        rAssetOut,
        rAssetTag,
        rAssetGone,
        rFolder,
        rManage,
        rGenSettings,
      ],
      {
        workflow: { items: { w1: { id: "w1", name: "기본 워크플로" } } },
        char: { items: { c1: { id: "c1", name: "서연" } } },
        doc: { items: { d1: { id: "d1", name: "시놉시스" } } },
        asset: { items: { a1: { id: "a1" } } },
      },
    );

    expect(recordJumpOf(rGen, state)).toEqual({
      viewId: "cs-generation",
      target: { recordId: "r-gen" },
    });
    expect(recordJumpOf(rWfCreate, state)).toEqual({
      viewId: "cs-workflow",
      target: { workflowId: "w1" },
    });
    expect(recordJumpOf(rWfEdit, state)).toEqual({
      viewId: "cs-workflow",
      target: { workflowId: "w1" },
    });
    expect(recordJumpOf(rCharCreate, state)).toEqual({
      viewId: "cs-character",
      target: { characterId: "c1" },
    });
    expect(recordJumpOf(rCharEdit, state)).toEqual({
      viewId: "cs-character",
      target: { characterId: "c1" },
    });
    expect(recordJumpOf(rDocCreate, state)).toEqual({
      viewId: "cs-document",
      target: { documentId: "d1" },
    });
    expect(recordJumpOf(rDocEdit, state)).toEqual({
      viewId: "cs-document",
      target: { documentId: "d1" },
    });
    expect(recordJumpOf(rDocMissing, state)).toBeNull();
    expect(recordJumpOf(rAssetOut, state)).toEqual({
      viewId: "cs-gallery",
      target: { assetId: "a1" },
    });
    expect(recordJumpOf(rAssetTag, state)).toEqual({
      viewId: "cs-gallery",
      target: { assetId: "a1" },
    });
    expect(recordJumpOf(rAssetGone, state)).toBeNull();
    expect(recordJumpOf(rFolder, state)).toEqual({ viewId: "cs-gallery", target: {} });
    expect(recordJumpOf(rManage, state)).toEqual({ viewId: "cs-manage", target: {} });
    expect(recordJumpOf(rGenSettings, state)).toEqual({ viewId: "cs-manage", target: {} });
    // Records absent from the current position (e.g. undone) return null.
    const rNotInState = makeRecord("undone", "gen.run", { workflow: "w1" });
    expect(recordJumpOf(rNotInState, state)).toBeNull();
  });

  it("resolves pending proposal jumps when targets exist", () => {
    const state = makeState([], {
      workflow: { items: { w1: { id: "w1", name: "기본" } } },
      char: { items: { c1: { id: "c1", name: "서연" } } },
      doc: { items: { d1: { id: "d1", name: "대본" } } },
      asset: { items: { a1: { id: "a1" } } },
    });
    expect(proposalJumpOf(makeProposal("p1", "gen.run", { workflow: "w1" }), state)).toEqual({
      viewId: "cs-workflow",
      target: { workflowId: "w1" },
    });
    expect(proposalJumpOf(makeProposal("p2", "char.update", { character: "c1" }), state)).toEqual({
      viewId: "cs-character",
      target: { characterId: "c1" },
    });
    expect(proposalJumpOf(makeProposal("p3", "doc.update", { doc: "대본" }), state)).toEqual({
      viewId: "cs-document",
      target: { documentId: "d1" },
    });
    expect(
      proposalJumpOf(
        makeProposal("p4", "asset.delete", {}, [{ role: "asset", ref: { asset: assetId("a1") } }]),
        state,
      ),
    ).toEqual({
      viewId: "cs-gallery",
      target: { assetId: "a1" },
    });
    expect(
      proposalJumpOf(makeProposal("p5", "asset.delete", { asset: "missing" }), state),
    ).toBeNull();
    const withCanvas = makeState([], {
      canvas: {
        order: [nodeId("n1")],
        assets: {},
        nodes: {
          n1: {
            kind: "document",
            name: null,
            versions: [recordId("r1")],
            position: { x: 40, y: 20, width: null, height: null },
          },
        },
      },
    });
    expect(
      proposalJumpOf(makeProposal("p6", "canvas.node_remove", { nodes: ["n1"] }), withCanvas),
    ).toEqual({
      viewId: "cs-canvas",
      target: { nodeId: "n1" },
    });

    const batchMove = makeRecord("rCanvasBatch", "canvas.node_position", {
      moves: [
        { node: "missing-node", x: 10, y: 20 },
        { node: "n1", x: 100, y: 200 },
      ],
    });
    const entityPlace = makeRecord("n1", "canvas.place", { kind: "document", item: "d1" });
    const withBatchCanvas = makeState([batchMove, entityPlace], {
      canvas: {
        order: [nodeId("n1")],
        assets: {},
        nodes: {
          n1: {
            kind: "document",
            name: null,
            versions: [recordId("r1")],
            position: { x: 100, y: 200, width: null, height: null },
          },
        },
      },
    });
    expect(recordJumpOf(batchMove, withBatchCanvas)).toEqual({
      viewId: "cs-canvas",
      target: { nodeId: "n1" },
    });
    expect(recordJumpOf(entityPlace, withBatchCanvas)).toEqual({
      viewId: "cs-canvas",
      target: { nodeId: "n1" },
    });

    const rClipAdd = makeRecord("rClipAdd", "timeline.clip_add", { timeline: "t1" });
    rClipAdd.report = { clips: ["cl1"] };
    const rSoundMove = makeRecord("rSoundMove", "timeline.sound_move", { sound: "sd1" });
    const rExportRunning = {
      ...makeRecord("rExpRun", "timeline.export", { timeline: "t1" }),
      status: "running" as const,
    };
    const rExportDone = makeRecord("rExpDone", "timeline.export", { timeline: "t1" }, ["mp4"]);
    const withTimeline = makeState([rClipAdd, rSoundMove, rExportRunning, rExportDone], {
      asset: { items: { mp4: { id: "mp4" } } },
      timeline: {
        timelines: [
          {
            id: "t1",
            name: "1화",
            clips: [{ id: "cl1", asset: "v1" }],
            sounds: [{ id: "sd1", asset: "a1" }],
          },
        ],
      },
    });
    expect(recordJumpOf(rClipAdd, withTimeline)).toEqual({
      viewId: "cs-timeline",
      target: { timelineId: "t1", clipId: "cl1" },
    });
    expect(recordJumpOf(rSoundMove, withTimeline)).toEqual({
      viewId: "cs-timeline",
      target: { timelineId: "t1", soundId: "sd1" },
    });
    expect(recordJumpOf(rExportRunning, withTimeline)).toEqual({
      viewId: "cs-timeline",
      target: { timelineId: "t1" },
    });
    expect(recordJumpOf(rExportDone, withTimeline)).toEqual({
      viewId: "cs-gallery",
      target: { assetId: "mp4" },
    });
    expect(
      proposalJumpOf(makeProposal("p7", "timeline.clip_remove", { clip: "cl1" }), withTimeline),
    ).toEqual({
      viewId: "cs-timeline",
      target: { timelineId: "t1", clipId: "cl1" },
    });
  });

  it("opens locations and styles in their own sub-tab of the reference view", () => {
    const rLocCreate = makeRecord("l1", "loc.create");
    const rLocEdit = makeRecord("r-loc-edit", "loc.add_references", { location: "옥상" });
    const rLocRoles = makeRecord("r-loc-roles", "loc.set_roles", {});
    const rStyleImport = makeRecord("s1", "style.import_shared", { shared_id: "sh1" });
    const rStyleEdit = makeRecord("r-style-edit", "style.update", { style: "s1" });
    const rStyleGone = makeRecord("r-style-gone", "style.update", { style: "deleted" });
    const rCharRoles = makeRecord("r-char-roles", "char.set_roles", {});
    const state = makeState(
      [rLocCreate, rLocEdit, rLocRoles, rStyleImport, rStyleEdit, rStyleGone, rCharRoles],
      {
        char: { items: { c1: { id: "c1", name: "서연" } } },
        loc: { items: { l1: { id: "l1", name: "옥상" } } },
        style: { items: { s1: { id: "s1", name: "누아르" } } },
      },
    );
    expect(recordJumpOf(rLocCreate, state)).toEqual({
      viewId: "cs-character",
      target: { locationId: "l1" },
    });
    expect(recordJumpOf(rLocEdit, state)).toEqual({
      viewId: "cs-character",
      target: { locationId: "l1" },
    });
    expect(recordJumpOf(rLocRoles, state)).toEqual({
      viewId: "cs-character",
      target: { ref: "location" },
    });
    expect(recordJumpOf(rStyleImport, state)).toEqual({
      viewId: "cs-character",
      target: { styleId: "s1" },
    });
    expect(recordJumpOf(rStyleEdit, state)).toEqual({
      viewId: "cs-character",
      target: { styleId: "s1" },
    });
    expect(recordJumpOf(rStyleGone, state)).toBeNull();
    expect(recordJumpOf(rCharRoles, state)).toEqual({
      viewId: "cs-character",
      target: { ref: "character" },
    });

    expect(proposalJumpOf(makeProposal("p1", "loc.update", { location: "옥상" }), state)).toEqual({
      viewId: "cs-character",
      target: { locationId: "l1" },
    });
    expect(proposalJumpOf(makeProposal("p2", "style.delete", { style: "s1" }), state)).toEqual({
      viewId: "cs-character",
      target: { styleId: "s1" },
    });
    expect(
      proposalJumpOf(makeProposal("p3", "loc.delete", { location: "gone" }), state),
    ).toBeNull();
  });

  it("maps a cs:<kind>/<id> reference to the view of what it names", () => {
    const run = makeRecord("r1", "gen.run");
    const state = makeState([run], {
      asset: { items: { a1: { id: "a1" } } },
      doc: { items: { d1: { id: "d1", name: "Plan" } } },
      workflow: { items: { w1: { id: "w1", name: "Flux" } } },
      char: { items: { c1: { id: "c1", name: "서연" } } },
      loc: { items: { l1: { id: "l1", name: "옥상" } } },
      style: { items: { s1: { id: "s1", name: "누아르" } } },
      timeline: { timelines: [{ id: "t1", name: "1화", clips: [], sounds: [] }] },
    });
    expect(referenceJumpOf("cs:record/r1", state)).toEqual({
      viewId: "cs-generation",
      target: { recordId: "r1" },
    });
    expect(referenceJumpOf("cs:asset/a1", state)).toEqual({
      viewId: "cs-gallery",
      target: { assetId: "a1" },
    });
    expect(referenceJumpOf("cs:document/d1", state)).toEqual({
      viewId: "cs-document",
      target: { documentId: "d1" },
    });
    expect(referenceJumpOf("cs:workflow/w1", state)).toEqual({
      viewId: "cs-workflow",
      target: { workflowId: "w1" },
    });
    expect(referenceJumpOf("cs:timeline/t1", state)).toEqual({
      viewId: "cs-timeline",
      target: { timelineId: "t1" },
    });
    expect(referenceJumpOf("cs:character/c1", state)).toEqual({
      viewId: "cs-character",
      target: { characterId: "c1" },
    });
    expect(referenceJumpOf("cs:location/l1", state)).toEqual({
      viewId: "cs-character",
      target: { locationId: "l1" },
    });
    expect(referenceJumpOf("cs:style/s1", state)).toEqual({
      viewId: "cs-character",
      target: { styleId: "s1" },
    });
    for (const gone of [
      "cs:record/r9",
      "cs:asset/a9",
      "cs:document/d9",
      "cs:timeline/t9",
      "cs:character/c9",
      "cs:spaceship/x",
      "shot 3",
    ]) {
      expect(referenceJumpOf(gone, state), gone).toBeNull();
    }
    expect(referenceJumpOf("cs:asset/a1", null)).toBeNull();
  });
});
