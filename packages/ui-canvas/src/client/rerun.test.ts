import type { WireState } from "@cs/api/wire";
import type {} from "@cs/asset/types";
import type {} from "@cs/character/types";
import type {} from "@cs/workflow/types";
import type { AssetId, ProjectId, ProjectRecord, RecordId } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { buildRerunPlan, WIRE_PARAM_CHARS } from "./rerun.ts";

const assetId = (value: string): AssetId => brandString<AssetId>(value);
const projectId = (value: string): ProjectId => brandString<ProjectId>(value);
const recordId = (value: string): RecordId => brandString<RecordId>(value);

function baseRecord(fields: Partial<ProjectRecord> & { id: RecordId }): ProjectRecord {
  return {
    parents: [],
    kind: "operation",
    component: "generation",
    operation: null,
    operation_version: "1",
    actor: "user",
    surface: "view",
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
    status: "done",
    created_at: "2026-12-03T00:00:00.000Z",
    ...fields,
  };
}

function baseState(): WireState {
  const a1 = assetId("a".repeat(64));
  const c1 = recordId("c1");
  return {
    project: {
      id: projectId("p1"),
      title: "테스트",
      created_at: "2026-12-03T00:00:00.000Z",
      path: "/tmp/p1",
    },
    head: c1,
    tip: c1,
    progress: {},
    assets: [
      {
        id: a1,
        name: "ref.png",
        mime: "image/png",
        url: `/api/cs/asset?id=${a1}`,
        made_by: null,
      },
    ],
    components: {
      proj: { records: [], stale: {}, superseded: {}, created_by: {}, proposals: {} },
      char: {
        roles: [],
        items: {
          [c1]: {
            id: c1,
            name: "서연(개명됨)",
            summary: "",
            appearance: "",
            personality: "",
            background: "",
            speech_style: "",
            voice_hint: "",
            restrictions: "",
            prompt_tags: [],
            negative_tags: [],
            notes: "",
            portrait: null,
            references: [],
            created_at: "2026-12-03T00:00:00.000Z",
            updated_at: "2026-12-03T00:00:00.000Z",
          },
        },
      },
      asset: {
        items: {
          [a1]: {
            id: a1,
            review: "adopted",
            origin: "import",
            folder: null,
            tags: [],
            added_at: "2026-12-03T00:00:00.000Z",
            record: recordId("r-import"),
          },
        },
        folders: {},
        marks: {},
      },
    },
  };
}

describe("canvas rerun builder", () => {
  it("rebuilds gen.run with retake_of and resolves renamed characters without re-emitting derived refs", () => {
    const a1 = assetId("a".repeat(64));
    const plan = buildRerunPlan(
      baseRecord({
        id: recordId("g1"),
        operation: "gen.run",
        surface: "chat",
        actor: "agent",
        based_on: recordId("g0"),
        params: {
          workflow: "wf1",
          values: { "3.seed": 123 },
          characters: ["옛이름"],
          label: "1컷",
          replace: false,
        },
        inputs: [
          { role: "media", ref: { asset: a1 }, resolved_asset: a1 },
          {
            role: "reference",
            ref: { workflow: recordId("wf1"), version: 1 },
            resolved_asset: null,
          },
          {
            role: "reference",
            ref: { character: recordId("c1"), version: 1 },
            resolved_asset: null,
          },
        ],
      }),
      baseState(),
    );

    expect(plan.block).toBeNull();
    expect(plan.call).toEqual({
      operation: "gen.run",
      params: {
        workflow: "wf1",
        values: { "3.seed": 123 },
        characters: ["c1"],
        label: "1컷",
        retake_of: "g1",
        replace: false,
      },
      inputs: [{ role: "media", ref: a1 }],
      intent: "캔버스에서 재실행",
    });
  });

  it("blocks truncated parameters (UTF-16 & surrogate pairs), missing assets, and omits retake_of for blender.render", () => {
    const state = baseState();
    const exactMaxUncut = buildRerunPlan(
      baseRecord({
        id: recordId("i0"),
        component: "image",
        operation: "image.generate",
        surface: "chat",
        actor: "agent",
        params: { prompt: "x".repeat(WIRE_PARAM_CHARS) },
      }),
      state,
    );
    expect(exactMaxUncut.call?.params).toEqual({
      prompt: "x".repeat(WIRE_PARAM_CHARS),
      retake_of: "i0",
    });
    expect(exactMaxUncut.block).toBeNull();

    const longCut = buildRerunPlan(
      baseRecord({
        id: recordId("i1"),
        component: "image",
        operation: "image.generate",
        surface: "chat",
        actor: "agent",
        params: { prompt: `${"x".repeat(WIRE_PARAM_CHARS)}…` },
      }),
      state,
    );
    expect(longCut).toEqual({ call: null, block: "cut" });

    // 2,000 emoji = 4,000 UTF-16 code units + "…" (4,001 UTF-16 units, 2,001 code points).
    const emojiCut = buildRerunPlan(
      baseRecord({
        id: recordId("i2"),
        component: "speech",
        operation: "speech.synthesize",
        surface: "chat",
        actor: "agent",
        params: { text: `${"😀".repeat(2000)}…` },
      }),
      state,
    );
    expect(emojiCut).toEqual({ call: null, block: "cut" });

    // Surrogate pair avoided at offset 3,999: "a" + 1,999 emoji (3,999 UTF-16 units) + "…" = 4,000 units.
    const surrogateBoundaryCut = buildRerunPlan(
      baseRecord({
        id: recordId("i3"),
        component: "image",
        operation: "image.generate",
        surface: "chat",
        actor: "agent",
        params: { prompt: `a${"😀".repeat(1999)}…` },
      }),
      state,
    );
    expect(surrogateBoundaryCut).toEqual({ call: null, block: "cut" });

    const missingMedia = buildRerunPlan(
      baseRecord({
        id: recordId("g2"),
        operation: "gen.run",
        surface: "chat",
        actor: "agent",
        params: { workflow: "wf1" },
        inputs: [
          {
            role: "image",
            ref: { asset: assetId("f".repeat(64)) },
            resolved_asset: assetId("f".repeat(64)),
          },
        ],
      }),
      state,
    );
    expect(missingMedia).toEqual({ call: null, block: "media" });

    const blender = buildRerunPlan(
      baseRecord({
        id: recordId("b1"),
        component: "blender",
        operation: "blender.render",
        params: { engine: "cycles", width: 640, height: 360, extra: "ignored" },
      }),
      state,
    );
    expect(blender.call?.params).toEqual({ engine: "cycles", width: 640, height: 360 });
  });

  it("pins resolved report.target when params.target was omitted, and preserves explicit params.target", () => {
    const state = baseState();

    const genDefault = buildRerunPlan(
      baseRecord({
        id: recordId("g-def"),
        operation: "gen.run",
        params: { workflow: "wf1" },
        report: {
          workflow: "wf1",
          workflow_name: "테스트",
          target: { provider: "comfy-local", target: "srv-a" },
          runs: [],
        },
      }),
      state,
    );
    expect(genDefault.call?.params?.["target"]).toEqual({
      provider: "comfy-local",
      target: "srv-a",
    });

    const speechDefault = buildRerunPlan(
      baseRecord({
        id: recordId("s-def"),
        component: "speech",
        operation: "speech.synthesize",
        params: { text: "대사", voice: "alloy" },
        report: {
          target: { provider: "tts-api", target: "default" },
        },
      }),
      state,
    );
    expect(speechDefault.call?.params?.["target"]).toEqual({
      provider: "tts-api",
      target: "default",
    });

    const genExplicit = buildRerunPlan(
      baseRecord({
        id: recordId("g-exp"),
        operation: "gen.run",
        params: { workflow: "wf1", target: { provider: "comfy-local", target: "explicit" } },
        report: {
          target: { provider: "comfy-local", target: "other" },
        },
      }),
      state,
    );
    expect(genExplicit.call?.params?.["target"]).toEqual({
      provider: "comfy-local",
      target: "explicit",
    });

    const blenderWithReportTarget = buildRerunPlan(
      baseRecord({
        id: recordId("b2"),
        component: "blender",
        operation: "blender.render",
        params: { engine: "cycles" },
        report: { target: { provider: "blender", target: "local" } },
      }),
      state,
    );
    expect(blenderWithReportTarget.call?.params).toEqual({ engine: "cycles" });
  });
});
