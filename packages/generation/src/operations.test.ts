/**
 * The generation operations on the real project layer, catalog and workflow component, with fake `graph` entries: the
 * operation table, a batch that runs to its end, the refusals that write no record, how a batch ends when runs fail or
 * are stopped, the agent's call under the project setting, the three reads, and a batch resumed from its checkpoint
 * after a restart (`execute` called directly, once per "process").
 */
import { agentOrigin, defined, standIn, tempRoot, userOrigin } from "@cs/project/testing/support";
import { fakeGraphEntry, type FakeGraphEntry } from "@cs/catalog/testing/fake-provider";
import type { AssetId, OperationResult, RecordId, RecordProgress } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it, vi } from "vitest";
import { graphWithImage, mount, type Mounted } from "./testing/mount.ts";
import {
  GEN_OPERATIONS,
  type GenGetReport,
  type GenListReport,
  type GenRunReport,
} from "./types.ts";

/** The words of a description. */
function wordsOf(text: string): number {
  return text.split(/\s+/).filter((word) => word !== "").length;
}

/** @returns an entry that fails its first run with `message` and runs the following ones as `entry` does. */
function failFirst(entry: FakeGraphEntry, message: string): FakeGraphEntry {
  const run = entry.run.bind(entry);
  let calls = 0;
  entry.run = (request, options) => {
    calls += 1;
    if (calls > 1) return run(request, options);
    return {
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error(message)) }),
    };
  };
  return entry;
}

/** The report of a finished record as the test reads it. */
function reportOf(f: Mounted, record: RecordId): GenRunReport {
  return standIn<GenRunReport>(
    defined(f.csProject.getRecord(f.project, record).report, "the report"),
  );
}

/** Mount with one fake entry and one workflow. */
async function mountWithEntry(options: Parameters<typeof fakeGraphEntry>[0] = {}) {
  const f = await mount();
  const entry = fakeGraphEntry(options);
  f.register(entry);
  const workflow = await f.makeWorkflow();
  return { f, entry, workflow };
}

describe("the operation table", () => {
  it("registers the four operations always and gen.run while the catalog serves graph", async () => {
    const f = await mount();
    const names = (): string[] => f.operationNames().filter((name) => name.startsWith("gen."));
    expect(names().toSorted()).toEqual(["gen.get", "gen.list", "gen.settings", "gen.targets"]);

    const removeA = f.register(fakeGraphEntry({ target: "a" }));
    const removeB = f.register(fakeGraphEntry({ target: "b" }));
    expect(names()).toContain("gen.run");
    removeA();
    expect(names()).toContain("gen.run");
    removeB();
    expect(names()).not.toContain("gen.run");
    expect(names()).toHaveLength(4);
  });

  it("declares the flags, the agent calls and the descriptions", async () => {
    const f = await mount();
    f.register(fakeGraphEntry());
    const spec = (name: string) =>
      defined(
        f.csProject.listOperations().find((candidate) => candidate.name === name),
        name,
      );

    const run = spec(GEN_OPERATIONS.run);
    expect(run).toMatchObject({
      component: "gen",
      version: "1",
      resource: "gpu",
      background: true,
      deterministic: false,
      resumable: true,
      pipelineStage: "production",
    });
    expect(run.inputs["media"]).toMatchObject({ type: "any", many: true });
    expect(run.inputs["media"]?.required).toBeUndefined();
    expect(run.outputs).toEqual([{ role: "output", type: "any" }]);
    const agent = run.agent;
    if (typeof agent !== "function") throw new Error("gen.run needs an agent function");
    expect(agent(f.state())).toBe("propose");
    await f.call(GEN_OPERATIONS.settings, { agent_run: true });
    expect(agent(f.state())).toBe("run");

    expect(spec(GEN_OPERATIONS.settings)).toMatchObject({
      agent: "none",
      outsideHistory: true,
      resource: "none",
    });
    for (const name of [GEN_OPERATIONS.targets, GEN_OPERATIONS.list, GEN_OPERATIONS.get]) {
      expect(spec(name)).toMatchObject({ readOnly: true, resource: "none" });
    }
    for (const name of [GEN_OPERATIONS.settings, GEN_OPERATIONS.targets, GEN_OPERATIONS.list]) {
      expect(spec(name).pipelineStage).toBeUndefined();
    }
    for (const name of Object.values(GEN_OPERATIONS)) {
      expect(wordsOf(spec(name).description)).toBeLessThanOrEqual(110);
      expect(spec(name).label).toBeDefined();
    }
  });
});

describe("gen.run", () => {
  it("answers pending at once, then ends done with the outputs imported and a report", async () => {
    const { f, entry, workflow } = await mountWithEntry({ outputs: 2 });

    const queued = defined((await f.run({ workflow, values: { "6.text": "a red fox" } })).record);
    expect(queued.status).toBe("pending");
    await f.csProject.wait(f.project, [queued.id]);
    const record = f.csProject.getRecord(f.project, queued.id);

    expect(record.status).toBe("done");
    expect(record.outputs).toHaveLength(2);
    expect(f.assets.get(defined(record.outputs[0]))).toMatchObject({
      mime: "image/png",
      name: "fake-1-1.png",
    });
    const report = reportOf(f, record.id);
    expect(report).toMatchObject({
      workflow,
      workflow_name: "Flow",
      target: { provider: "fake", target: "one" },
      values: { "6.text": "a red fox" },
    });
    expect(report.runs).toHaveLength(1);
    expect(report.runs[0]).toMatchObject({ run: "fake-run-1", outputs: record.outputs });
    expect(Object.keys(report.runs[0]?.seeds ?? {})).toEqual(["3.seed"]);
    // The prepared graph is a blob; the entry got the values and the drawn seed.
    const blob = standIn<Record<string, { inputs: Record<string, unknown> }>>(
      JSON.parse(new TextDecoder().decode(f.assets.read(report.graph))),
    );
    expect(blob["6"]?.inputs["text"]).toBe("a red fox");
    expect(entry.runs[0]?.graph["6"]?.inputs["text"]).toBe("a red fox");
    expect(entry.runs[0]?.graph["3"]?.inputs["seed"]).toBe(report.runs[0]?.seeds["3.seed"]);
  });

  it("runs count times with distinct seeds and puts every output on the record", async () => {
    const { f, entry, workflow } = await mountWithEntry();

    const record = await f.runToEnd({ workflow, count: 3, label: "three" });

    expect(record.status).toBe("done");
    expect(record.outputs).toHaveLength(3);
    expect(entry.runs).toHaveLength(3);
    const runs = reportOf(f, record.id).runs;
    expect(runs.map((run) => run.run)).toEqual(["fake-run-1", "fake-run-2", "fake-run-3"]);
    expect(new Set(runs.map((run) => run.seeds["3.seed"])).size).toBe(3);
    expect(runs.flatMap((run) => run.outputs)).toEqual(record.outputs);
  });

  it("reports the progress of each run: queued, then the node and its step, as run i of n", async () => {
    const { f, entry, workflow } = await mountWithEntry();
    // What the project layer holds for the record each time the batch has taken an event.
    const seen: Array<Record<string, unknown>> = [];
    const run = entry.run.bind(entry);
    entry.run = (request, options) => {
      const inner = run(request, options);
      return (async function* () {
        for await (const event of inner) {
          yield event;
          const held = Object.values(f.csProject.progressOf(f.project));
          seen.push({ event: event.kind, progress: held[0] ?? null });
        }
      })();
    };

    await f.runToEnd({ workflow, count: 2 });

    const progress = seen.filter((row) => row.event === "queued" || row.event === "progress");
    const node = entry.runs[0]?.graph;
    const first = Object.keys(node ?? {})[0] ?? "";
    const title = node?.[first]?._meta?.title ?? node?.[first]?.class_type ?? null;
    expect(progress.map((row) => row.progress)).toEqual([
      { label: null, step: null, part: { index: 1, count: 2 } },
      { label: title, step: { value: 1, max: 2 }, part: { index: 1, count: 2 } },
      { label: null, step: null, part: { index: 2, count: 2 } },
      { label: title, step: { value: 1, max: 2 }, part: { index: 2, count: 2 } },
    ]);
    expect(title).not.toBeNull();
  });

  it("keeps a given seed for the first run only", async () => {
    const { f, workflow } = await mountWithEntry();

    const record = await f.runToEnd({ workflow, count: 2, values: { "3.seed": 42 } });

    const [first, second] = reportOf(f, record.id).runs;
    expect(first?.seeds["3.seed"]).toBe(42);
    expect(second?.seeds["3.seed"]).not.toBe(42);
  });

  it("uploads a media input through the asset reader and leaves the request's graph unchanged", async () => {
    const { f, entry, workflow } = await mountWithEntry();
    const image = f.upload("source pixels");

    const record = await f.runToEnd(
      { workflow, media_fields: ["10.image"] },
      { media: [{ asset: image }] },
    );

    expect(record.status).toBe("done");
    expect(entry.uploads).toEqual([{ asset: image, name: "ref.png", bytes: 13 }]);
    expect(entry.runs[0]?.graph["10"]?.inputs["image"]).toBe("example.png");
    expect(entry.runs[0]?.media).toEqual([{ node: "10", input: "image", asset: image }]);
    expect(record.inputs[0]?.resolved_asset).toBe(image);
  });

  it("takes a media input that names the output of an earlier step", async () => {
    const { f, entry, workflow } = await mountWithEntry();
    const first = await f.runToEnd({ workflow });

    const second = await f.runToEnd(
      { workflow, media_fields: ["10.image"] },
      { media: [{ record: first.id, output: 0 }] },
    );

    expect(second.status).toBe("done");
    expect(entry.uploads).toHaveLength(1);
    expect(entry.uploads[0]?.asset).toBe(first.outputs[0]);
  });

  it("queues behind a generation that has not finished when a media input names its output", async () => {
    const held = Promise.withResolvers<void>();
    const { f, entry, workflow } = await mountWithEntry({ hold: held.promise });
    const first = defined((await f.run({ workflow })).record);
    await vi.waitFor(() => {
      expect(entry.runs).toHaveLength(1);
    });

    // The first generation has no output yet: the call is taken and waits for it.
    const second = defined(
      (
        await f.run(
          { workflow, media_fields: ["10.image"] },
          { media: [{ record: first.id, output: 0 }] },
        )
      ).record,
    );
    expect(second.status).toBe("pending");
    held.resolve();
    await f.csProject.wait(f.project, [first.id, second.id]);

    const made = f.csProject.getRecord(f.project, first.id);
    expect(f.csProject.getRecord(f.project, second.id).status).toBe("done");
    expect(entry.uploads).toHaveLength(1);
    expect(entry.uploads[0]?.asset).toBe(made.outputs[0]);
    // An output a finished step does not have is still refused before anything is queued.
    await expect(
      f.run({ workflow, media_fields: ["10.image"] }, { media: [{ record: first.id, output: 5 }] }),
    ).rejects.toMatchObject({ code: "invalid_inputs" });
  });

  it("applies the patch to this run only", async () => {
    const { f, entry, workflow } = await mountWithEntry();

    await f.runToEnd({
      workflow,
      ops: [{ op: "set", node: "6", input: "text", value: "patched" }],
    });

    expect(entry.runs[0]?.graph["6"]?.inputs["text"]).toBe("patched");
    expect(f.state().components.workflow?.items[workflow]?.nodes).toBe(8);
    const unpatched = await f.runToEnd({ workflow });
    expect(unpatched.status).toBe("done");
    expect(entry.runs[1]?.graph["6"]?.inputs["text"]).toBe("a cat");
  });

  it("passes the places of the media inputs and the graph to validate", async () => {
    const { f, entry, workflow } = await mountWithEntry();
    const validate = vi.spyOn(entry, "validate");
    const image = f.upload("pixels");

    await f.runToEnd({ workflow, media_fields: ["10.image"] }, { media: [{ asset: image }] });

    expect(validate).toHaveBeenCalledTimes(1);
    expect(validate.mock.calls[0]?.[0].media).toEqual([{ node: "10", input: "image" }]);
    expect(validate.mock.calls[0]?.[0].graph["10"]?.inputs["image"]).toBe("example.png");
  });

  it("summarizes a queued and a finished batch", async () => {
    const { f, workflow } = await mountWithEntry({ outputs: 2 });
    const spec = defined(
      f.csProject.listOperations().find((candidate) => candidate.name === GEN_OPERATIONS.run),
    );

    const queued = defined((await f.run({ workflow, count: 2, label: "Batch" })).record);
    expect(spec.summarize(queued)).toBe('queued "Batch" (2 runs)');
    await f.csProject.wait(f.project, [queued.id]);

    expect(spec.summarize(f.csProject.getRecord(f.project, queued.id))).toBe(
      'ran "Batch": 4 outputs from 2 of 2 runs',
    );
    const plain = await f.runToEnd({ workflow });
    expect(spec.summarize(plain)).toBe('ran "Flow": 2 outputs from 1 of 1 run');
  });

  it("reports the family warnings of the graph it ran, and none for a graph that has none", async () => {
    const f = await mount();
    f.register(fakeGraphEntry());
    const graph = graphWithImage();
    graph["4"] = {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: "cs-test-flux1-made-up.safetensors" },
    };
    const flux = await f.makeWorkflow({ graph, name: "Flux" });
    const plain = await f.makeWorkflow();

    const warned = await f.runToEnd({ workflow: flux });
    expect(warned.status).toBe("done");
    const warnings = reportOf(f, warned.id).warnings ?? [];
    expect(
      warnings.some((line) => line.startsWith("node 3.cfg: ") && line.includes("FLUX.1")),
    ).toBe(true);
    const got = await f.call(GEN_OPERATIONS.get, { record: warned.id });
    expect(standIn<GenGetReport>(got.report).warnings).toEqual(warnings);

    const quiet = await f.runToEnd({ workflow: plain });
    expect(reportOf(f, quiet.id).warnings).toBeUndefined();
  });
});

/** Run `params`, expect the refusal, and expect that no record was written. */
async function refuses(
  f: Mounted,
  params: Record<string, unknown>,
  code: string,
  message: string,
  options: Parameters<Mounted["run"]>[1] = {},
): Promise<void> {
  const before = f.csProject.listRecords(f.project).length;
  await expect(f.run(params, options)).rejects.toMatchObject({ code });
  await expect(f.run(params, options)).rejects.toThrow(message);
  expect(f.csProject.listRecords(f.project)).toHaveLength(before);
}

describe("refusals that write no record", () => {
  it("refuses what the plan refuses", async () => {
    const { f, entry, workflow } = await mountWithEntry();

    await refuses(f, { workflow: "nope" }, "invalid_params", "Unknown workflow");
    await refuses(f, { workflow, values: { "3.steps": "many" } }, "invalid_params", "3.steps");
    await refuses(f, { workflow, count: 5 }, "invalid_params", "'count'");
    await refuses(f, { workflow, media_fields: ["10.image"] }, "invalid_params", "no media inputs");
    await refuses(
      f,
      { workflow, ops: [{ op: "remove", node: "6" }] },
      "invalid_params",
      "broken graph",
    );
    expect(entry.runs).toEqual([]);
  });

  it("refuses a media input whose kind does not fit the field", async () => {
    const { f, workflow } = await mountWithEntry();
    const audio = f.upload("a tune", "tune.mp3", "audio/mpeg");

    await refuses(f, { workflow, media_fields: ["10.image"] }, "invalid_inputs", "takes an image", {
      media: [{ asset: audio }],
    });
  });

  it("refuses a media input it cannot resolve and an asset the store does not hold", async () => {
    const { f, workflow } = await mountWithEntry();

    await refuses(f, { workflow, media_fields: ["10.image"] }, "invalid_inputs", "no output 0", {
      media: [{ record: workflow, output: 0 }],
    });
    const missing = brandString<AssetId>("f".repeat(64));
    const before = f.csProject.listRecords(f.project).length;
    await expect(
      f.run({ workflow, media_fields: ["10.image"] }, { media: [{ asset: missing }] }),
    ).rejects.toBeInstanceOf(Error);
    expect(f.csProject.listRecords(f.project)).toHaveLength(before);
  });

  it("refuses with the problems of validate, joined", async () => {
    const f = await mount();
    f.register(fakeGraphEntry({ problems: ["No checkpoint is loaded.", "Too many steps."] }));
    const workflow = await f.makeWorkflow();

    await refuses(f, { workflow }, "invalid_params", "No checkpoint is loaded. Too many steps.");
  });

  it("chooses the place: the target, the workflow's default, the only entry, else it refuses", async () => {
    const f = await mount();
    const a = fakeGraphEntry({ target: "a" });
    const b = fakeGraphEntry({ target: "b" });
    f.register(a);
    f.register(b);
    const plain = await f.makeWorkflow();
    const withDefault = await f.makeWorkflow({ target: { provider: "fake", target: "b" } });

    await refuses(f, { workflow: plain }, "invalid_params", "cs_gen_targets");
    await refuses(
      f,
      { workflow: plain, target: { provider: "fake", target: "missing" } },
      "invalid_params",
      "fake/missing",
    );
    await f.runToEnd({ workflow: withDefault });
    await f.runToEnd({ workflow: withDefault, target: { provider: "fake", target: "a" } });
    await f.runToEnd({ workflow: plain, target: { provider: "fake", target: "a" } });

    expect(b.runs).toHaveLength(1);
    expect(a.runs).toHaveLength(2);
  });
});

describe("how a batch ends", () => {
  it("fails with not_queued when the server refuses every run", async () => {
    const { f, workflow } = await mountWithEntry({ rejected: ["The model is missing."] });
    const before = f.assets.files.size;

    const record = await f.runToEnd({ workflow, count: 2 });

    expect(record.status).toBe("failed");
    expect(record.error).toEqual({ code: "not_queued", message: "The model is missing." });
    expect(record.outputs).toEqual([]);
    // A batch without a report keeps no prepared-graph blob either.
    expect(f.assets.files.size).toBe(before);
  });

  it("fails with not_queued when a job queue refuses after queued", async () => {
    const { f, workflow } = await mountWithEntry({ rejectedLate: ["Node 4 has no checkpoint."] });

    const record = await f.runToEnd({ workflow });

    expect(record.status).toBe("failed");
    expect(record.error).toEqual({ code: "not_queued", message: "Node 4 has no checkpoint." });
  });

  it("fails with run_failed and the first message when no run finished for other reasons", async () => {
    const { f, workflow } = await mountWithEntry({ failure: "The node crashed." });

    const record = await f.runToEnd({ workflow, count: 2 });

    expect(record.status).toBe("failed");
    expect(record.error).toEqual({ code: "run_failed", message: "The node crashed." });
    expect(f.assets.files.size).toBe(2);
  });

  it("is done when one run fails and another finishes, with the error in its run", async () => {
    const f = await mount();
    f.register(failFirst(fakeGraphEntry(), "The node crashed."));
    const workflow = await f.makeWorkflow();

    const record = await f.runToEnd({ workflow, count: 2 });

    expect(record.status).toBe("done");
    expect(record.outputs).toHaveLength(1);
    const [first, second] = reportOf(f, record.id).runs;
    expect(first).toMatchObject({
      run: null,
      outputs: [],
      error: { code: "run_failed", message: "The node crashed." },
    });
    expect(second?.error).toBeUndefined();
    expect(second?.outputs).toHaveLength(1);
  });

  it("ends cancelled when a person stops it while the server holds the run and nothing finished", async () => {
    const { f, entry, workflow } = await mountWithEntry({
      hold: new Promise<void>(() => undefined),
    });
    const queued = defined((await f.run({ workflow })).record);
    await vi.waitFor(() => {
      expect(entry.runs).toHaveLength(1);
    });

    const stopped = await f.csProject.cancel(f.project, queued.id, userOrigin());

    expect(stopped.status).toBe("cancelled");
    expect(stopped.error?.code).toBe("stopped");
    expect(stopped.outputs).toEqual([]);
    expect(entry.cancelled).toEqual(["fake-run-1"]);
  });

  it("ends cancelled when the record is stopped before it started", async () => {
    const f = await mount();
    const entry = fakeGraphEntry({ hold: new Promise<void>(() => undefined) });
    f.register(entry);
    const workflow = await f.makeWorkflow();
    // The gpu limit is one: the second batch waits in the queue behind the first, which the server holds.
    const first = defined((await f.run({ workflow })).record);
    const second = defined((await f.run({ workflow })).record);
    await vi.waitFor(() => {
      expect(entry.runs).toHaveLength(1);
    });

    const stopped = await f.csProject.cancel(f.project, second.id, userOrigin());
    await f.csProject.cancel(f.project, first.id, userOrigin());

    expect(stopped.status).toBe("cancelled");
    expect(entry.runs).toHaveLength(1);
  });

  it("is done with stopped: true when a stop comes after a run finished", async () => {
    const f = await mount();
    const finishing = fakeGraphEntry();
    const holding = fakeGraphEntry({ hold: new Promise<void>(() => undefined) });
    const entry = fakeGraphEntry();
    let calls = 0;
    entry.run = (request, options) => {
      calls += 1;
      return (calls === 1 ? finishing : holding).run(request, options);
    };
    f.register(entry);
    const workflow = await f.makeWorkflow();
    const queued = defined((await f.run({ workflow, count: 3 })).record);
    await vi.waitFor(() => {
      expect(holding.runs).toHaveLength(1);
    });

    const stopped = await f.csProject.cancel(f.project, queued.id, userOrigin());

    expect(stopped.status).toBe("done");
    expect(stopped.outputs).toHaveLength(1);
    const report = reportOf(f, queued.id);
    expect(report.runs).toHaveLength(2);
    expect(report.runs[0]?.error).toBeUndefined();
    expect(report.runs[1]?.error?.code).toBe("stopped");
    expect(report).toMatchObject({ stopped: true });
    expect(holding.cancelled).toHaveLength(1);
  });
});

describe("an agent's call", () => {
  it("is refused while the setting is off, and a proposal runs as the user's call once accepted", async () => {
    const { f, entry, workflow } = await mountWithEntry();
    const params = { workflow, values: { "6.text": "agent prompt" } };

    await expect(f.run(params, { agent: true })).rejects.toMatchObject({
      code: "agent_not_allowed",
    });
    const proposal = await f.csProject.propose({
      ...agentOrigin(),
      project: f.project,
      operation: GEN_OPERATIONS.run,
      params,
      inputs: [],
    });
    expect(entry.runs).toEqual([]);

    const outcome = await f.csProject.decideProposal(
      f.project,
      proposal.id,
      "accept",
      userOrigin(),
    );
    const written = defined(outcome.result?.record);
    expect(written.status).toBe("pending");
    expect(written.actor).toBe("user");
    await f.csProject.wait(f.project, [written.id]);

    expect(f.csProject.getRecord(f.project, written.id).status).toBe("done");
    expect(entry.runs[0]?.graph["6"]?.inputs["text"]).toBe("agent prompt");
  });

  it("runs at once after gen.settings turns agent_run on, and the setting survives undo", async () => {
    const { f, workflow } = await mountWithEntry();
    await f.call(GEN_OPERATIONS.settings, { agent_run: true });

    const queued = defined((await f.run({ workflow }, { agent: true })).record);
    expect(queued.actor).toBe("agent");
    expect(queued.status).toBe("pending");
    await f.csProject.wait(f.project, [queued.id]);
    expect(f.csProject.getRecord(f.project, queued.id).status).toBe("done");

    await f.csProject.undo(f.project);
    await f.csProject.undo(f.project);
    expect(f.state().components.gen?.settings.agent_run).toBe(true);
  });

  it("cannot change the setting", async () => {
    const { f } = await mountWithEntry();

    await expect(f.call(GEN_OPERATIONS.settings, { agent_run: true }, true)).rejects.toMatchObject({
      code: "agent_not_allowed",
    });
    await expect(f.call(GEN_OPERATIONS.settings, { agent_run: "yes" })).rejects.toMatchObject({
      code: "invalid_params",
    });
    expect(f.state().components.gen?.settings.agent_run).toBe(false);
  });
});

describe("the reads", () => {
  it("lists the places with their facts and the reason for a silent server", async () => {
    const f = await mount();
    f.register(fakeGraphEntry({ target: "up", label: "Local" }));
    f.register(fakeGraphEntry({ target: "down", unreachable: "connection refused" }));

    const result = await f.call(GEN_OPERATIONS.targets);

    expect(result.report).toEqual({
      targets: [
        {
          provider: "fake",
          target: "up",
          label: "Local",
          kind: "fake",
          description: "A fake server for tests.",
          problem: null,
        },
        {
          provider: "fake",
          target: "down",
          label: null,
          kind: null,
          description: "A fake server for tests.",
          problem: "connection refused",
        },
      ],
    });
  });

  it("lists batches newest first with filters and a clamped limit, and reads one with its outputs", async () => {
    const { f, workflow } = await mountWithEntry({ outputs: 2 });
    const a = await f.runToEnd({ workflow, label: "first" });
    const b = await f.runToEnd({ workflow, label: "second", count: 2 });

    const listed = standIn<GenListReport>(defined((await f.call(GEN_OPERATIONS.list)).report));
    expect(listed.batches.map((batch) => batch.label)).toEqual(["second", "first"]);
    expect(listed.batches[0]).toMatchObject({
      record: b.id,
      workflow,
      workflow_name: "Flow",
      status: "done",
      count: 2,
      outputs: 4,
    });
    const limited = standIn<GenListReport>(
      defined((await f.call(GEN_OPERATIONS.list, { limit: 1 })).report),
    );
    expect(limited.batches).toHaveLength(1);
    const none = standIn<GenListReport>(
      defined((await f.call(GEN_OPERATIONS.list, { status: "failed" })).report),
    );
    expect(none.batches).toEqual([]);
    await expect(f.call(GEN_OPERATIONS.list, { limit: 1.5 })).rejects.toMatchObject({
      code: "invalid_params",
    });

    const got = standIn<GenGetReport>(
      defined((await f.call(GEN_OPERATIONS.get, { record: a.id })).report),
    );
    expect(got).toMatchObject({ record: a.id, label: "first", status: "done", workflow });
    expect(got.target).toEqual({ provider: "fake", target: "one" });
    const outputs = defined(got.runs[0]).outputs;
    expect(outputs).toHaveLength(2);
    expect(outputs[0]).toMatchObject({
      mime: "image/png",
      name: "fake-1-1.png",
      review: null,
    });
    expect(outputs[0]?.url).toContain("https://assets.example/");
  });

  it("reads a batch that has not ended and refuses a record that is not a generation", async () => {
    const { f, workflow } = await mountWithEntry({ hold: new Promise<void>(() => undefined) });
    const queued = defined((await f.run({ workflow, values: { "3.steps": 9 } })).record);

    const got = standIn<GenGetReport>(
      defined((await f.call(GEN_OPERATIONS.get, { record: queued.id })).report),
    );
    expect(got).toMatchObject({
      runs: [],
      target: null,
      values: { "3.steps": 9 },
    });
    await expect(f.call(GEN_OPERATIONS.get, { record: workflow })).rejects.toThrow(
      "Unknown generation",
    );
    await f.csProject.cancel(f.project, queued.id, userOrigin());
  });
});

/** What one direct execution of `gen.run` gave and saved, as the runner would see it. */
interface Execution {
  promise: Promise<OperationResult>;
  /** Every checkpoint the execution saved, in order. */
  saves: unknown[];
  /** Every progress the execution reported, in order. */
  progress: RecordProgress[];
}

/**
 * Call `gen.run`'s `execute` the way the runner does, with stand-ins for the checkpoint and its saves: one call per
 * "process", so a restart is a second call with the last checkpoint the first one saved.
 */
function execute(
  f: Mounted,
  params: Record<string, unknown>,
  checkpoint: unknown,
  signal: AbortSignal = new AbortController().signal,
): Execution {
  const spec = defined(
    f.csProject.listOperations().find((candidate) => candidate.name === GEN_OPERATIONS.run),
    "gen.run",
  );
  const saves: unknown[] = [];
  const progress: RecordProgress[] = [];
  const promise = spec.execute({
    project: f.project,
    record: null,
    params,
    inputs: [],
    state: f.state(),
    scratchDir: tempRoot(),
    signal,
    importAsset: (source, meta) => f.assets.importAsset(f.project, source, meta),
    progress: (value) => {
      progress.push(structuredClone(value));
    },
    checkpoint: standIn(checkpoint),
    saveCheckpoint: (value) => {
      saves.push(structuredClone(value));
    },
  });
  return { promise, saves, progress };
}

/** A run that the server holds while the process stops: its events stop after `queued` and never go on. */
function holdCall(entry: FakeGraphEntry, call: number): void {
  const run = entry.run.bind(entry);
  let calls = 0;
  entry.run = (request, options) => {
    calls += 1;
    const inner = run(request, options);
    if (calls !== call) return inner;
    return (async function* () {
      for await (const event of inner) {
        yield event;
        if (event.kind === "queued") await new Promise<void>(() => undefined);
      }
    })();
  };
}

/** The checkpoint a test expects. */
function savedWith(runs: unknown[], current: unknown, target = "one"): unknown {
  return { v: 1, target: { provider: "fake", target }, runs, current };
}

/** Wait for the execution's checkpoint to name `index` as the run the server holds; returns that checkpoint. */
async function untilHeld(execution: Execution, index: number): Promise<unknown> {
  await vi.waitFor(() => {
    expect(execution.saves.at(-1)).toMatchObject({ current: { index } });
  });
  return execution.saves.at(-1);
}

describe("a resumed batch", () => {
  it("saves the run once queued, follows it after the restart, imports its outputs and reports it", async () => {
    const { f, entry, workflow } = await mountWithEntry({
      resumable: true,
      hold: new Promise<void>(() => undefined),
    });
    const params = { workflow, values: { "6.text": "a red fox" } };

    const before = execute(f, params, null);
    const saved = await untilHeld(before, 0);
    const seeds = defined(entry.runs[0]?.graph["3"]?.inputs["seed"]);
    expect(before.saves).toEqual([
      savedWith([], { index: 0, run: "fake-run-1", seeds: { "3.seed": seeds } }),
    ]);

    const after = execute(f, params, saved);
    const result = await after.promise;

    expect(entry.runs).toHaveLength(1);
    expect(result.outputs).toHaveLength(1);
    expect(f.assets.get(defined(result.outputs[0]))).toMatchObject({
      name: "fake-run-1-resumed-1.png",
    });
    const report = standIn<GenRunReport>(result.report);
    expect(report).toMatchObject({
      target: { provider: "fake", target: "one" },
      values: { "6.text": "a red fox" },
    });
    expect(report.runs).toEqual([
      { run: "fake-run-1", seeds: { "3.seed": seeds }, outputs: result.outputs },
    ]);
    expect(report.stopped).toBeUndefined();
    expect(after.saves).toEqual([
      savedWith([{ run: "fake-run-1", seeds: { "3.seed": seeds }, outputs: result.outputs }], null),
    ]);
    // A resumed run has no queued event: its part is reported as it starts, then the steps the provider yields.
    expect(after.progress).toEqual([
      { label: null, step: null, part: { index: 1, count: 1 } },
      { label: expect.any(String), step: { value: 1, max: 2 }, part: { index: 1, count: 1 } },
    ]);
  });

  it("does not run again the runs that ended, follows the held one and runs the rest", async () => {
    const { f, entry, workflow } = await mountWithEntry({ resumable: true });
    holdCall(entry, 2);
    const params = { workflow, count: 3 };

    const before = execute(f, params, null);
    const saved = await untilHeld(before, 1);
    const seedOf = (index: number): unknown => entry.runs[index]?.graph["3"]?.inputs["seed"];
    const first = { run: "fake-run-1", seeds: { "3.seed": seedOf(0) } };
    const second = { run: "fake-run-2", seeds: { "3.seed": seedOf(1) } };
    expect(before.saves).toEqual([
      savedWith([], { index: 0, ...first }),
      savedWith([{ ...first, outputs: [expect.any(String)] }], null),
      savedWith([{ ...first, outputs: [expect.any(String)] }], { index: 1, ...second }),
    ]);
    const firstOutputs = standIn<{ runs: Array<{ outputs: AssetId[] }> }>(saved).runs[0]?.outputs;

    const after = execute(f, params, saved);
    const result = await after.promise;

    // Run 1 is not submitted again; run 2 is followed; run 3 is the third submission.
    expect(entry.runs).toHaveLength(3);
    const report = standIn<GenRunReport>(result.report);
    expect(report.runs.map((run) => run.run)).toEqual(["fake-run-1", "fake-run-2", "fake-run-3"]);
    expect(report.runs[0]).toEqual({ ...first, outputs: firstOutputs });
    expect(report.runs[1]?.seeds).toEqual(second.seeds);
    expect(report.runs[2]?.seeds["3.seed"]).toBe(seedOf(2));
    expect(result.outputs).toEqual(report.runs.flatMap((run) => run.outputs));
    expect(result.outputs).toHaveLength(3);
    expect(f.assets.get(defined(result.outputs[1])).name).toBe("fake-run-2-resumed-1.png");
    const third = { run: "fake-run-3", seeds: { "3.seed": seedOf(2) } };
    expect(after.saves).toEqual([
      savedWith([report.runs[0], report.runs[1]], null),
      savedWith([report.runs[0], report.runs[1]], { index: 2, ...third }),
      savedWith(report.runs, null),
    ]);
    expect(after.progress.map((progress) => progress.part?.index)).toEqual([2, 2, 3, 3]);
  });

  it("fails the held run when the entry cannot resume, and runs the rest on it", async () => {
    const { f, entry, workflow } = await mountWithEntry();
    holdCall(entry, 1);
    const params = { workflow, count: 2 };
    const saved = await untilHeld(execute(f, params, null), 0);

    const result = await execute(f, params, saved).promise;

    const report = standIn<GenRunReport>(result.report);
    expect(report.runs[0]).toMatchObject({
      run: "fake-run-1",
      outputs: [],
      error: {
        code: "run_failed",
        message:
          "The run could not be followed after the restart: the place to run fake/one cannot follow a run it did not start.",
      },
    });
    expect(report.runs[1]).toMatchObject({ run: "fake-run-2" });
    expect(report.runs[1]?.error).toBeUndefined();
    expect(result.outputs).toHaveLength(1);
  });

  it("fails when the entry the checkpoint names is gone, without starting the rest", async () => {
    const f = await mount();
    const gone = fakeGraphEntry({ target: "a", resumable: true });
    holdCall(gone, 1);
    const remove = f.register(gone);
    const other = fakeGraphEntry({ target: "b", resumable: true });
    f.register(other);
    const workflow = await f.makeWorkflow({ target: { provider: "fake", target: "a" } });
    const params = { workflow, count: 2 };
    const saved = await untilHeld(execute(f, params, null), 0);
    remove();

    const after = execute(f, params, saved);

    await expect(after.promise).rejects.toMatchObject({
      code: "run_failed",
      message:
        "The run could not be followed after the restart: there is no place to run called fake/a any more.",
    });
    expect(other.runs).toEqual([]);
    expect(after.saves.at(-1)).toMatchObject({
      target: { provider: "fake", target: "a" },
      runs: [
        { run: "fake-run-1", error: { code: "run_failed" } },
        { run: null, outputs: [], error: { code: "run_failed" } },
      ],
      current: null,
    });
  });

  it("fails a checkpoint it cannot read, and starts nothing", async () => {
    const { f, entry, workflow } = await mountWithEntry({ resumable: true });
    const params = { workflow, count: 2 };
    const current = { index: 0, run: "fake-run-1", seeds: {} };
    const unreadable: unknown[] = [
      { v: 2, target: { provider: "fake", target: "one" }, runs: [], current },
      "not a checkpoint",
      { v: 1, target: { provider: "fake" }, runs: [], current },
      { v: 1, target: { provider: "fake", target: "one" }, runs: [], current, extra: true },
      // The place of the held run must follow the runs that ended.
      savedWith([], { ...current, index: 1 }),
      // More runs than the batch has.
      savedWith(
        [
          { run: "r1", seeds: {}, outputs: [] },
          { run: "r2", seeds: {}, outputs: [] },
        ],
        { ...current, index: 2 },
      ),
      // An output the project does not hold.
      savedWith([{ run: "r1", seeds: {}, outputs: ["a".repeat(64)] }], null),
    ];

    for (const value of unreadable) {
      await expect(execute(f, params, value).promise).rejects.toMatchObject({
        code: "run_failed",
        message:
          "The generation cannot be resumed after the restart: the progress it saved could not be read.",
      });
    }
    expect(entry.runs).toEqual([]);
  });

  it("ends a resumed run that is stopped as a stop does, and the server is asked to cancel it", async () => {
    const { f, entry, workflow } = await mountWithEntry({
      resumable: true,
      hold: new Promise<void>(() => undefined),
    });
    const original = { ...entry };
    // The resumed run waits on the server until the stop.
    entry.resume = (run, options) =>
      (async function* () {
        await new Promise<void>((resolve) => {
          options.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        yield* defined(original.resume?.(run, options));
      })();
    const params = { workflow };
    const saved = await untilHeld(execute(f, params, null), 0);
    const stop = new AbortController();

    const after = execute(f, params, saved, stop.signal);
    await vi.waitFor(() => {
      expect(after.progress).toHaveLength(1);
    });
    stop.abort(new Error("Stopped by the user."));

    await expect(after.promise).rejects.toThrow(
      "The generation was stopped before any run finished.",
    );
    expect(entry.cancelled).toEqual(["fake-run-1"]);
    expect(after.saves.at(-1)).toMatchObject({
      runs: [{ run: "fake-run-1", outputs: [], error: { code: "stopped" } }],
      current: null,
    });
  });
});

describe("resourceKey and per-target concurrency", () => {
  it("computes gpu:<provider>/<target> from request, workflow default, single entry, or checkpoint", async () => {
    const f = await mount();
    const removeA = f.register(fakeGraphEntry({ target: "a" }));
    const wfPlain = await f.makeWorkflow();
    const wfDefault = await f.makeWorkflow({ target: { provider: "fake", target: "b" } });
    const spec = defined(
      f.csProject.listOperations().find((candidate) => candidate.name === GEN_OPERATIONS.run),
      "gen.run",
    );
    const state = f.state();

    // Only catalog entry fallback when neither params nor workflow names a target.
    expect(spec.resourceKey?.({ params: { workflow: wfPlain }, inputs: [] }, state, null)).toBe(
      "gpu:fake/a",
    );

    // Adding a second entry makes the single-entry fallback ambiguous -> null (precondition will refuse).
    f.register(fakeGraphEntry({ target: "b" }));
    expect(
      spec.resourceKey?.({ params: { workflow: wfPlain }, inputs: [] }, state, null),
    ).toBeNull();

    // Workflow default target and explicit params.target override.
    expect(spec.resourceKey?.({ params: { workflow: wfDefault }, inputs: [] }, state, null)).toBe(
      "gpu:fake/b",
    );
    expect(
      spec.resourceKey?.(
        { params: { workflow: wfDefault, target: { provider: "fake", target: "a" } }, inputs: [] },
        state,
        null,
      ),
    ).toBe("gpu:fake/a");

    // On resume after a restart, checkpoint target wins even after catalog changes.
    removeA();
    expect(
      spec.resourceKey?.({ params: { workflow: wfPlain }, inputs: [] }, state, {
        v: 1,
        target: { provider: "fake", target: "a" },
        runs: [],
        current: null,
      }),
    ).toBe("gpu:fake/a");
  });

  it("runs distinct catalog targets in parallel while serializing calls to the same target", async () => {
    const f = await mount();
    const holdA = Promise.withResolvers<void>();
    const holdB = Promise.withResolvers<void>();
    const a = fakeGraphEntry({ target: "a", hold: holdA.promise });
    const b = fakeGraphEntry({ target: "b", hold: holdB.promise });
    f.register(a);
    f.register(b);
    const workflow = await f.makeWorkflow();

    const r1 = defined(
      (await f.run({ workflow, target: { provider: "fake", target: "a" } })).record,
    ).id;
    const r2 = defined(
      (await f.run({ workflow, target: { provider: "fake", target: "a" } })).record,
    ).id;
    const r3 = defined(
      (await f.run({ workflow, target: { provider: "fake", target: "b" } })).record,
    ).id;

    await vi.waitFor(() => {
      expect(a.runs).toHaveLength(1);
      expect(b.runs).toHaveLength(1);
      expect(f.csProject.getRecord(f.project, r1).status).toBe("running");
      expect(f.csProject.getRecord(f.project, r3).status).toBe("running");
    });
    expect(f.csProject.getRecord(f.project, r2).status).toBe("pending");

    holdB.resolve();
    await f.csProject.wait(f.project, [r3]);
    expect(f.csProject.getRecord(f.project, r3).status).toBe("done");
    expect(a.runs).toHaveLength(1);
    expect(f.csProject.getRecord(f.project, r2).status).toBe("pending");

    holdA.resolve();
    await f.csProject.wait(f.project, [r1, r2]);
    expect(a.runs).toHaveLength(2);
    expect(f.csProject.getRecord(f.project, r1).status).toBe("done");
    expect(f.csProject.getRecord(f.project, r2).status).toBe("done");
  });
});

describe("gen.run lineage, characters/source_docs, retake_of, and replace", () => {
  it("records character and document version refs on direct runs and accepted proposals, and propagates stale", async () => {
    const { f, workflow } = await mountWithEntry({ outputs: 1 });
    // Enable agent_run: false first to verify proposal derivation too.
    const proseChar = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "char.create",
          params: { name: "Hana", summary: "v1" },
          inputs: [],
        })
      ).record,
    ).id;
    const shotList = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "doc.create",
          params: { name: "Shot List", content: "Shot 1 wide" },
          inputs: [],
        })
      ).record,
    ).id;

    // Agent proposes gen.run with characters + source_docs; user updates Hana while proposal waits -> accept binds v2!
    const proposal = await f.csProject.propose({
      ...agentOrigin(),
      project: f.project,
      operation: GEN_OPERATIONS.run,
      params: { workflow, characters: ["hana"], source_docs: ["shot list"], label: "Shot 1" },
      inputs: [],
    });
    const charV2 = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "char.update",
          params: { character: proseChar, changes: { appearance: "coat" } },
          inputs: [],
        })
      ).record,
    ).id;
    const accepted = await f.csProject.decideProposal(
      f.project,
      proposal.id,
      "accept",
      userOrigin(),
    );
    const batch1Id = defined(accepted.result?.record, "accepted gen.run record").id;
    await f.csProject.wait(f.project, [batch1Id]);
    const batch1 = f.csProject.getRecord(f.project, batch1Id);
    expect(batch1.inputs).toEqual([
      {
        role: "reference",
        ref: { workflow, version: 1 },
        resolved_asset: expect.any(String),
      },
      { role: "reference", ref: { character: proseChar, version: 2 }, resolved_asset: null },
      {
        role: "reference",
        ref: { document: shotList, version: 1 },
        resolved_asset: expect.any(String),
      },
    ]);

    // Updating Shot List supersedes shotList v1 -> batch1 turns stale.
    const docV2 = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "doc.update",
          params: { doc: shotList, content: "Shot 1 closeup" },
          inputs: [],
        })
      ).record,
    ).id;
    expect(f.state().components.proj.stale[batch1Id]).toBe(docV2);
    expect((await f.call(GEN_OPERATIONS.list, { stale: true })).report).toMatchObject({
      batches: [{ record: batch1Id, stale: true, stale_by: docV2 }],
    });
    expect((await f.call(GEN_OPERATIONS.list, { stale: false })).report).toEqual({ batches: [] });
    expect((await f.call(GEN_OPERATIONS.get, { record: batch1Id })).report).toMatchObject({
      record: batch1Id,
      stale: true,
      stale_by: docV2,
    });

    // Accepting stale keeps batch1 fresh; a second batch using Hana v2 turns stale when Hana updates to v3.
    await f.csProject.acceptStale(f.project, batch1Id, userOrigin());
    expect(f.state().components.proj.stale[batch1Id]).toBeUndefined();
    const batch2 = await f.runToEnd({ workflow, characters: ["Hana"], label: "Shot 1b" });
    const charV3 = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "char.update",
          params: { character: proseChar, changes: { appearance: "scar" } },
          inputs: [],
        })
      ).record,
    ).id;
    expect(charV2).not.toBe(charV3);
    expect(f.state().components.proj.stale[batch1Id]).toBeUndefined();
    expect(f.state().components.proj.stale[batch2.id]).toBe(charV3);

    // Location & style lineage params resolve names, write versioned refs, and turn stale on update or delete.
    const harbor = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "loc.create",
          params: { name: "Harbor Pier", summary: "Foggy dock" },
          inputs: [],
        })
      ).record,
    ).id;
    const noir = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "style.create",
          params: { name: "Neo-Noir", summary: "Rainy neon" },
          inputs: [],
        })
      ).record,
    ).id;
    const styledBatch = await f.runToEnd({
      workflow,
      locations: ["harbor pier"],
      styles: ["neo-noir"],
      label: "Styled Shot",
    });
    expect(styledBatch.inputs).toEqual([
      { role: "reference", ref: { workflow, version: 1 }, resolved_asset: expect.any(String) },
      { role: "reference", ref: { location: harbor, version: 1 }, resolved_asset: null },
      { role: "reference", ref: { style: noir, version: 1 }, resolved_asset: null },
    ]);
    const locV2 = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "loc.update",
          params: { location: harbor, changes: { lighting: "Sodium lamps" } },
          inputs: [],
        })
      ).record,
    ).id;
    expect(f.state().components.proj.stale[styledBatch.id]).toBe(locV2);
    await f.csProject.acceptStale(f.project, styledBatch.id, userOrigin());

    const styledBatch2 = await f.runToEnd({
      workflow,
      locations: ["Harbor Pier"],
      styles: ["Neo-Noir"],
      label: "Styled Shot v2",
    });
    const styleDeleted = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "style.delete",
          params: { style: noir },
          inputs: [],
        })
      ).record,
    ).id;
    expect(f.state().components.proj.stale[styledBatch2.id]).toBe(styleDeleted);
  });

  it("supports retake_of and replace, marks downstream consumers stale, and refuses bad lineage params", async () => {
    const { f, workflow } = await mountWithEntry({ outputs: 1 });
    const shot1 = await f.runToEnd({ workflow, label: "Shot 1" });
    const consumer = await f.runToEnd(
      { workflow, label: "Shot 2" },
      { reference: [{ record: shot1.id, output: 0 }] },
    );

    // Retake without replace: sets based_on, keeps consumer fresh.
    const kept = await f.runToEnd({ workflow, label: "Shot 1 alt", retake_of: shot1.id });
    expect(kept.based_on).toBe(shot1.id);
    expect(kept.supersedes).toEqual([]);
    expect(f.state().components.proj.stale[consumer.id]).toBeUndefined();

    // Retake with replace: true sets based_on and supersedes -> marks consumer stale.
    const replaced = await f.runToEnd({
      workflow,
      label: "Shot 1 v2",
      retake_of: shot1.id,
      replace: true,
    });
    expect(replaced.based_on).toBe(shot1.id);
    expect(replaced.supersedes).toEqual([shot1.id]);
    expect(f.state().components.proj.superseded[shot1.id]).toBe(replaced.id);
    expect(f.state().components.proj.stale[consumer.id]).toBe(replaced.id);
    expect((await f.call(GEN_OPERATIONS.get, { record: shot1.id })).report).toMatchObject({
      superseded_by: replaced.id,
    });
    expect((await f.call(GEN_OPERATIONS.get, { record: replaced.id })).report).toMatchObject({
      based_on: shot1.id,
    });

    // Refusals: unknown character/location/style/doc, replace without retake_of, non-gen retake_of, unknown retake_of.
    await expect(f.run({ workflow, characters: ["Nobody"] })).rejects.toMatchObject({
      code: "invalid_params",
    });
    await expect(f.run({ workflow, locations: ["Nowhere"] })).rejects.toMatchObject({
      code: "invalid_params",
    });
    await expect(f.run({ workflow, styles: ["None"] })).rejects.toMatchObject({
      code: "invalid_params",
    });
    await expect(f.run({ workflow, source_docs: ["Missing"] })).rejects.toMatchObject({
      code: "invalid_params",
    });
    await expect(f.run({ workflow, replace: true })).rejects.toMatchObject({
      code: "invalid_params",
    });
    await expect(f.run({ workflow, retake_of: workflow })).rejects.toMatchObject({
      code: "invalid_params",
    });
    await expect(
      f.run({ workflow, retake_of: brandString<RecordId>("no-such-record") }),
    ).rejects.toMatchObject({ code: "invalid_params" });
  });

  it("marks gen.run batches stale when the selected workflow is replaced by a variant or deleted", async () => {
    const { f, workflow } = await mountWithEntry({ outputs: 1 });
    const batch = await f.runToEnd({ workflow, label: "Plain batch" });
    expect(batch.inputs).toEqual([
      { role: "reference", ref: { workflow, version: 1 }, resolved_asset: expect.any(String) },
    ]);

    // Keeping both workflows (replace omitted) leaves the batch fresh.
    await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: "workflow.save_variant",
      params: {
        workflow,
        name: "Side Variant",
        ops: [{ op: "set", node: "6", input: "text", value: "a side dog" }],
      },
      inputs: [],
    });
    expect(f.state().components.proj.stale[batch.id]).toBeUndefined();

    // Replacing the original workflow marks the ordinary batch stale.
    const replacingVariant = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "workflow.save_variant",
          params: {
            workflow,
            name: "Replacement Variant",
            ops: [{ op: "set", node: "6", input: "text", value: "a replacement dog" }],
            replace: true,
          },
          inputs: [],
        })
      ).record,
    ).id;
    expect(f.state().components.proj.stale[batch.id]).toBe(replacingVariant);

    // A batch on the variant turns stale when that variant is deleted.
    const variantBatch = await f.runToEnd({
      workflow: replacingVariant,
      label: "Variant batch",
    });
    const deletedVariant = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "workflow.delete",
          params: { workflow: replacingVariant },
          inputs: [],
        })
      ).record,
    ).id;
    expect(f.state().components.proj.stale[variantBatch.id]).toBe(deletedVariant);
  });
});
