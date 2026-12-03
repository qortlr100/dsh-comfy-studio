import type { ProjectAsset, WireState } from "@cs/api/wire";
import type {
  AssetId,
  ProjectId,
  ProjectRecord,
  Proposal,
  RecordId,
  RecordInputRef,
  RecordStatus,
  SessionId,
  TurnId,
} from "@cs/project/types";
import type { OperationInfo, ProjectFeed } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import type { ToolMeta } from "./contract.ts";
import {
  PROPOSED,
  agentTools,
  cardOf,
  delegatedProposalsOf,
  operationOfTool,
  readToolMeta,
  tailOf,
  toolNameOf,
} from "./model.ts";

// Brands are compile-time only; these guards let the fixtures carry them without a cast.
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
function assetId(value: string): AssetId {
  if (!isAssetId(value)) throw new Error("empty id");
  return value;
}
function recordId(value: string): RecordId {
  if (!isRecordId(value)) throw new Error("empty id");
  return value;
}
function projectId(value: string): ProjectId {
  if (!isProjectId(value)) throw new Error("empty id");
  return value;
}
function sessionId(value: string): SessionId {
  if (!isSessionId(value)) throw new Error("empty id");
  return value;
}
function turnId(value: string): TurnId {
  if (!isTurnId(value)) throw new Error("empty id");
  return value;
}

const OPERATIONS: readonly OperationInfo[] = [
  { name: "asset.delete", label: "에셋 삭제", agent: "propose" },
  { name: "asset.review", label: "검토 상태", agent: "run" },
  { name: "gen.run", label: "생성", agent: "by_state" },
  { name: "asset.import", label: null, agent: "none" },
];

function file(id: string, extra: Partial<ProjectAsset> = {}): ProjectAsset {
  return {
    id: assetId(id),
    mime: "image/png",
    name: `${id}.png`,
    url: `/api/cs/asset?id=${id}`,
    thumb_url: `/api/cs/asset/thumb?id=${id}`,
    made_by: null,
    ...extra,
  };
}

function record(
  id: string,
  status: RecordStatus,
  extra: Partial<ProjectRecord> = {},
): ProjectRecord {
  return {
    id: recordId(id),
    parents: [],
    kind: "operation",
    component: "asset",
    operation: "asset.review",
    operation_version: "1",
    actor: "agent",
    surface: "chat",
    turn: null,
    session: null,
    tool_call: null,
    intent: "",
    params: {},
    inputs: [],
    outputs: [],
    based_on: null,
    supersedes: [],
    deterministic: false,
    status,
    created_at: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

function proposal(id: string, extra: Partial<Proposal> = {}): Proposal {
  return {
    id: recordId(id),
    operation: "asset.delete",
    operation_version: "1",
    params: {},
    inputs: [],
    based_on: null,
    supersedes: [],
    intent: "clean up",
    session: sessionId("s1"),
    turn: turnId("1"),
    tool_call: null,
    created_at: "2026-01-01T00:00:00.000Z",
    status: "pending",
    ...extra,
  };
}

interface FeedOptions {
  records?: ProjectRecord[];
  proposals?: Proposal[];
  assets?: ProjectAsset[];
}

function stateOf(options: FeedOptions): WireState {
  const proposals: Record<RecordId, Proposal> = {};
  for (const entry of options.proposals ?? []) proposals[entry.id] = entry;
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
        records: options.records ?? [],
        stale: {},
        superseded: {},
        created_by: {},
        proposals,
      },
    },
    progress: {},
    assets: options.assets ?? [],
  };
}

function feedOf(options: FeedOptions | null = {}): ProjectFeed {
  return {
    projectId: "p",
    sessionId: "s1",
    phase: options === null ? "loading" : "ready",
    state: options === null ? null : stateOf(options),
    error: null,
    revision: 1,
  };
}

function metaOf(extra: Partial<ToolMeta> = {}): ToolMeta {
  return { record: "r1", operation: "asset.review", status: "done", outputs: [], ...extra };
}

describe("names", () => {
  it("toolNameOf and PROPOSED match the host", () => {
    expect(toolNameOf("asset.folder_delete")).toBe("cs_asset_folder_delete");
    expect(PROPOSED).toBe("proposed");
  });
  it("operationOfTool inverts toolNameOf over the registered operations", () => {
    expect(operationOfTool("cs_gen_run", OPERATIONS)?.name).toBe("gen.run");
    expect(operationOfTool("cs_nope", OPERATIONS)).toBeNull();
    expect(operationOfTool("bash", OPERATIONS)).toBeNull();
  });
  it("agentTools lists the operations an agent can call", () => {
    expect(agentTools(OPERATIONS).map((entry) => entry.tool)).toEqual([
      "cs_asset_delete",
      "cs_asset_review",
      "cs_gen_run",
    ]);
    expect(agentTools([])).toEqual([]);
  });
});

describe("readToolMeta", () => {
  const output = { role: "output", asset_id: "a1", mime: "image/png", url: "/u" };
  it("reads the host's meta and ignores extra keys", () => {
    expect(
      readToolMeta({
        record: "r1",
        tool: "gen.run",
        status: "pending",
        outputs: [output],
        cs_seen: { project: "p" },
      }),
    ).toEqual({
      record: "r1",
      operation: "gen.run",
      status: "pending",
      outputs: [{ role: "output", assetId: "a1", mime: "image/png", url: "/u" }],
    });
  });
  it("accepts an empty record (a read)", () => {
    expect(readToolMeta({ record: "", tool: "asset.list", status: "done", outputs: [] })).toEqual({
      record: "",
      operation: "asset.list",
      status: "done",
      outputs: [],
    });
  });
  it("drops outputs of another shape", () => {
    const meta = readToolMeta({
      record: "r1",
      tool: "gen.run",
      status: "done",
      outputs: [output, null, "x", { role: "o" }, { ...output, url: 3 }, 7],
    });
    expect(meta?.outputs).toHaveLength(1);
  });
  it("returns null for another shape", () => {
    expect(readToolMeta(undefined)).toBeNull();
    expect(readToolMeta(null)).toBeNull();
    expect(readToolMeta("meta")).toBeNull();
    expect(readToolMeta([])).toBeNull();
    expect(readToolMeta({})).toBeNull();
    expect(readToolMeta({ record: "r", tool: "t", status: "done" })).toBeNull();
    expect(readToolMeta({ record: "r", tool: "t", status: "done", outputs: {} })).toBeNull();
    expect(readToolMeta({ record: 1, tool: "t", status: "done", outputs: [] })).toBeNull();
    expect(readToolMeta({ record: "r", tool: null, status: "done", outputs: [] })).toBeNull();
    expect(readToolMeta({ record: "r", tool: "t", status: 2, outputs: [] })).toBeNull();
  });
});

describe("cardOf: result", () => {
  it("reads a record the state holds", () => {
    const card = cardOf(
      metaOf({ status: "pending" }),
      feedOf({
        records: [record("r1", "done", { outputs: [assetId("a1")] })],
        assets: [file("a1")],
      }),
      "s1",
      OPERATIONS,
    );
    expect(card).toEqual({
      kind: "result",
      record: "r1",
      operation: "asset.review",
      label: "검토 상태",
      status: "done",
      live: true,
      outputs: [
        {
          id: "a1",
          name: "a1.png",
          mime: "image/png",
          kind: "image",
          url: "/api/cs/asset?id=a1",
          thumbUrl: "/api/cs/asset/thumb?id=a1",
          inLibrary: false,
        },
      ],
      error: null,
      jump: null,
    });
  });
  it("gives a failed record's message", () => {
    const card = cardOf(
      metaOf(),
      feedOf({
        records: [record("r1", "failed", { error: { code: "x", message: "out of memory" } })],
      }),
      "s1",
      OPERATIONS,
    );
    expect(card).toMatchObject({ status: "failed", live: true, error: "out of memory" });
  });
  it("gives no error for a failed record without one, nor for a record that did not fail", () => {
    expect(
      cardOf(metaOf(), feedOf({ records: [record("r1", "failed")] }), "s1", OPERATIONS),
    ).toMatchObject({ error: null });
    expect(
      cardOf(
        metaOf(),
        feedOf({ records: [record("r1", "done", { error: { code: "x", message: "m" } })] }),
        "s1",
        OPERATIONS,
      ),
    ).toMatchObject({ error: null });
  });
  it("falls back to the meta's entry for an output the state does not list", () => {
    const card = cardOf(
      metaOf({
        outputs: [{ role: "output", assetId: "a2", mime: "video/mp4", url: "/v" }],
      }),
      feedOf({ records: [record("r1", "done", { outputs: [assetId("a2"), assetId("a3")] })] }),
      "s1",
      OPERATIONS,
    );
    expect(card).toMatchObject({
      live: true,
      outputs: [{ id: "a2", name: "a2", kind: "video", url: "/v", thumbUrl: null }],
    });
  });
  it("uses the meta when the state does not hold the record", () => {
    const card = cardOf(
      metaOf({
        status: "running",
        outputs: [{ role: "output", assetId: "a1", mime: "audio/wav", url: "/a" }],
      }),
      feedOf({ records: [record("r9", "done")] }),
      "s1",
      OPERATIONS,
    );
    expect(card).toEqual({
      kind: "result",
      record: "r1",
      operation: "asset.review",
      label: "검토 상태",
      status: "running",
      live: false,
      outputs: [
        {
          id: "a1",
          name: "a1",
          mime: "audio/wav",
          kind: "audio",
          url: "/a",
          thumbUrl: null,
          inLibrary: false,
        },
      ],
      error: null,
      jump: null,
    });
  });
  it("uses the meta when there is no state yet", () => {
    expect(cardOf(metaOf({ status: "failed" }), feedOf(null), "s1", OPERATIONS)).toMatchObject({
      live: false,
      status: "failed",
    });
  });
  it("treats a read (empty record) as not live and done", () => {
    const card = cardOf(
      metaOf({ record: "", operation: "asset.list" }),
      feedOf({ records: [record("r1", "failed")] }),
      "s1",
      OPERATIONS,
    );
    expect(card).toMatchObject({ record: "", live: false, status: "done", label: "asset.list" });
  });
  it("shows an unknown status as done and an unregistered operation by its name", () => {
    const card = cardOf(
      metaOf({ status: "weird", operation: "x.y" }),
      feedOf(null),
      "s1",
      OPERATIONS,
    );
    expect(card).toMatchObject({ status: "done", label: "x.y" });
  });
  it("uses the name of an operation that has no label", () => {
    const card = cardOf(metaOf({ operation: "asset.import" }), feedOf(null), "s1", OPERATIONS);
    expect(card).toMatchObject({ label: "asset.import" });
  });
});

const proposed = (id = "p1"): ToolMeta =>
  metaOf({ record: id, operation: "asset.delete", status: PROPOSED });

describe("cardOf: proposal", () => {
  it("reads a pending proposal of the same session", () => {
    const card = cardOf(
      proposed(),
      feedOf({
        proposals: [
          proposal("p1", {
            params: {},
            inputs: [{ role: "asset", ref: { asset: assetId("a1") } }],
          }),
        ],
        assets: [file("a1")],
      }),
      "s1",
      OPERATIONS,
    );
    expect(card).toMatchObject({
      kind: "proposal",
      id: "p1",
      operation: "asset.delete",
      label: "에셋 삭제",
      reason: "clean up",
      status: "pending",
      lines: [],
      result: null,
      decidable: true,
    });
    expect(card.kind === "proposal" ? card.inputs.map((asset) => asset.id) : []).toEqual(["a1"]);
  });
  it("summarizes the params of the proposed operation", () => {
    const card = cardOf(
      proposed(),
      feedOf({
        proposals: [proposal("p1", { operation: "gen.run", params: { workflow: "w1", count: 2 } })],
      }),
      "s1",
      OPERATIONS,
    );
    expect(card).toMatchObject({
      label: "생성",
      lines: [
        { label: "워크플로", value: "w1" },
        { label: "개수", value: "2" },
      ],
    });
  });
  it("is decidable only in the session of the proposal", () => {
    const feed = feedOf({ proposals: [proposal("p1")] });
    expect(cardOf(proposed(), feed, "s2", OPERATIONS)).toMatchObject({
      status: "pending",
      decidable: false,
    });
    const orphan = feedOf({ proposals: [proposal("p1", { session: null })] });
    expect(cardOf(proposed(), orphan, "s1", OPERATIONS)).toMatchObject({ decidable: false });
  });
  it("is decidable in the session that delegated to the proposing child", () => {
    const feed = feedOf({
      proposals: [
        proposal("p1", { session: sessionId("child"), parent_session: sessionId("top") }),
      ],
    });
    expect(cardOf(proposed(), feed, "top", OPERATIONS)).toMatchObject({ decidable: true });
    expect(cardOf(proposed(), feed, "child", OPERATIONS)).toMatchObject({ decidable: true });
    expect(cardOf(proposed(), feed, "s1", OPERATIONS)).toMatchObject({ decidable: false });
  });
  it("is not decidable once decided", () => {
    for (const status of ["accepted", "rejected"] as const) {
      const feed = feedOf({ proposals: [proposal("p1", { status })] });
      expect(cardOf(proposed(), feed, "s1", OPERATIONS)).toMatchObject({
        status,
        decidable: false,
      });
    }
  });
  it("carries the result of an accepted proposal", () => {
    const card = cardOf(
      proposed(),
      feedOf({
        proposals: [proposal("p1", { status: "accepted", record: recordId("r5") })],
        records: [record("r5", "done", { outputs: [assetId("a7")] })],
        assets: [file("a7")],
      }),
      "s1",
      OPERATIONS,
    );
    expect(card).toMatchObject({
      status: "accepted",
      result: {
        kind: "result",
        record: "r5",
        operation: "asset.delete",
        label: "에셋 삭제",
        status: "done",
        live: true,
        outputs: [{ id: "a7" }],
      },
    });
  });
  it("shows an accepted proposal's record the state does not hold as not live", () => {
    const card = cardOf(
      proposed(),
      feedOf({ proposals: [proposal("p1", { status: "accepted", record: recordId("r5") })] }),
      "s1",
      OPERATIONS,
    );
    expect(card).toMatchObject({ result: { record: "r5", live: false, status: "done" } });
  });
  it("has no result for a rejected proposal", () => {
    const card = cardOf(
      proposed(),
      feedOf({ proposals: [proposal("p1", { status: "rejected" })] }),
      "s1",
      OPERATIONS,
    );
    expect(card).toMatchObject({ status: "rejected", result: null });
  });
  it("takes inputs from asset refs and record-output refs, and skips the rest", () => {
    const version: RecordInputRef = { asset: assetId("a1") };
    const refs: RecordInputRef[] = [
      version,
      { record: recordId("r2"), output: 1 },
      { record: recordId("r2"), output: 5 },
      { record: recordId("rX"), output: 0 },
      { asset: assetId("ghost") },
      { asset: assetId("a1") },
    ];
    const card = cardOf(
      proposed(),
      feedOf({
        proposals: [proposal("p1", { inputs: refs.map((ref) => ({ role: "media", ref })) })],
        records: [record("r2", "done", { outputs: [assetId("a8"), assetId("a9")] })],
        assets: [file("a1"), file("a8"), file("a9")],
      }),
      "s1",
      OPERATIONS,
    );
    expect(card.kind === "proposal" ? card.inputs.map((asset) => asset.id) : null).toEqual([
      "a1",
      "a9",
    ]);
  });
  it("skips a version ref", () => {
    // Version refs come from the disk format; parse one the way the host reads it.
    const parsed: Proposal = JSON.parse(
      JSON.stringify({
        ...proposal("p1"),
        inputs: [
          { role: "v", ref: { workflow: "w1", version: 2 } },
          { role: "a", ref: { asset: "a1" } },
        ],
      }),
    );
    const card = cardOf(
      proposed(),
      feedOf({ proposals: [parsed], assets: [file("a1")] }),
      "s1",
      OPERATIONS,
    );
    expect(card.kind === "proposal" ? card.inputs.map((asset) => asset.id) : null).toEqual(["a1"]);
  });
  it("is unknown when the state has no such proposal", () => {
    const expected = {
      kind: "proposal",
      id: "p1",
      operation: "asset.delete",
      label: "에셋 삭제",
      reason: "",
      status: "unknown",
      inputs: [],
      lines: [],
      result: null,
      decidable: false,
      jump: null,
    };
    expect(cardOf(proposed(), feedOf({}), "s1", OPERATIONS)).toEqual(expected);
    expect(cardOf(proposed(), feedOf(null), "s1", OPERATIONS)).toEqual(expected);
  });
});

describe("tailOf", () => {
  it("is empty without a state", () => {
    expect(tailOf(feedOf(null), "s1", 1, OPERATIONS)).toEqual({ proposals: [], outputs: [] });
  });
  it("filters the proposals by session and turn and sorts them oldest first", () => {
    const feed = feedOf({
      proposals: [
        proposal("p3", { created_at: "2026-01-02T00:00:00.000Z" }),
        proposal("p2", { created_at: "2026-01-01T00:00:00.000Z" }),
        proposal("p1", { created_at: "2026-01-01T00:00:00.000Z" }),
        proposal("other-session", { session: sessionId("s2") }),
        proposal("other-turn", { turn: turnId("2") }),
        proposal("no-turn", { turn: null }),
      ],
    });
    const tail = tailOf(feed, "s1", 1, OPERATIONS);
    expect(tail.proposals.map((card) => card.id)).toEqual(["p1", "p2", "p3"]);
    expect(tail.proposals.every((card) => card.decidable)).toBe(true);
    expect(tailOf(feed, "s1", 2, OPERATIONS).proposals.map((card) => card.id)).toEqual([
      "other-turn",
    ]);
    expect(tailOf(feed, "s9", 1, OPERATIONS).proposals).toEqual([]);
  });
  it("builds the proposals like cardOf does", () => {
    const feed = feedOf({
      proposals: [proposal("p1", { status: "accepted", record: recordId("r5") })],
      records: [record("r5", "done")],
    });
    const [card] = tailOf(feed, "s1", 1, OPERATIONS).proposals;
    expect(card).toEqual(
      cardOf(
        metaOf({ record: "p1", operation: "asset.delete", status: PROPOSED }),
        feed,
        "s1",
        OPERATIONS,
      ),
    );
  });
  it("collects the outputs of the turn's records, each asset once, only listed ones", () => {
    const feed = feedOf({
      records: [
        record("r1", "done", {
          session: sessionId("s1"),
          turn: turnId("1"),
          outputs: [assetId("a1"), assetId("ghost")],
        }),
        record("r2", "done", {
          session: sessionId("s1"),
          turn: turnId("1"),
          outputs: [assetId("a2"), assetId("a1")],
        }),
        record("r3", "done", {
          session: sessionId("s1"),
          turn: turnId("2"),
          outputs: [assetId("a3")],
        }),
        record("r4", "done", {
          session: sessionId("s2"),
          turn: turnId("1"),
          outputs: [assetId("a4")],
        }),
        record("r5", "done", { outputs: [assetId("a5")] }),
      ],
      assets: [file("a1"), file("a2"), file("a3"), file("a4"), file("a5")],
    });
    expect(tailOf(feed, "s1", 1, OPERATIONS).outputs.map((asset) => asset.id)).toEqual([
      "a1",
      "a2",
    ]);
    expect(tailOf(feed, "s1", 3, OPERATIONS).outputs).toEqual([]);
  });

  it("sets jump and inLibrary on live result cards when targets exist", () => {
    const base = stateOf({
      records: [record("r1", "done", { operation: "gen.run", outputs: [assetId("a1")] })],
      assets: [file("a1")],
    });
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
    const feed: ProjectFeed = {
      projectId: "p",
      sessionId: "s1",
      phase: "ready",
      state: {
        ...base,
        components: {
          ...base.components,
          asset: { folders: {}, items, marks: {} },
        },
      },
      error: null,
      revision: 1,
    };
    const card = cardOf(metaOf({ record: "r1", operation: "gen.run" }), feed, "s1", OPERATIONS);
    expect(card.kind === "result" ? card.jump : null).toEqual({
      viewId: "cs-generation",
      target: { recordId: "r1" },
    });
    expect(card.kind === "result" ? card.outputs[0]?.inLibrary : null).toBe(true);
  });
});

describe("delegatedProposalsOf", () => {
  it("is empty without a state", () => {
    expect(delegatedProposalsOf(feedOf(null), "top", OPERATIONS)).toEqual([]);
  });
  it("lists the pending proposals of the sessions this chat delegated to, oldest first, decidable", () => {
    const child = { session: sessionId("child"), parent_session: sessionId("top") };
    const feed = feedOf({
      proposals: [
        proposal("late", { ...child, created_at: "2026-01-02T00:00:00.000Z" }),
        proposal("early", { ...child, turn: turnId("4") }),
        proposal("decided", { ...child, status: "accepted" }),
        proposal("other-parent", { session: sessionId("child2"), parent_session: sessionId("x") }),
        proposal("own", { session: sessionId("top") }),
      ],
    });
    const cards = delegatedProposalsOf(feed, "top", OPERATIONS);
    expect(cards.map((card) => card.id)).toEqual(["early", "late"]);
    expect(cards.every((card) => card.decidable && card.status === "pending")).toBe(true);
    expect(cards[0]).toMatchObject({ label: "에셋 삭제", reason: "clean up" });
    expect(delegatedProposalsOf(feed, "child", OPERATIONS)).toEqual([]);
  });
});
