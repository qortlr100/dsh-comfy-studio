import type { ProjectAsset, WireCatalogEntry, WireState } from "@cs/api/wire";
import type { AssetItem } from "@cs/asset/types";
import type { CharacterItem } from "@cs/character/types";
import type { DocItem } from "@cs/document/types";
import type { LocationItem } from "@cs/location/types";
import type { AssetId, ProjectId, ProjectRecord, RecordId, RecordStatus } from "@cs/project/types";
import type { StyleItem } from "@cs/style/types";
import type { WorkflowItem } from "@cs/workflow/types";

type Field = WorkflowItem["fields"][number];
import { describe, expect, it } from "vitest";
import { batchesOf, filterBatches, hasCutString, progressLineOf, rerunBlockOf } from "./model.ts";

// Brands are compile-time only; these guards let the fixtures carry them without a cast.
function isRecordId(text: string): text is RecordId {
  return text !== "";
}
function isAssetId(text: string): text is AssetId {
  return text !== "";
}
function isProjectId(text: string): text is ProjectId {
  return text !== "";
}
function recordId(value: string): RecordId {
  if (!isRecordId(value)) throw new Error("empty id");
  return value;
}
function assetId(value: string): AssetId {
  if (!isAssetId(value)) throw new Error("empty id");
  return value;
}
function projectId(value: string): ProjectId {
  if (!isProjectId(value)) throw new Error("empty id");
  return value;
}

function record(
  id: string,
  status: RecordStatus,
  createdAt: string,
  extra: Partial<ProjectRecord> = {},
): ProjectRecord {
  return {
    id: recordId(id),
    parents: [],
    kind: "operation",
    component: "gen",
    operation: "gen.run",
    operation_version: "1",
    actor: "user",
    surface: "view",
    turn: null,
    session: null,
    tool_call: null,
    intent: "",
    params: { workflow: "w1", count: 2 },
    inputs: [],
    outputs: [],
    based_on: null,
    supersedes: [],
    deterministic: false,
    status,
    created_at: createdAt,
    ...extra,
  };
}

function report(runs: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    workflow: "w1",
    workflow_name: "Fox",
    target: { provider: "fake", target: "one" },
    graph: "g",
    values: { "1.text": "a fox" },
    runs,
    ...extra,
  };
}

function stateOf(
  records: ProjectRecord[],
  reviews: Record<string, "pending" | "adopted" | "held"> = {},
  workflows: WorkflowItem[] = [],
  entities: {
    characters?: Pick<CharacterItem, "id" | "name">[];
    locations?: Pick<LocationItem, "id" | "name">[];
    styles?: Pick<StyleItem, "id" | "name">[];
    documents?: Pick<DocItem, "id" | "name">[];
  } = {},
): WireState {
  const items: Record<AssetId, AssetItem> = {};
  const files: ProjectAsset[] = [];
  for (const [id, review] of Object.entries(reviews)) {
    items[assetId(id)] = {
      id: assetId(id),
      origin: "output",
      record: recordId("r1"),
      added_at: "2026-01-01T00:00:00.000Z",
      review,
      folder: null,
      tags: [],
    };
    files.push({
      id: assetId(id),
      mime: "image/png",
      name: `${id}.png`,
      url: `/a?id=${id}`,
      made_by: "gen.run",
    });
  }
  const charItems: Record<string, CharacterItem> = {};
  for (const candidate of entities.characters ?? []) {
    charItems[candidate.id] = {
      id: candidate.id,
      name: candidate.name,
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
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    };
  }
  const locItems: Record<string, LocationItem> = {};
  for (const candidate of entities.locations ?? []) {
    locItems[candidate.id] = {
      id: candidate.id,
      name: candidate.name,
      summary: "",
      space: "",
      era_time: "",
      lighting: "",
      props: "",
      atmosphere: "",
      restrictions: "",
      prompt_tags: [],
      negative_tags: [],
      notes: "",
      portrait: null,
      references: [],
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    };
  }
  const styleItems: Record<string, StyleItem> = {};
  for (const candidate of entities.styles ?? []) {
    styleItems[candidate.id] = {
      id: candidate.id,
      name: candidate.name,
      summary: "",
      visual_style: "",
      color_palette: "",
      camera_lens: "",
      texture_grain: "",
      lighting_mood: "",
      restrictions: "",
      prompt_tags: [],
      negative_tags: [],
      notes: "",
      portrait: null,
      references: [],
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    };
  }
  const docItems: Record<string, DocItem> = {};
  for (const candidate of entities.documents ?? []) {
    docItems[candidate.id] = {
      id: candidate.id,
      kind: "markdown",
      name: candidate.name,
      content: null,
      chars: 0,
      url: null,
      versions: [],
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    };
  }
  return {
    project: { id: projectId("p"), title: "P", created_at: "2026-01-01T00:00:00.000Z", path: "/p" },
    head: recordId("r0"),
    tip: recordId("r0"),
    components: {
      proj: { records, stale: {}, superseded: {}, created_by: {}, proposals: {} },
      asset: { items, folders: {}, marks: {} },
      workflow: { items: Object.fromEntries(workflows.map((item) => [item.id, item])) },
      ...(entities.characters === undefined ? {} : { char: { items: charItems, roles: [] } }),
      ...(entities.locations === undefined ? {} : { loc: { items: locItems, roles: [] } }),
      ...(entities.styles === undefined ? {} : { style: { items: styleItems, roles: [] } }),
      ...(entities.documents === undefined ? {} : { doc: { items: docItems } }),
    },
    progress: {},
    assets: files,
  };
}

describe("batchesOf", () => {
  it("lists only gen.run records, newest first, with the report's runs and review states", () => {
    const done = record("r1", "done", "2026-01-01T00:00:01.000Z", {
      params: { workflow: "w1", count: 2, label: " foxes " },
      report: report([
        { run: "a", seeds: { "2.seed": 5 }, outputs: ["x1"] },
        { run: "b", seeds: {}, outputs: ["x2"], error: { code: "run_failed", message: "late" } },
      ]),
      outputs: [assetId("x1"), assetId("x2")],
    });
    const other = record("r2", "done", "2026-01-01T00:00:02.000Z", { operation: "asset.review" });
    const newer = record("r3", "running", "2026-01-01T00:00:03.000Z");
    const batches = batchesOf(stateOf([done, other, newer], { x1: "pending", x2: "adopted" }));
    expect(batches.map((batch) => batch.id)).toEqual(["r3", "r1"]);
    const [running, first] = batches;
    expect(running).toMatchObject({ status: "running", runs: [], outputs: [], workflowName: "w1" });
    expect(first).toMatchObject({
      label: "foxes",
      workflowName: "Fox",
      status: "done",
      count: 2,
      values: { "1.text": "a fox" },
      target: { provider: "fake", target: "one" },
    });
    expect(first?.runs.map((run) => run.outputs.map((output) => output.review))).toEqual([
      ["pending"],
      ["adopted"],
    ]);
    expect(first?.runs[0]?.seeds).toEqual({ "2.seed": 5 });
    expect(first?.runs[1]?.error).toEqual({ code: "run_failed", message: "late" });
  });

  it("names a cancelled record and a stopped report 'stopped', and reads the request values before a report", () => {
    const cancelled = record("r1", "cancelled", "2026-01-01T00:00:01.000Z");
    const stopped = record("r2", "done", "2026-01-01T00:00:02.000Z", {
      report: report([{ run: "a", seeds: {}, outputs: [] }], { stopped: true }),
    });
    const early = record("r3", "pending", "2026-01-01T00:00:03.000Z", {
      params: {
        workflow: "w1",
        values: { "1.text": "hi", "2.steps": 4, "3.flag": true, junk: null },
      },
    });
    const batches = batchesOf(stateOf([cancelled, stopped, early]));
    expect(batches.map((batch) => batch.status)).toEqual(["pending", "stopped", "stopped"]);
    expect(batches[0]?.values).toEqual({ "1.text": "hi", "2.steps": 4, "3.flag": true });
  });

  it("reads the report's warnings defensively", () => {
    const withWarnings = record("r1", "done", "2026-01-01T00:00:01.000Z", {
      report: report([], { warnings: ["a", 3, "", "b"] }),
    });
    const without = record("r2", "done", "2026-01-01T00:00:02.000Z", { report: report([]) });
    const malformed = record("r3", "done", "2026-01-01T00:00:03.000Z", {
      report: report([], { warnings: "nope" }),
    });
    const early = record("r4", "pending", "2026-01-01T00:00:04.000Z");
    const batches = batchesOf(stateOf([withWarnings, without, malformed, early]));
    expect(batches.map((batch) => batch.warnings)).toEqual([[], [], [], ["a", "b"]]);
  });

  it("joins media inputs with their fields and builds the call to run again", () => {
    const withMedia = record("r1", "done", "2026-01-01T00:00:01.000Z", {
      params: {
        workflow: "w1",
        count: 1,
        media_fields: ["4.image"],
        label: "x",
        stray: 1,
        target: { provider: "fake", target: "one" },
      },
      inputs: [{ role: "media", ref: { asset: assetId("m1") }, resolved_asset: assetId("m1") }],
    });
    const [batch] = batchesOf(stateOf([withMedia], { m1: "adopted" }));
    expect(batch?.media).toMatchObject([{ field: "4.image", asset: "m1" }]);
    expect(batch?.rerun).toEqual({
      params: {
        workflow: "w1",
        count: 1,
        media_fields: ["4.image"],
        label: "x",
        target: { provider: "fake", target: "one" },
      },
      inputs: [{ role: "media", ref: "m1" }],
    });
  });

  it("cannot run again from a cut value or an input with no asset", () => {
    const cut = record("r1", "done", "2026-01-01T00:00:01.000Z", {
      params: { workflow: "w1", values: { "1.text": `${"a".repeat(4000)}…` } },
    });
    const pending = record("r2", "done", "2026-01-01T00:00:02.000Z", {
      params: { workflow: "w1", target: { provider: "fake", target: "one" } },
      inputs: [{ role: "media", ref: { record: recordId("r0"), output: 0 }, resolved_asset: null }],
    });
    const [second, first] = batchesOf(stateOf([cut, pending]));
    expect(first).toMatchObject({ rerun: null, rerunBlock: "cut" });
    expect(second).toMatchObject({ rerun: null, rerunBlock: "media" });
  });
});

describe("the target of a run again", () => {
  const ONE = { provider: "fake", target: "one" };
  const TWO = { provider: "fake", target: "two" };

  it("names the target the request named, whatever the report says", () => {
    const [batch] = batchesOf(
      stateOf([
        record("r1", "done", "2026-01-01T00:00:01.000Z", {
          params: { workflow: "w1", target: ONE },
          report: report([], { target: TWO }),
        }),
      ]),
    );
    expect(batch?.target).toEqual(ONE);
    expect(batch?.rerun?.params["target"]).toEqual(ONE);
  });

  it("names the report's target when the request left it to the workflow's default", () => {
    const [batch] = batchesOf(
      stateOf([
        record("r1", "done", "2026-01-01T00:00:01.000Z", { report: report([], { target: TWO }) }),
      ]),
    );
    expect(batch?.target).toEqual(TWO);
    expect(batch?.rerun?.params["target"]).toEqual(TWO);
  });

  it("cannot run again when neither names a target", () => {
    const [batch] = batchesOf(stateOf([record("r1", "pending", "2026-01-01T00:00:01.000Z")]));
    expect(batch).toMatchObject({ target: null, rerun: null, rerunBlock: "untargeted" });
    expect(rerunBlockOf(batch ?? failing(), {}, null)).toBe("untargeted");
  });

  it("checks the catalog for the key the call names, not the workflow's current default", () => {
    const [batch] = batchesOf(
      stateOf([
        record("r1", "done", "2026-01-01T00:00:01.000Z", { report: report([], { target: ONE }) }),
      ]),
    );
    const moved = workflow({ provider: "fake", target: "two" });
    expect(rerunBlockOf(batch ?? failing(), { w1: moved }, [entry("fake", "two")])).toBe("target");
    expect(rerunBlockOf(batch ?? failing(), { w1: moved }, [entry("fake", "one")])).toBeNull();
  });
});

describe("the workflow's name", () => {
  it("falls back from the report to the project's workflow to the id", () => {
    const records = [
      record("r1", "running", "2026-01-01T00:00:01.000Z"),
      record("r2", "failed", "2026-01-01T00:00:02.000Z", {
        params: { workflow: "wgone-123456789" },
      }),
      record("r3", "done", "2026-01-01T00:00:03.000Z", {
        report: report([], { workflow_name: "Old name" }),
      }),
    ];
    const state = stateOf(records, {}, [workflow(null)]);
    expect(batchesOf(state).map((batch) => batch.workflowName)).toEqual([
      "Old name",
      "wgone-12",
      "Fox",
    ]);
  });
});

describe("hasCutString", () => {
  it("tells a cut string from one that fits, at any depth", () => {
    expect(hasCutString("a".repeat(4000))).toBe(false);
    expect(hasCutString(`${"a".repeat(3999)}…`)).toBe(true);
    expect(hasCutString(`${"a".repeat(4000)}…`)).toBe(true);
    expect(hasCutString({ a: [{ b: `${"a".repeat(4000)}…` }] })).toBe(true);
    expect(hasCutString({ a: ["short", 3] })).toBe(false);
  });
});

describe("filterBatches", () => {
  it("keeps the unfinished, the ones with outputs to review, and the failed", () => {
    const records = [
      record("r1", "done", "2026-01-01T00:00:01.000Z", {
        report: report([{ run: "a", seeds: {}, outputs: ["x1"] }]),
      }),
      record("r2", "done", "2026-01-01T00:00:02.000Z", {
        report: report([{ run: "a", seeds: {}, outputs: ["x2"] }]),
      }),
      record("r3", "failed", "2026-01-01T00:00:03.000Z", { error: { code: "x", message: "no" } }),
      record("r4", "pending", "2026-01-01T00:00:04.000Z"),
    ];
    const batches = batchesOf(stateOf(records, { x1: "pending", x2: "adopted" }));
    const ids = (filter: Parameters<typeof filterBatches>[1]) =>
      filterBatches(batches, filter).map((batch) => batch.id);
    expect(ids("all")).toEqual(["r4", "r3", "r2", "r1"]);
    expect(ids("active")).toEqual(["r4"]);
    expect(ids("failed")).toEqual(["r3"]);
    expect(ids("reviewable")).toEqual(["r1"]);
  });
});

const entry = (provider: string, target: string): WireCatalogEntry => ({
  primitive: "graph",
  provider,
  target,
  description: "",
  abilities: [],
  facts: null,
  problem: null,
});
const workflow = (target: WorkflowItem["target"]): WorkflowItem => ({
  id: recordId("w1"),
  name: "Fox",
  description: "",
  graph: assetId("g"),
  fields: [],
  parent: null,
  target,
  nodes: 1,
  created_at: "",
  updated_at: "",
});

function failing(): never {
  throw new Error("no batch");
}

describe("rerunBlockOf", () => {
  const [batch] = batchesOf(
    stateOf([
      record("r1", "done", "2026-01-01T00:00:01.000Z", {
        report: report([{ run: "a", seeds: {}, outputs: [] }]),
      }),
    ]),
  );
  if (batch === undefined) throw new Error("no batch");

  it("blocks a deleted workflow and a target the catalog lost, and nothing before the catalog is read", () => {
    expect(rerunBlockOf(batch, {}, [entry("fake", "one")])).toBe("workflow");
    expect(rerunBlockOf(batch, { w1: workflow(null) }, [entry("fake", "one")])).toBeNull();
    expect(rerunBlockOf(batch, { w1: workflow(null) }, [entry("fake", "two")])).toBe("target");
    expect(rerunBlockOf(batch, { w1: workflow(null) }, [])).toBe("target");
    expect(rerunBlockOf(batch, { w1: workflow(null) }, null)).toBeNull();
  });
});

const field = (id: string, type: Field["type"]): Field => ({
  id,
  nodeId: id.split(".")[0] ?? "",
  input: id.split(".")[1] ?? "",
  label: id,
  type,
  default: "",
});
const textOnly = [field("1.text", "text")];
const withSeedAndMedia = [
  field("1.text", "text"),
  field("2.seed", "seed"),
  field("3.image", "image"),
];
const edited = (fields: Field[], updatedAt: string): WorkflowItem => ({
  ...workflow(null),
  fields,
  updated_at: updatedAt,
});
const batchOf = (values: Record<string, string> | undefined) => {
  const [batch] = batchesOf(
    stateOf([
      record("r1", "done", "2026-01-01T00:00:10.000Z", {
        params: { workflow: "w1", target: { provider: "fake", target: "one" }, values },
      }),
    ]),
  );
  return batch ?? failing();
};

describe("rerunBlockOf: defaults", () => {
  const BEFORE = "2026-01-01T00:00:05.000Z";
  const AFTER = "2026-01-01T00:00:20.000Z";

  it("does not block when the request gave the values and the workflow changed", () => {
    const given = batchOf({ "1.text": "x" });
    expect(rerunBlockOf(given, { w1: edited(textOnly, AFTER) }, null)).toBeNull();
  });

  it("does not block a missing field when the workflow is unchanged since the request", () => {
    expect(rerunBlockOf(batchOf(undefined), { w1: edited(textOnly, BEFORE) }, null)).toBeNull();
  });

  it("blocks a missing field when the workflow changed after the request, with or without the catalog", () => {
    const bare = batchOf(undefined);
    expect(rerunBlockOf(bare, { w1: edited(textOnly, AFTER) }, null)).toBe("defaults");
    expect(rerunBlockOf(bare, { w1: edited(textOnly, AFTER) }, [entry("fake", "one")])).toBe(
      "defaults",
    );
  });

  it("does not block when only a seed or a media field is missing", () => {
    const given = batchOf({ "1.text": "x" });
    expect(rerunBlockOf(given, { w1: edited(withSeedAndMedia, AFTER) }, null)).toBeNull();
  });
});

describe("progressLineOf", () => {
  it("shows nothing for a batch that reported nothing or only a single run's queueing", () => {
    expect(progressLineOf(undefined)).toBeNull();
    expect(progressLineOf({ label: null, step: null, part: { index: 1, count: 1 } })).toBeNull();
  });

  it("keeps the label, the step with its fraction, and the run number of a batch of several", () => {
    expect(
      progressLineOf({
        label: "KSampler",
        step: { value: 1, max: 4 },
        part: { index: 2, count: 3 },
      }),
    ).toEqual({
      label: "KSampler",
      step: { value: 1, max: 4, fraction: 0.25 },
      part: { index: 2, count: 3 },
    });
    expect(progressLineOf({ label: null, step: null, part: { index: 1, count: 2 } })).toEqual({
      label: null,
      step: null,
      part: { index: 1, count: 2 },
    });
  });

  it("has no fraction for a step without a size and clamps one that overshoots", () => {
    expect(progressLineOf({ label: null, step: { value: 0, max: 0 }, part: null })?.step).toEqual({
      value: 0,
      max: 0,
      fraction: null,
    });
    expect(progressLineOf({ label: null, step: { value: 9, max: 4 }, part: null })?.step).toEqual({
      value: 9,
      max: 4,
      fraction: 1,
    });
  });
});

describe("rerun lineage handling", () => {
  it("re-resolves param-derived refs while keeping extra explicit refs and omitting retake_of/replace", () => {
    const derived = record("r1", "done", "2026-01-01T00:00:01.000Z", {
      params: {
        workflow: "w1",
        target: { provider: "fake", target: "one" },
        characters: [" Hana "],
        source_docs: ["shot list"],
        retake_of: "r0",
        replace: true,
      },
      inputs: [
        {
          role: "reference",
          ref: { workflow: recordId("w1"), version: 1 },
          resolved_asset: assetId("wf1"),
        },
        { role: "reference", ref: { character: recordId("c1"), version: 1 }, resolved_asset: null },
        {
          role: "reference",
          ref: { document: recordId("d1"), version: 2 },
          resolved_asset: assetId("doc1"),
        },
        // Explicit refs to other entities or workflows remain pinned alongside param-derived ones.
        { role: "reference", ref: { character: recordId("c2"), version: 3 }, resolved_asset: null },
        {
          role: "reference",
          ref: { document: recordId("d2"), version: 1 },
          resolved_asset: assetId("doc2"),
        },
        {
          role: "reference",
          ref: { workflow: recordId("w0"), version: 1 },
          resolved_asset: assetId("wf0"),
        },
      ],
    });
    const explicit = record("r2", "done", "2026-01-01T00:00:02.000Z", {
      params: { workflow: "w1", target: { provider: "fake", target: "one" } },
      inputs: [
        {
          role: "reference",
          ref: { character: recordId("c2"), version: 3 },
          resolved_asset: null,
        },
      ],
    });

    const [explicitBatch, derivedBatch] = batchesOf(
      stateOf([derived, explicit], {}, [], {
        characters: [
          { id: recordId("c1"), name: "Hana" },
          { id: recordId("c2"), name: "Minji" },
        ],
        documents: [
          { id: recordId("d1"), name: "Shot List" },
          { id: recordId("d2"), name: "Style Bible" },
        ],
      }),
    );
    expect(derivedBatch?.rerunBlock).toBeNull();
    expect(derivedBatch?.rerun).toEqual({
      params: {
        workflow: "w1",
        target: { provider: "fake", target: "one" },
        characters: ["c1"],
        source_docs: ["d1"],
      },
      inputs: [
        { role: "reference", ref: "c2@3" },
        { role: "reference", ref: "d2@1" },
        { role: "reference", ref: "w0@1" },
      ],
    });
    expect(explicitBatch?.rerunBlock).toBeNull();
    expect(explicitBatch?.rerun).toEqual({
      params: { workflow: "w1", target: { provider: "fake", target: "one" } },
      inputs: [{ role: "reference", ref: "c2@3" }],
    });
  });

  it("preserves original entity IDs when name-based characters, locations, styles, or source_docs are renamed or reassigned", () => {
    const batchRecord = record("r3", "done", "2026-01-01T00:00:03.000Z", {
      params: {
        workflow: "w1",
        target: { provider: "fake", target: "one" },
        characters: ["Hana"],
        locations: ["Harbor Pier"],
        styles: ["Neo-Noir"],
        source_docs: ["Shot List"],
      },
      inputs: [
        // Explicit reference comes before derived refs (`mergeRequestInputs`).
        { role: "reference", ref: { character: recordId("c2"), version: 3 }, resolved_asset: null },
        {
          role: "reference",
          ref: { document: recordId("d2"), version: 1 },
          resolved_asset: assetId("doc2"),
        },
        { role: "reference", ref: { location: recordId("l2"), version: 2 }, resolved_asset: null },
        { role: "reference", ref: { style: recordId("s2"), version: 1 }, resolved_asset: null },
        {
          role: "reference",
          ref: { workflow: recordId("w1"), version: 1 },
          resolved_asset: assetId("wf1"),
        },
        { role: "reference", ref: { character: recordId("c1"), version: 1 }, resolved_asset: null },
        { role: "reference", ref: { location: recordId("l1"), version: 1 }, resolved_asset: null },
        { role: "reference", ref: { style: recordId("s1"), version: 1 }, resolved_asset: null },
        {
          role: "reference",
          ref: { document: recordId("d1"), version: 2 },
          resolved_asset: assetId("doc1"),
        },
      ],
    });

    const [renamedBatch] = batchesOf(
      stateOf([batchRecord], {}, [], {
        // c1/l1/s1/d1 were renamed and c3/l3/s3/d3 acquired their historical names.
        characters: [
          { id: recordId("c1"), name: "Hana (Older)" },
          { id: recordId("c2"), name: "Minji" },
          { id: recordId("c3"), name: "Hana" },
        ],
        locations: [
          { id: recordId("l1"), name: "Harbor Pier (Old)" },
          { id: recordId("l2"), name: "Rooftop" },
          { id: recordId("l3"), name: "Harbor Pier" },
        ],
        styles: [
          { id: recordId("s1"), name: "Neo-Noir 1990" },
          { id: recordId("s2"), name: "Pastel" },
          { id: recordId("s3"), name: "Neo-Noir" },
        ],
        documents: [
          { id: recordId("d1"), name: "Shot List v1" },
          { id: recordId("d2"), name: "Style Bible" },
          { id: recordId("d3"), name: "Shot List" },
        ],
      }),
    );

    expect(renamedBatch?.rerun).toEqual({
      params: {
        workflow: "w1",
        target: { provider: "fake", target: "one" },
        characters: ["c1"],
        locations: ["l1"],
        styles: ["s1"],
        source_docs: ["d1"],
      },
      inputs: [
        { role: "reference", ref: "c2@3" },
        { role: "reference", ref: "d2@1" },
        { role: "reference", ref: "l2@2" },
        { role: "reference", ref: "s2@1" },
      ],
    });
  });
});

const speech = (extra: Partial<ProjectRecord> = {}): ProjectRecord =>
  record("s1", "done", "2026-01-01T00:00:05.000Z", {
    component: "speech",
    operation: "speech.synthesize",
    params: {
      text: "  Hello there, this is a rather long line that must be cut to a short title. ",
      voice: "alloy",
      speed: 1.2,
      target: { provider: "tts", target: "main" },
    },
    report: { target: { provider: "tts", target: "main" }, voice: "alloy", format: "wav" },
    outputs: [assetId("x1")],
    ...extra,
  });
const image = (extra: Partial<ProjectRecord> = {}): ProjectRecord =>
  record("i1", "running", "2026-01-01T00:00:06.000Z", {
    component: "image",
    operation: "image.generate",
    params: { prompt: "a fox", count: 2, label: "foxes", size: "1024x1024" },
    inputs: [
      { role: "images", ref: { asset: assetId("x1") }, resolved_asset: assetId("x1") },
      { role: "mask", ref: { asset: assetId("x1") }, resolved_asset: assetId("x1") },
    ],
    ...extra,
  });

describe("speech and image batches", () => {
  it("lists them with gen.run records, newest first, each with its kind", () => {
    const gen = record("g1", "done", "2026-01-01T00:00:01.000Z");
    const batches = batchesOf(stateOf([gen, speech(), image()], { x1: "pending" }));
    expect(batches.map((batch) => [batch.id, batch.kind])).toEqual([
      ["i1", "image"],
      ["s1", "speech"],
      ["g1", "workflow"],
    ]);
  });

  it("reads a speech batch: the record's outputs as one run, the report's values over the request's", () => {
    const [batch] = batchesOf(stateOf([speech()], { x1: "pending" }));
    expect(batch).toMatchObject({
      kind: "speech",
      label: null,
      workflow: "",
      workflowName: null,
      status: "done",
      target: { provider: "tts", target: "main" },
      values: { voice: "alloy", speed: 1.2, format: "wav" },
      rerun: null,
    });
    expect(batch?.text).toContain("Hello there");
    expect(batch?.runs).toHaveLength(1);
    expect(batch?.outputs.map((output) => output.review)).toEqual(["pending"]);
  });

  it("reads an unfinished image batch from its request, with its edit inputs as media", () => {
    const [batch] = batchesOf(stateOf([image()], { x1: "adopted" }));
    expect(batch).toMatchObject({
      kind: "image",
      label: "foxes",
      status: "running",
      count: 2,
      runs: [],
      values: { prompt: "a fox", size: "1024x1024", count: 2 },
    });
    expect(batch?.media.map((media) => media.field)).toEqual(["images", "mask"]);
  });

  it("never blocks a re-run: only a workflow batch has one", () => {
    const [batch] = batchesOf(stateOf([image()]));
    if (batch === undefined) throw new Error("no batch");
    expect(rerunBlockOf(batch, {}, null)).toBeNull();
  });
});
