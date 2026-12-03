/**
 * The lookups under the operations and routes: server text on one line, choosing the place, the metadata cache, the
 * server-runs listing and the readiness check. The places are fake catalog entries; every name is made up.
 */
import { createHash } from "node:crypto";
import { fakeGraphEntry } from "@cs/catalog/testing/fake-provider";
import { MODEL_FAMILIES } from "@cs/comfy/model-families";
import { brandString } from "@deepseek-ai/dsh-brand";
import type { AssetId, RecordId } from "@cs/project/types";
import { describe, expect, it, vi } from "vitest";
import { canonicalGraph } from "./files.ts";
import {
  choosePlace,
  LookupFailure,
  Lookups,
  savedWorkflowItems,
  serverRunItems,
} from "./lookups.ts";
import { inline } from "./server-text.ts";
import { sampleGraph } from "./testing/graphs.ts";
import { lookupPlace, withSavedWorkflows } from "./testing/lookups.ts";
import type { WorkflowItem, WorkflowSlice } from "./types.ts";

/** A fake place with every lookup, answering the sample node catalog. */
const place = lookupPlace;

describe("inline", () => {
  it("puts server text on one line and cuts it with an ellipsis", () => {
    expect(inline("a\nb\r\n\tc d")).toBe("a b c d");
    expect(inline("  x  ")).toBe("x");
    expect(inline("abcdef", 4)).toBe("abc…");
    expect(Array.from(inline("가".repeat(300))).length).toBe(200);
  });
});

describe("choosePlace", () => {
  const a = place("a");
  const b = place("b");

  it("takes the named place, else the workflow's default, else the only place", () => {
    expect(choosePlace([a, b], { provider: "fake", target: "b" })).toMatchObject({ entry: b });
    expect(choosePlace([a, b], null, { provider: "fake", target: "a" })).toMatchObject({
      entry: a,
    });
    expect(choosePlace([a], undefined)).toMatchObject({
      entry: a,
      target: { provider: "fake", target: "a" },
    });
  });

  it("says why there is none, pointing at cs_gen_targets", () => {
    expect(choosePlace([], null)).toMatchObject({ entry: null, reason: "none" });
    const several = choosePlace([a, b], null);
    expect(several).toMatchObject({ entry: null, reason: "several" });
    expect(several.entry === null ? several.message : "").toContain("cs_gen_targets");
    expect(choosePlace([a], { provider: "fake", target: "gone" })).toMatchObject({
      entry: null,
      reason: "unknown",
    });
    const stale = choosePlace([a], null, { provider: "fake", target: "gone" });
    expect(stale.entry === null ? stale.message : "").toContain("default place");
  });
});

describe("Lookups", () => {
  it("keeps a metadata answer for a while, asks again after it, and keeps no failure", async () => {
    const entry = place();
    let now = 0;
    const lookups = new Lookups(
      () => [entry],
      () => now,
    );
    const read = vi.fn(() => Promise.resolve({ ss_base_model_version: "sdxl_base_v1-0" }));
    entry.modelFileMetadata = read;
    const reader = lookups.metadataReader(entry);
    if (reader === null) throw new Error("the place gives metadata");
    await reader("loras", "cs-test-a.safetensors");
    await reader("loras", "cs-test-a.safetensors");
    expect(read).toHaveBeenCalledTimes(1);
    now = 300_001;
    await reader("loras", "cs-test-a.safetensors");
    expect(read).toHaveBeenCalledTimes(2);

    const failing = vi.fn(() => Promise.reject(new Error("down")));
    entry.modelFileMetadata = failing;
    const again = lookups.metadataReader(entry);
    await expect(again?.("loras", "cs-test-b.safetensors")).rejects.toThrow("down");
    await expect(again?.("loras", "cs-test-b.safetensors")).rejects.toThrow("down");
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it("has no metadata reader for a place without the lookup", () => {
    const entry = fakeGraphEntry();
    expect(new Lookups(() => [entry]).metadataReader(entry)).toBeNull();
  });

  it("turns a failed lookup into a LookupFailure with the message on one line", async () => {
    const entry = place();
    entry.listRuns = () => Promise.reject(new Error("refused\nby the server"));
    const lookups = new Lookups(() => [entry]);
    const failure = await lookups.runs(entry, 5).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LookupFailure);
    expect(failure instanceof Error ? failure.message : "").toBe(
      "The run history of the place to run fake/local could not be read: refused by the server",
    );
  });

  it("checks readiness: missing classes and files, families and family warnings", async () => {
    const entry = place();
    entry.listModelFiles = (folder) =>
      Promise.resolve(folder === "checkpoints" ? ["cs-test-other.safetensors"] : []);
    const graph = sampleGraph();
    graph["4"] = {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: "cs-test-flux1-made-up.safetensors" },
    };
    graph["40"] = { class_type: "CsTestMissingNode", inputs: {} };
    const report = await new Lookups(() => [entry]).readiness(entry, graph);
    expect(report.ready).toBe(false);
    expect(report.missing_nodes).toEqual(["CsTestMissingNode"]);
    expect(report.missing_models).toEqual([
      { node: "4", input: "ckpt_name", file: "cs-test-flux1-made-up.safetensors" },
    ]);
    expect(report.families).toEqual([
      {
        node: "4",
        input: "ckpt_name",
        folder: "checkpoints",
        file: "cs-test-flux1-made-up.safetensors",
        intact: true,
        family: "flux1",
        family_name: "FLUX.1",
        evidence: "filename",
      },
    ]);
    expect(report.warnings.some((line) => line.startsWith("node 3.cfg: "))).toBe(true);
    // The fake place keeps no declarations.
    expect(report.declarable).toBe(false);
    expect(report.family_choices).toEqual([]);
  });

  it("tells a declared family in readiness, and offers every family where the place takes declarations", async () => {
    const entry = lookupPlace("local", true);
    const meta = vi.fn(() => Promise.resolve(null));
    entry.modelFileMetadata = meta;
    await entry.declareModelFamily?.("checkpoints", "cs-test-flux1-made-up.safetensors", "sdxl");
    const graph = sampleGraph();
    graph["4"] = {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: "cs-test-flux1-made-up.safetensors" },
    };
    const lookups = new Lookups(() => [entry]);
    const report = await lookups.readiness(entry, graph);
    expect(report.families).toEqual([
      expect.objectContaining({
        folder: "checkpoints",
        family: "sdxl",
        family_name: "SDXL",
        evidence: "declared",
      }),
    ]);
    expect(meta).not.toHaveBeenCalled();
    expect(report.declarable).toBe(true);
    expect(report.family_choices).toEqual(
      MODEL_FAMILIES.map((family) => ({ id: family.id, name: family.name })),
    );
    // A declaration is read anew each time: none is kept.
    await entry.declareModelFamily?.("checkpoints", "cs-test-flux1-made-up.safetensors", null);
    expect((await lookups.readiness(entry, graph)).families[0]?.evidence).toBe("filename");
  });
});

describe("serverRunItems", () => {
  it("lists each run's classes once, sorted, and the workflow made from the same graph", () => {
    const graph = sampleGraph();
    const blob = createHash("sha256").update(canonicalGraph(graph)).digest("hex");
    const item: WorkflowItem = {
      id: brandString<RecordId>("wf-1"),
      name: "Made",
      description: "",
      graph: brandString<AssetId>(blob),
      fields: [],
      parent: null,
      target: null,
      nodes: 7,
      created_at: "2026-11-30T00:00:00.000Z",
      updated_at: "2026-11-30T00:00:00.000Z",
    };
    const slice: WorkflowSlice = { items: { [item.id]: item } };
    const other = { "1": { class_type: "SaveImage\nX", inputs: {} } };
    expect(
      serverRunItems(
        [
          { run: "run-1", queuedAt: "2026-11-30T01:00:00.000Z", graph },
          { run: "run-2", queuedAt: null, graph: other },
        ],
        slice,
      ),
    ).toEqual([
      {
        run: "run-1",
        queued_at: "2026-11-30T01:00:00.000Z",
        nodes: Object.keys(graph).length,
        classes: [
          "CLIPTextEncode",
          "CheckpointLoaderSimple",
          "EmptyLatentImage",
          "KSampler",
          "SaveImage",
          "VAEDecode",
        ],
        imported: "wf-1",
      },
      { run: "run-2", queued_at: null, nodes: 1, classes: ["SaveImage X"], imported: null },
    ]);
  });
});

describe("the saved workflow lookups", () => {
  it("list and read through the entry under the same failure rule", async () => {
    const entry = withSavedWorkflows(place(), [["a.json", { x: 1 }]]);
    const lookups = new Lookups(() => [entry]);
    expect(await lookups.savedWorkflows(entry)).toHaveLength(1);
    expect(await lookups.savedWorkflow(entry, "a.json")).toEqual({ x: 1 });
    expect(await lookups.savedWorkflow(entry, "b.json")).toBeNull();

    entry.readSavedWorkflow = () => Promise.reject(new Error("boom"));
    await expect(lookups.savedWorkflow(entry, "a.json")).rejects.toThrow(LookupFailure);
    delete entry.listSavedWorkflows;
    await expect(lookups.savedWorkflows(entry)).rejects.toThrow("saved workflows");
  });

  it("make listing items with the time on one line and a size that is a number or null", () => {
    expect(
      savedWorkflowItems([
        { path: "my flows/a b.json", modifiedAt: "t\n1", bytes: 5 },
        { path: "d.json", modifiedAt: null, bytes: -1 },
        { path: "e.json", modifiedAt: null, bytes: Number.POSITIVE_INFINITY },
      ]),
    ).toEqual([
      { path: "my flows/a b.json", modified_at: "t 1", bytes: 5 },
      { path: "d.json", modified_at: null, bytes: null },
      { path: "e.json", modified_at: null, bytes: null },
    ]);
  });

  it("do not list a path an import could not send back whole", () => {
    const listed = savedWorkflowItems(
      [
        // A line break, a path too long to list whole, spaces at an end, a way out of the library, an encoded one.
        "a\nb.json",
        `${"c".repeat(400)}.json`,
        " lead.json",
        "../out.json",
        "x%2F..%2Fout.json",
        "not-json.txt",
        "kept.json",
      ].map((path) => ({ path, modifiedAt: null, bytes: 1 })),
    );
    expect(listed.map((item) => item.path)).toEqual(["kept.json"]);
  });
});
