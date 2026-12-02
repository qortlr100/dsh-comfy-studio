// The ComfyUI generation provider (@cs/comfy-provider, stage 4-2, docs/PLAN_4-2.md) on a real dsh
// against the fake ComfyUI server (comfy-fake.ts): a registered `local` server becomes a `graph`
// entry of the catalog, a workflow runs on it through gen.run (progress on the event stream, outputs
// as assets waiting for review, uploads of media inputs, a server that refuses, fails, is stopped, or
// has no socket, a batch of two), and the entry goes with the server.
//
// One dsh and one fake serve the whole file; each test resets the fake's script and makes its own
// project. The last test runs only when CS_TEST_COMFY_URL names a real ComfyUI server (a self-hosted
// one that needs no key); the address is never written here.

import { createHash } from "node:crypto";
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { SERVER_ROUTES } from "../../packages/comfy-servers/src/types.ts";
import { openPage } from "../harness/browser.ts";
import type { PageSession } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import type { DshInstance } from "../harness/dsh.ts";
import { removeTempFiles } from "./chat-rig.ts";
import {
  EMPTY_GRAPH,
  MEDIA_GRAPH,
  RUN_TIMEOUT_MS,
  SAMPLER_GRAPH,
  SERVER_NAME,
  assetBytes,
  batchesOf,
  catalogOf,
  collectEvents,
  eventsOf,
  getJson,
  importWorkflow,
  makeProject,
  postJson,
  registerServer,
  startRun,
  stateOf,
  timingPatch,
  waitEnded,
} from "./comfy-provider-rig.ts";
import type { StreamEvent, WireEntry, WireRecord, WireServer } from "./comfy-provider-rig.ts";
import { FAKE_DEVICE, FAKE_VERSION, startFakeComfy } from "./comfy-fake.ts";
import type { FakeComfy, FakeScript } from "./comfy-fake.ts";
import { PNG_RED_BASE64, uploadAsset } from "./gallery-rig.ts";
import { fakeOutput } from "@cs/catalog/testing/fake-provider";

const REAL_SERVER = process.env["CS_TEST_COMFY_URL"] ?? "";

/** The script a test starts from. */
const DEFAULT_SCRIPT: FakeScript = {
  stepDelayMs: 20,
  steps: 3,
  outputs: 1,
  outputType: undefined,
  rejectPrompt: undefined,
  failRun: undefined,
  hold: false,
  ws: true,
};

/** The progress the stream carried for a record, in order. */
function progressOf(events: StreamEvent[], record: string) {
  return events.flatMap((event) => {
    if (event.kind !== "progress" || event.data === null || event.data["record"] !== record) {
      return [];
    }
    return [
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the wire shape of the `progress` event (@cs/api/wire)
      event.data["progress"] as {
        label: string | null;
        step: { value: number; max: number } | null;
        part: { index: number; count: number } | null;
      },
    ];
  });
}

/** The statuses the stream's `update` events gave a record, in order. */
function statusesOf(events: StreamEvent[], record: string): string[] {
  return events.flatMap((event) => {
    const entry = event.kind === "update" ? event.data?.["record"] : undefined;
    if (typeof entry !== "object" || entry === null) return [];
    return Reflect.get(entry, "id") === record ? [String(Reflect.get(entry, "status"))] : [];
  });
}

/** The sha-256 of a file the fake serves, which is the asset's ID. */
function assetIdOf(filename: string): string {
  return createHash("sha256").update(fakeOutput(filename)).digest("hex");
}

afterEach(removeTempFiles);

describe("a registered ComfyUI server", () => {
  let comfy: FakeComfy;
  let dsh: DshInstance;
  let session: PageSession;
  let page: Page;
  let server: WireServer | null = null;
  const patch = timingPatch();

  beforeAll(async () => {
    comfy = await startFakeComfy();
    try {
      dsh = await launchDsh({ patches: [patch] });
      try {
        session = await openPage(dsh.url);
        page = session.page;
      } catch (error) {
        await dsh.stop();
        throw error;
      }
    } catch (error) {
      await comfy.close();
      throw error;
    }
  }, 60_000);

  afterAll(async () => {
    try {
      // Nothing the tests did made the page log an error.
      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
      await dsh.stop();
      await comfy.close();
    }
  }, 30_000);

  beforeEach(() => {
    comfy.release();
    comfy.script(DEFAULT_SCRIPT);
  });

  /** The server of this file, registered when the catalog has none. */
  async function ensureServer(): Promise<WireServer> {
    if (server !== null && (await catalogOf(page)).length === 1) return server;
    server = await registerServer(page, comfy.url);
    await expect.poll(async () => (await catalogOf(page)).length, { timeout: 10_000 }).toBe(1);
    return server;
  }

  /** A project with a workflow made from `graph`, and the registered server. */
  async function setup(graph: unknown, name: string) {
    await ensureServer();
    const project = await makeProject(page, `Run ${name}`);
    const workflow = await importWorkflow(page, project, graph, name);
    return { project, workflow };
  }

  test("a server makes a catalog entry and a deleted server takes it away", async () => {
    // Before any server: no entry, and the run operation is not offered.
    expect(await catalogOf(page)).toEqual([]);
    const operations = await getJson<Array<{ name: string }>>(page, "/api/cs/operations");
    expect(operations.body.map((operation) => operation.name)).not.toContain("gen.run");

    const project = await makeProject(page, "Catalog");
    await collectEvents(page, project);
    const catalogEvents = async (): Promise<number> =>
      (await eventsOf(page)).filter((event) => event.kind === "catalog").length;
    const before = await catalogEvents();

    const saved = await registerServer(page, comfy.url);
    await expect.poll(async () => (await catalogOf(page)).length, { timeout: 10_000 }).toBe(1);
    const [entry] = await catalogOf(page);
    expect(entry).toMatchObject({
      primitive: "graph",
      provider: "comfy",
      target: saved.id,
      problem: null,
    } satisfies Partial<WireEntry>);
    expect(entry?.description).toContain(SERVER_NAME);
    expect(JSON.stringify(entry?.facts)).toContain(SERVER_NAME);
    expect(JSON.stringify(entry?.facts)).toContain(FAKE_VERSION);
    expect(JSON.stringify(entry?.facts)).toContain(FAKE_DEVICE);
    await expect.poll(catalogEvents, { timeout: 10_000 }).toBeGreaterThan(before);
    expect(
      (await getJson<Array<{ name: string }>>(page, "/api/cs/operations")).body.map(
        (operation) => operation.name,
      ),
    ).toContain("gen.run");

    // The entry goes with the server, and the stream says so.
    const afterAdd = await catalogEvents();
    const removed = await postJson<unknown>(page, SERVER_ROUTES.delete, { id: saved.id });
    expect(removed.status).toBe(200);
    await expect.poll(async () => (await catalogOf(page)).length, { timeout: 10_000 }).toBe(0);
    await expect.poll(catalogEvents, { timeout: 10_000 }).toBeGreaterThan(afterAdd);
    expect(
      (await getJson<Array<{ name: string }>>(page, "/api/cs/operations")).body.map(
        (operation) => operation.name,
      ),
    ).not.toContain("gen.run");
    server = null;
  });

  test("a run goes pending, running, done with progress, and its output waits for review", async () => {
    const { project, workflow } = await setup(SAMPLER_GRAPH, "sampler");
    // Slow enough that the stream (one progress event per 200 ms) carries several steps.
    comfy.script({ steps: 8, stepDelayMs: 120 });
    await collectEvents(page, project);
    const promptsBefore = comfy.prompts.length;
    const viewsBefore = comfy.views.length;

    const started = await startRun(page, project, {
      workflow,
      count: 1,
      values: { "6.text": "a blue cat", "3.steps": 8 },
    });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ operation: "gen.run", actor: "user" });
    expect(started.body.status).toBe("pending");
    const record = started.body.id;

    // While it runs, the state's progress for the record names the sampler and its steps.
    await expect
      .poll(async () => (await stateOf(page, project)).progress[record]?.step?.max, {
        timeout: RUN_TIMEOUT_MS,
      })
      .toBe(8);
    expect((await stateOf(page, project)).progress[record]).toMatchObject({
      label: "KSampler",
      part: { index: 1, count: 1 },
    });

    const ended = await waitEnded(page, project, record);
    expect(ended.status).toBe("done");
    // The record's progress is gone once it ended.
    expect((await stateOf(page, project)).progress[record]).toBeUndefined();

    const events = await eventsOf(page);
    expect(statusesOf(events, record)).toEqual(expect.arrayContaining(["running", "done"]));
    expect(statusesOf(events, record).indexOf("running")).toBeLessThan(
      statusesOf(events, record).indexOf("done"),
    );
    const progress = progressOf(events, record);
    expect(progress.length).toBeGreaterThan(1);
    expect(progress.some((one) => one.label === "KSampler" && one.step?.max === 8)).toBe(true);
    expect(progress.every((one) => one.part?.index === 1 && one.part.count === 1)).toBe(true);
    // The steps only go forward, and no progress follows the end.
    const steps = progress.flatMap((one) => (one.step === null ? [] : [one.step.value]));
    expect(steps).toEqual(steps.toSorted((a, b) => a - b));
    const lastProgress = events.findLastIndex(
      (event) => event.kind === "progress" && event.data?.["record"] === record,
    );
    const endedAt = events.findIndex(
      (event) =>
        event.kind === "update" &&
        Reflect.get(Object(event.data?.["record"]), "id") === record &&
        Reflect.get(Object(event.data?.["record"]), "status") === "done",
    );
    expect(lastProgress).toBeLessThan(endedAt);

    // One output, waiting for review, with the bytes the fake served.
    expect(ended.outputs).toHaveLength(1);
    const [output] = ended.outputs;
    if (output === undefined) throw new Error("The record has no output.");
    const state = await stateOf(page, project);
    expect(state.components.asset.items[output]).toMatchObject({
      origin: "output",
      review: "pending",
    });
    expect(comfy.views).toHaveLength(viewsBefore + 1);
    const served = comfy.views[viewsBefore];
    if (served === undefined) throw new Error("The fake served nothing.");
    expect((await assetBytes(page, output)).equals(Buffer.from(fakeOutput(served.filename)))).toBe(
      true,
    );
    expect(output).toBe(assetIdOf(served.filename));

    // The fake took one prompt, whose graph carries the values; the record names the run.
    expect(comfy.prompts).toHaveLength(promptsBefore + 1);
    const prompt = comfy.prompts.at(-1);
    expect(prompt?.graph["6"]?.inputs["text"]).toBe("a blue cat");
    expect(prompt?.graph["3"]?.inputs["steps"]).toBe(8);
    expect(ended.report?.runs).toHaveLength(1);
    expect(ended.report?.runs?.[0]?.run).toBe(prompt?.id);
    expect(ended.report?.runs?.[0]?.outputs).toEqual([output]);
  });

  test("a media input is uploaded under a name made from the asset, and the template stays as it was", async () => {
    const { project, workflow } = await setup(MEDIA_GRAPH, "media");
    const asset = await uploadAsset(page, project, "red.png", PNG_RED_BASE64);
    const uploadsBefore = comfy.uploads.length;
    const promptsBefore = comfy.prompts.length;
    const viewsBefore = comfy.views.length;
    const templateBefore = (await stateOf(page, project)).components.workflow.items[workflow];

    const started = await startRun(page, project, { workflow, media_fields: ["1.image"] }, [
      { role: "media", ref: asset },
    ]);
    expect(started.status).toBe(200);
    const ended = await waitEnded(page, project, started.body.id);
    expect(ended.status).toBe("done");

    expect(comfy.views).toHaveLength(viewsBefore + 1);
    expect(comfy.uploads).toHaveLength(uploadsBefore + 1);
    const upload = comfy.uploads.at(-1);
    expect(upload?.name).toMatch(/^cs_[0-9a-f]{16}\.png$/);
    expect(upload?.bytes).toBe(Buffer.from(PNG_RED_BASE64, "base64").length);
    expect(comfy.prompts).toHaveLength(promptsBefore + 1);
    expect(comfy.prompts.at(-1)?.graph["1"]?.inputs["image"]).toBe(upload?.name);

    // The workflow is a template: what is stored is the graph it was made from.
    const templateAfter = (await stateOf(page, project)).components.workflow.items[workflow];
    expect(templateAfter).toEqual(templateBefore);
    const stored = JSON.parse((await assetBytes(page, String(templateAfter?.graph))).toString());
    expect(stored["1"].inputs.image).toBe("cs-test-input.png");

    // Reusing the same asset uploads with `overwrite=true`, so the hashed name never gets a `(1)` copy.
    const again = await startRun(page, project, { workflow, media_fields: ["1.image"] }, [
      { role: "media", ref: asset },
    ]);
    expect(again.status).toBe(200);
    const againEnded = await waitEnded(page, project, again.body.id);
    expect(againEnded.status).toBe("done");
    expect(comfy.uploads.at(-1)?.name).toBe(upload?.name);
    expect(comfy.prompts.at(-1)?.graph["1"]?.inputs["image"]).toBe(upload?.name);
  });

  test("a server that refuses the submission ends the run `not_queued` and is no run", async () => {
    const { project, workflow } = await setup(SAMPLER_GRAPH, "refused");
    comfy.script({ rejectPrompt: "Value not in list: ckpt_name" });
    const promptsBefore = comfy.prompts.length;
    const viewsBefore = comfy.views.length;

    const started = await startRun(page, project, { workflow });
    expect(started.status).toBe(200);
    const ended = await waitEnded(page, project, started.body.id);
    expect(ended).toMatchObject({ status: "failed", error: { code: "not_queued" }, outputs: [] });
    expect(ended.error?.message).toContain("Value not in list: ckpt_name");
    expect(comfy.prompts).toHaveLength(promptsBefore);
    expect(comfy.views).toHaveLength(viewsBefore);

    // The batch is one failed record with nothing made: no run is counted in a report (a batch whose
    // every run was refused keeps none, as gen.list reads it).
    expect((await batchesOf(page, project)).map((entry) => [entry.id, entry.status])).toEqual([
      [started.body.id, "failed"],
    ]);
    expect(ended.report?.runs ?? []).toEqual([]);
    const state = await stateOf(page, project);
    expect(Object.values(state.components.asset.items)).toEqual([]);
  });

  test("a run that fails on the server ends `run_failed` with its message and makes no asset", async () => {
    const { project, workflow } = await setup(SAMPLER_GRAPH, "failed");
    comfy.script({ failRun: "CUDA out of memory (cs-test)" });
    const promptsBefore = comfy.prompts.length;
    const viewsBefore = comfy.views.length;

    const started = await startRun(page, project, { workflow });
    expect(started.status).toBe(200);
    const ended = await waitEnded(page, project, started.body.id);
    expect(ended).toMatchObject({ status: "failed", error: { code: "run_failed" }, outputs: [] });
    expect(ended.error?.message).toContain("CUDA out of memory (cs-test)");
    // This one was accepted: the fake has the prompt, and no output was fetched.
    expect(comfy.prompts).toHaveLength(promptsBefore + 1);
    expect(comfy.views).toHaveLength(viewsBefore);
    expect(Object.values((await stateOf(page, project)).components.asset.items)).toEqual([]);
  });

  test("stopping a running record interrupts the server and ends the record cancelled", async () => {
    const { project, workflow } = await setup(SAMPLER_GRAPH, "stopped");
    comfy.script({ hold: true });
    const interruptsBefore = comfy.interrupts;
    const viewsBefore = comfy.views.length;
    const deletedBefore = comfy.deleted.length;

    const started = await startRun(page, project, { workflow });
    expect(started.status).toBe(200);
    const record = started.body.id;
    // Running means the server has the prompt: the fake holds it after `execution_start`.
    await expect
      .poll(
        async () => (await batchesOf(page, project)).find((entry) => entry.id === record)?.status,
        { timeout: RUN_TIMEOUT_MS },
      )
      .toBe("running");
    await expect.poll(() => comfy.prompts.length, { timeout: RUN_TIMEOUT_MS }).toBeGreaterThan(0);

    const stopped = await postJson<WireRecord>(page, "/api/cs/record/cancel", { project, record });
    expect(stopped.status).toBe(200);
    const ended = await waitEnded(page, project, record);
    expect(ended.status).toBe("cancelled");
    expect(ended.outputs).toEqual([]);
    // The server was asked to stop the run, by the interrupt or by taking it off the queue.
    expect(comfy.interrupts + comfy.deleted.length).toBeGreaterThan(
      interruptsBefore + deletedBefore,
    );
    expect(comfy.views).toHaveLength(viewsBefore);
    expect(Object.values((await stateOf(page, project)).components.asset.items)).toEqual([]);
  });

  test("a server without a usable socket still finishes the run with its output", async () => {
    const { project, workflow } = await setup(SAMPLER_GRAPH, "no-socket");
    comfy.script({ ws: false });

    const started = await startRun(page, project, { workflow });
    expect(started.status).toBe(200);
    const ended = await waitEnded(page, project, started.body.id);
    expect(ended.status).toBe("done");
    expect(ended.outputs).toHaveLength(1);
    expect(Object.values((await stateOf(page, project)).components.asset.items)).toEqual([
      expect.objectContaining({ origin: "output", review: "pending" }),
    ]);
  });

  test("a batch of two runs queues two prompts in order and reports 1 of 2, then 2 of 2", async () => {
    const { project, workflow } = await setup(SAMPLER_GRAPH, "batch");
    comfy.script({ steps: 4, stepDelayMs: 150 });
    await collectEvents(page, project);
    const promptsBefore = comfy.prompts.length;
    const viewsBefore = comfy.views.length;

    const started = await startRun(page, project, { workflow, count: 2 });
    expect(started.status).toBe(200);
    const ended = await waitEnded(page, project, started.body.id);
    expect(ended.status).toBe("done");

    expect(comfy.prompts).toHaveLength(promptsBefore + 2);
    const [first, second] = comfy.prompts.slice(promptsBefore);
    expect(ended.report?.runs?.map((run) => run.run)).toEqual([first?.id, second?.id]);
    // Fresh seeds for each run.
    expect(first?.graph["3"]?.inputs["seed"]).not.toBe(second?.graph["3"]?.inputs["seed"]);
    expect(ended.outputs).toHaveLength(2);
    expect(comfy.views).toHaveLength(viewsBefore + 2);
    expect(ended.report?.runs?.map((run) => run.outputs.length)).toEqual([1, 1]);

    const parts = progressOf(await eventsOf(page), started.body.id).flatMap((one) =>
      one.part === null ? [] : [`${String(one.part.index)}/${String(one.part.count)}`],
    );
    expect(parts[0]).toBe("1/2");
    expect(parts.at(-1)).toBe("2/2");
    expect(new Set(parts)).toEqual(new Set(["1/2", "2/2"]));
    // Never back to the first run after the second began.
    expect(parts.join(",")).not.toMatch(/2\/2,1\/2/);
  });

  test("two registered servers run batches in parallel while a second batch on the same server waits", async () => {
    const first = await ensureServer();
    const second = await startFakeComfy({ stepDelayMs: 20, steps: 3 });
    let secondServer: WireServer | null = null;
    try {
      secondServer = await registerServer(page, second.url, "Desk GPU 2");
      await expect.poll(async () => (await catalogOf(page)).length, { timeout: 10_000 }).toBe(2);

      const project = await makeProject(page, "Parallel servers");
      const workflow = await importWorkflow(page, project, SAMPLER_GRAPH, "sampler");
      const promptsA = comfy.prompts.length;
      const promptsB = second.prompts.length;
      comfy.script({ hold: true });
      second.script({ hold: true });

      const r1 = await startRun(page, project, {
        workflow,
        target: { provider: "comfy", target: first.id },
      });
      const r2 = await startRun(page, project, {
        workflow,
        target: { provider: "comfy", target: first.id },
      });
      const r3 = await startRun(page, project, {
        workflow,
        target: { provider: "comfy", target: secondServer.id },
      });
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r3.status).toBe(200);

      await expect
        .poll(
          async () => {
            const batches = await batchesOf(page, project);
            const statusOf = (id: string) => batches.find((entry) => entry.id === id)?.status;
            return {
              s1: statusOf(r1.body.id),
              s2: statusOf(r2.body.id),
              s3: statusOf(r3.body.id),
              pA: comfy.prompts.length - promptsA,
              pB: second.prompts.length - promptsB,
            };
          },
          { timeout: RUN_TIMEOUT_MS },
        )
        .toEqual({ s1: "running", s2: "pending", s3: "running", pA: 1, pB: 1 });

      second.release();
      const ended3 = await waitEnded(page, project, r3.body.id);
      expect(ended3.status).toBe("done");
      expect(comfy.prompts).toHaveLength(promptsA + 1);
      expect(
        (await batchesOf(page, project)).find((entry) => entry.id === r2.body.id)?.status,
      ).toBe("pending");

      comfy.release();
      const [ended1, ended2] = await Promise.all([
        waitEnded(page, project, r1.body.id),
        waitEnded(page, project, r2.body.id),
      ]);
      expect(ended1.status).toBe("done");
      expect(ended2.status).toBe("done");
      expect(comfy.prompts).toHaveLength(promptsA + 2);
      expect(second.prompts).toHaveLength(promptsB + 1);
    } finally {
      comfy.release();
      second.release();
      if (secondServer !== null) {
        await postJson<unknown>(page, SERVER_ROUTES.delete, { id: secondServer.id }).catch(
          () => undefined,
        );
        await expect.poll(async () => (await catalogOf(page)).length, { timeout: 10_000 }).toBe(1);
      }
      await second.close();
    }
  });
});

test.skipIf(REAL_SERVER === "")(
  "a real ComfyUI server runs a two-node graph and its PNG waits for review",
  async () => {
    const dsh = await launchDsh();
    try {
      const session = await openPage(dsh.url);
      try {
        const { page } = session;
        const saved = await registerServer(page, REAL_SERVER, "Real server");
        await expect
          .poll(async () => (await catalogOf(page)).map((entry) => entry.target), {
            timeout: 15_000,
          })
          .toEqual([saved.id]);
        const project = await makeProject(page, "Real run");
        const workflow = await importWorkflow(page, project, EMPTY_GRAPH, "empty");
        const started = await startRun(page, project, { workflow });
        expect(started.status).toBe(200);
        const ended = await waitEnded(page, project, started.body.id);
        expect(ended.status).toBe("done");
        expect(ended.outputs).toHaveLength(1);
        const [output] = ended.outputs;
        if (output === undefined) throw new Error("The record has no output.");
        const state = await stateOf(page, project);
        expect(state.components.asset.items[output]).toMatchObject({
          origin: "output",
          review: "pending",
        });
        // The media type is a fact of the asset store, on the state's `assets` list.
        expect(state.assets.find((asset) => asset.id === output)?.mime).toBe("image/png");
        expect((await assetBytes(page, output)).subarray(0, 8).toString("hex")).toBe(
          "89504e470d0a1a0a",
        );
        expect(session.issues).toEqual([]);
      } finally {
        await session.close();
      }
    } finally {
      await dsh.stop();
    }
  },
  120_000,
);
