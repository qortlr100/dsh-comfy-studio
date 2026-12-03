/**
 * The lookup operations on the real project layer, catalog and workflow service: they exist only while a place to run
 * is registered, the reads answer bounded reports and write nothing, and `workflow.import_run` is a proposal for the
 * agent that makes a workflow once accepted. The places are fake catalog entries; every name is made up.
 */
import { agentOrigin, defined, standIn, tempRoot, userOrigin } from "@cs/project/testing/support";
import { fakeGraphEntry } from "@cs/catalog/testing/fake-provider";
import { describe, expect, it } from "vitest";
import { LOOKUP_OPERATIONS, type ReadinessReport } from "./lookup-wire.ts";
import type {
  ModelFamilyReport,
  ModelFilesReport,
  NodeReport,
  ImportSavedReport,
  NodeSearchReport,
  ServerRunsReport,
  ServerSavedReport,
} from "./lookup-operations.ts";
import { fluxGraph, lookupPlace, mountLookups, withSavedWorkflows } from "./testing/lookups.ts";
import { sampleGraph, sampleUiWorkflow } from "./testing/graphs.ts";

/** The words of a description. */
function wordsOf(text: string): number {
  return text.split(/\s+/).filter((word) => word !== "").length;
}

describe("the lookup operations", () => {
  it("exist only while a place to run is registered, with their flags", async () => {
    const f = await mountLookups();
    const lookups: string[] = Object.values(LOOKUP_OPERATIONS);
    expect(f.operationNames().filter((name) => lookups.includes(name))).toEqual([]);

    const remove = f.csCatalog.register(lookupPlace());
    expect(
      f
        .operationNames()
        .filter((name) => lookups.includes(name))
        .toSorted(),
    ).toEqual(lookups.toSorted());
    for (const spec of f.csProject.listOperations()) {
      if (!lookups.includes(spec.name)) continue;
      expect(spec).toMatchObject({ component: "workflow", resource: "none" });
      expect(spec.label).toMatch(/\S/);
      expect(wordsOf(spec.description)).toBeLessThanOrEqual(90);
      if (
        spec.name === LOOKUP_OPERATIONS.importRun ||
        spec.name === LOOKUP_OPERATIONS.importSaved
      ) {
        expect(spec.agent).toBe("propose");
        expect(spec.readOnly).not.toBe(true);
      } else {
        expect(spec.readOnly).toBe(true);
      }
    }
    remove();
    expect(f.operationNames().filter((name) => lookups.includes(name))).toEqual([]);
  });

  it("searches and reads node classes, and refuses a class the place does not have", async () => {
    const f = await mountLookups();
    f.csCatalog.register(lookupPlace());
    const records = f.csProject.listRecords(f.project).length;

    const search = await f.call(LOOKUP_OPERATIONS.nodeSearch, { query: "sampler" }, true);
    const found = standIn<NodeSearchReport>(search.report);
    expect(found.target).toEqual({ provider: "fake", target: "local" });
    expect(found.matches[0]).toMatchObject({ class: "KSampler", outputs: ["LATENT"] });

    const node = standIn<NodeReport>(
      (await f.call(LOOKUP_OPERATIONS.node, { class: "CheckpointLoaderSimple" }, true)).report,
    );
    expect(node.outputs.map((output) => output.type)).toEqual(["MODEL", "CLIP", "VAE"]);
    expect(node.inputs[0]).toMatchObject({ name: "ckpt_name", type: "COMBO", required: true });

    await expect(f.call(LOOKUP_OPERATIONS.node, { class: "toString" }, true)).rejects.toThrow(
      "cs_workflow_node_search",
    );
    expect(f.csProject.listRecords(f.project)).toHaveLength(records);
  });

  it("refuses with a sentence when there are several places and none is named", async () => {
    const f = await mountLookups();
    f.csCatalog.register(lookupPlace("a"));
    f.csCatalog.register(lookupPlace("b"));
    await expect(f.call(LOOKUP_OPERATIONS.nodeSearch, { query: "x" }, true)).rejects.toThrow(
      "cs_gen_targets",
    );
    const named = await f.call(
      LOOKUP_OPERATIONS.nodeSearch,
      { query: "x", target: { provider: "fake", target: "b" } },
      true,
    );
    expect(standIn<NodeSearchReport>(named.report).target.target).toBe("b");
  });

  it("refuses a lookup the place does not give", async () => {
    const f = await mountLookups();
    const entry = lookupPlace();
    delete entry.listRuns;
    f.csCatalog.register(entry);
    await expect(f.call(LOOKUP_OPERATIONS.serverRuns, {}, true)).rejects.toThrow(
      "keeps no run history",
    );
  });

  it("lists model files with a query and groups base models by family", async () => {
    const f = await mountLookups();
    const entry = lookupPlace();
    entry.listModelFiles = () =>
      Promise.resolve([
        "cs-test-flux1-a.safetensors",
        "cs-test-sdxl-b.safetensors",
        "cs-test-plain.safetensors",
      ]);
    f.csCatalog.register(entry);
    const all = standIn<ModelFilesReport>(
      (await f.call(LOOKUP_OPERATIONS.modelFiles, { folder: "checkpoints" }, true)).report,
    );
    expect(all.total).toBe(3);
    expect(all.families?.map((group) => group.family).toSorted()).toEqual(["flux1", "sdxl"]);
    const some = standIn<ModelFilesReport>(
      (
        await f.call(
          LOOKUP_OPERATIONS.modelFiles,
          { folder: "checkpoints", query: "SDXL", limit: 1 },
          true,
        )
      ).report,
    );
    expect(some.files).toEqual(["cs-test-sdxl-b.safetensors"]);
    await expect(
      f.call(LOOKUP_OPERATIONS.modelFiles, { folder: "../etc" }, true),
    ).rejects.toMatchObject({ code: "invalid_params" });
  });

  it("groups the listed files by the family the user declared before the one their name tells", async () => {
    const f = await mountLookups();
    const entry = fakeGraphEntry({ target: "local", lookups: true, declarable: true });
    entry.listModelFiles = () =>
      Promise.resolve(["cs-test-flux1-a.safetensors", "cs-test-plain.safetensors"]);
    await entry.declareModelFamily?.("checkpoints", "cs-test-plain.safetensors", "sdxl");
    await entry.declareModelFamily?.("checkpoints", "cs-test-flux1-a.safetensors", "chroma");
    f.csCatalog.register(entry);
    const report = standIn<ModelFilesReport>(
      (await f.call(LOOKUP_OPERATIONS.modelFiles, { folder: "checkpoints" }, true)).report,
    );
    expect(report.families).toEqual([
      { family: "chroma", family_name: "Chroma", files: ["cs-test-flux1-a.safetensors"] },
      { family: "sdxl", family_name: "SDXL", files: ["cs-test-plain.safetensors"] },
    ]);
  });

  it("tells the agent a family the user declared, and says whether the place takes declarations", async () => {
    const f = await mountLookups();
    const entry = lookupPlace("local", true);
    await entry.declareModelFamily?.("checkpoints", "cs-test-flux1-made-up.safetensors", "sdxl");
    f.csCatalog.register(entry);
    const workflow = await f.makeWorkflow(fluxGraph());
    const ready = standIn<ReadinessReport>(
      (await f.call(LOOKUP_OPERATIONS.readiness, { workflow }, true)).report,
    );
    expect(ready.families).toEqual([
      expect.objectContaining({ folder: "checkpoints", family: "sdxl", evidence: "declared" }),
    ]);
    expect(ready.declarable).toBe(true);
    expect(ready.family_choices.length).toBeGreaterThan(1);
    const family = standIn<ModelFamilyReport>(
      (await f.call(LOOKUP_OPERATIONS.modelFamily, { workflow }, true)).report,
    );
    expect(family.lines.join("\n")).toContain("SDXL (set by the user)");
  });

  it("checks readiness and tells families for a workflow", async () => {
    const f = await mountLookups();
    f.csCatalog.register(lookupPlace());
    const workflow = await f.makeWorkflow(fluxGraph());
    const ready = await f.call(LOOKUP_OPERATIONS.readiness, { workflow }, true);
    expect(ready.report).toMatchObject({
      target: { provider: "fake", target: "local" },
      ready: false,
      missing_nodes: ["CsTestMissingNode"],
    });
    const family = standIn<ModelFamilyReport>(
      (await f.call(LOOKUP_OPERATIONS.modelFamily, { workflow }, true)).report,
    );
    expect(family.lines.join("\n")).toContain("FLUX.1");
    // The fake place answers no metadata for the file, so its name tells the family.
    expect(family.lines.join("\n")).toContain("from the file name");

    const plain = await f.makeWorkflow(sampleGraph(), "Plain");
    const none = standIn<ModelFamilyReport>(
      (await f.call(LOOKUP_OPERATIONS.modelFamily, { workflow: plain }, true)).report,
    );
    expect(none.lines.length).toBeGreaterThan(0);
  });

  it("lists server runs and imports one: a proposal for the agent, a workflow once accepted", async () => {
    const f = await mountLookups();
    const entry = lookupPlace();
    f.csCatalog.register(entry);
    // A run the fake server remembers once it is queued.
    for await (const event of entry.run(
      { graph: sampleGraph(), media: [] },
      { dir: tempRoot(), assets: f.csProject.assets(), signal: new AbortController().signal },
    )) {
      if (event.kind === "queued") break;
    }
    const runs = standIn<ServerRunsReport>(
      (await f.call(LOOKUP_OPERATIONS.serverRuns, {}, true)).report,
    ).runs;
    expect(runs).toHaveLength(1);
    const run = defined(runs[0], "the run").run;
    expect(runs[0]?.imported).toBeNull();

    const proposal = await f.csProject.propose({
      ...agentOrigin(),
      project: f.project,
      operation: LOOKUP_OPERATIONS.importRun,
      params: { run },
      inputs: [],
    });
    expect(proposal.params?.["params"]).toMatchObject({
      run,
      target: { provider: "fake", target: "local" },
    });
    expect(Object.keys(f.state().components.workflow?.items ?? {})).toEqual([]);
    const outcome = await f.csProject.decideProposal(
      f.project,
      proposal.id,
      "accept",
      userOrigin(),
    );
    const made = defined(outcome.result?.record, "the import record");
    expect(made.status).toBe("done");
    const item = f.state().components.workflow?.items[made.id];
    expect(item).toMatchObject({
      name: `Run ${run.slice(0, 8)}`,
      target: { provider: "fake", target: "local" },
      nodes: Object.keys(sampleGraph()).length,
    });
    expect(item?.fields.length).toBeGreaterThan(0);

    const after = standIn<ServerRunsReport>(
      (await f.call(LOOKUP_OPERATIONS.serverRuns, {}, true)).report,
    ).runs;
    expect(after[0]?.imported).toBe(made.id);

    const direct = await f.call(LOOKUP_OPERATIONS.importRun, { run, name: "Mine" });
    expect(direct.record?.status).toBe("done");
    const missing = await f.call(LOOKUP_OPERATIONS.importRun, { run: "no-such-run" });
    expect(missing.record).toMatchObject({ status: "failed", error: { code: "run_not_found" } });
  });

  it("lists the saved workflows with a query and a limit, and refuses a place without a library", async () => {
    const f = await mountLookups();
    const entry = lookupPlace();
    delete entry.listSavedWorkflows;
    f.csCatalog.register(entry);
    await expect(f.call(LOOKUP_OPERATIONS.serverSaved, {}, true)).rejects.toThrow(
      "no saved workflow library",
    );
    withSavedWorkflows(entry, [
      ["Portraits/Cat.json", sampleUiWorkflow()],
      ["dog.json", sampleUiWorkflow()],
      ["Portraits/DOG-two.json", sampleUiWorkflow()],
    ]);
    const records = f.csProject.listRecords(f.project).length;
    const all = standIn<ServerSavedReport>(
      (await f.call(LOOKUP_OPERATIONS.serverSaved, {}, true)).report,
    );
    expect(all.target).toEqual({ provider: "fake", target: "local" });
    expect(all.total).toBe(3);
    expect(all.workflows.map((file) => file.path)).toEqual([
      "Portraits/Cat.json",
      "dog.json",
      "Portraits/DOG-two.json",
    ]);
    expect(all.workflows[0]).toMatchObject({ modified_at: "2026-11-30T10:00:00Z", bytes: 100 });
    const dogs = standIn<ServerSavedReport>(
      (await f.call(LOOKUP_OPERATIONS.serverSaved, { query: "dog", limit: 1 }, true)).report,
    );
    expect(dogs.total).toBe(2);
    expect(dogs.workflows.map((file) => file.path)).toEqual(["dog.json"]);
    expect(f.csProject.listRecords(f.project)).toHaveLength(records);
  });

  it("does not list a saved workflow whose path has a line break, and drops a size that is not a number", async () => {
    const f = await mountLookups();
    const entry = lookupPlace();
    f.csCatalog.register(entry);
    entry.listSavedWorkflows = () =>
      Promise.resolve([
        { path: "a\nb.json", modifiedAt: null, bytes: 1 },
        { path: "a b.json", modifiedAt: null, bytes: Number.NaN },
      ]);
    const report = standIn<ServerSavedReport>(
      (await f.call(LOOKUP_OPERATIONS.serverSaved, {}, true)).report,
    );
    expect(report.workflows).toEqual([{ path: "a b.json", modified_at: null, bytes: null }]);
  });

  it("makes a workflow from a saved UI document as a proposal the user accepts", async () => {
    const f = await mountLookups();
    f.csCatalog.register(
      withSavedWorkflows(lookupPlace(), [["Folder/My flow.json", sampleUiWorkflow()]]),
    );

    const proposal = await f.csProject.propose({
      ...agentOrigin(),
      project: f.project,
      operation: LOOKUP_OPERATIONS.importSaved,
      params: { path: "Folder/My flow.json" },
      inputs: [],
    });
    expect(proposal.params?.["params"]).toMatchObject({
      path: "Folder/My flow.json",
      target: { provider: "fake", target: "local" },
    });
    expect(Object.keys(f.state().components.workflow?.items ?? {})).toEqual([]);
    const outcome = await f.csProject.decideProposal(
      f.project,
      proposal.id,
      "accept",
      userOrigin(),
    );
    const made = defined(outcome.result?.record, "the import record");
    expect(made.status).toBe("done");
    const item = f.state().components.workflow?.items[made.id];
    expect(item).toMatchObject({
      name: "My flow",
      target: { provider: "fake", target: "local" },
      nodes: 2,
    });
    expect(item?.fields.length).toBeGreaterThan(0);
    const report = standIn<ImportSavedReport>(made.report);
    expect(report).toMatchObject({ path: "Folder/My flow.json", nodes: 2 });
    expect(report.notes).toEqual(expect.any(Array));
    const stored = standIn<Record<string, { class_type: string; inputs: Record<string, unknown> }>>(
      JSON.parse(
        new TextDecoder().decode(f.csProject.assets().read(defined(item, "the item").graph)),
      ),
    );
    expect(stored["2"]).toMatchObject({
      class_type: "CLIPTextEncode",
      inputs: { text: "a dog", clip: ["1", 1] },
    });
  });

  it("takes a saved file that is a graph already, and names it as asked", async () => {
    const f = await mountLookups();
    f.csCatalog.register(withSavedWorkflows(lookupPlace(), [["api.json", sampleGraph()]]));
    const made = await f.call(LOOKUP_OPERATIONS.importSaved, { path: "api.json", name: "Mine" });
    expect(made.record?.status).toBe("done");
    expect(standIn<ImportSavedReport>(made.record?.report)).toMatchObject({
      name: "Mine",
      nodes: Object.keys(sampleGraph()).length,
      notes: [],
    });
  });

  it("falls back to a fixed name when the file name makes none", async () => {
    const f = await mountLookups();
    f.csCatalog.register(withSavedWorkflows(lookupPlace(), [["dir/.json", sampleGraph()]]));
    const made = await f.call(LOOKUP_OPERATIONS.importSaved, { path: "dir/.json" });
    expect(standIn<ImportSavedReport>(made.record?.report).name).toBe("Saved workflow");
  });

  it("fails with a reason for a missing file, a document it cannot convert and a place that fails", async () => {
    const f = await mountLookups();
    const entry = withSavedWorkflows(lookupPlace(), [
      ["unknown.json", sampleUiWorkflow("CsTestNoSuchNode")],
      ["broken.json", { not: "a workflow" }],
    ]);
    f.csCatalog.register(entry);
    const missing = await f.call(LOOKUP_OPERATIONS.importSaved, { path: "gone.json" });
    expect(missing.record).toMatchObject({ status: "failed", error: { code: "saved_not_found" } });
    const unknown = await f.call(LOOKUP_OPERATIONS.importSaved, { path: "unknown.json" });
    expect(unknown.record).toMatchObject({ status: "failed", error: { code: "cannot_convert" } });
    expect(unknown.record?.error?.message).toContain("CsTestNoSuchNode");
    const broken = await f.call(LOOKUP_OPERATIONS.importSaved, { path: "broken.json" });
    expect(broken.record).toMatchObject({ status: "failed", error: { code: "invalid_graph" } });
    entry.readSavedWorkflow = () => Promise.reject(new Error("down"));
    const down = await f.call(LOOKUP_OPERATIONS.importSaved, { path: "unknown.json" });
    expect(down.record).toMatchObject({ status: "failed", error: { code: "lookup_failed" } });
    expect(Object.keys(f.state().components.workflow?.items ?? {})).toEqual([]);
  });

  it("refuses to import from a place that lacks the library or the node catalog", async () => {
    const f = await mountLookups();
    const entry = withSavedWorkflows(lookupPlace(), [["a.json", sampleGraph()]]);
    delete entry.nodeCatalog;
    f.csCatalog.register(entry);
    await expect(f.call(LOOKUP_OPERATIONS.importSaved, { path: "a.json" })).rejects.toThrow(
      "node catalog",
    );
  });
});
