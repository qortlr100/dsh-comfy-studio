// Comfy Cloud and Modal as places to run (stage 4-3, docs/archive/PLAN_4-3.md) on a real dsh, against the
// fakes of each service (`cloud-fake.ts`, `modal-fake.ts`). For each kind, on one home:
//
//   1. the server is registered through the settings routes with a fake key and becomes an entry;
//   2. a workflow runs on it: the record runs and ends `done`, its output waits for review;
//   3. stopping a running record sends that kind's cancel and ends it `cancelled`;
//   4. a refused submission ends `not_queued`, with the server's words scrubbed of the key (Modal:
//      the gateway's refusal; a graph the worker refuses is a failed run, `run_failed`);
//   5. the key is in no answer, page, log or file but dsh's credential store;
//   6. dsh restarts mid-run and the record follows the run the service still holds.
//
// The fakes follow the wire format our clients speak; the real services are not reached (미확인).

import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { LOST_RUN_MESSAGE } from "../../packages/comfy-provider/src/run.ts";
import { SERVER_ROUTES } from "../../packages/comfy-servers/src/types.ts";
import { openPage } from "../harness/browser.ts";
import type { PageSession } from "../harness/browser.ts";
import { createTestHome, launchDsh } from "../harness/dsh.ts";
import type { DshInstance, TestHome } from "../harness/dsh.ts";
import { removeTempFiles } from "./chat-rig.ts";
import { startFakeCloud } from "./cloud-fake.ts";
import type { FakeCloud } from "./cloud-fake.ts";
import {
  RUN_TIMEOUT_MS,
  SAMPLER_GRAPH,
  catalogOf,
  collectEvents,
  eventsOf,
  getJson,
  importWorkflow,
  makeProject,
  postJson,
  startRun,
  stateOf,
  timingPatch,
  waitEnded,
} from "./comfy-provider-rig.ts";
import type { StreamEvent, WireRecord } from "./comfy-provider-rig.ts";
import { startFakeModal } from "./modal-fake.ts";
import type { FakeModal } from "./modal-fake.ts";

const CLOUD_KEY = "cs-fake-cloud-key-4242424242";

/** One kind's fake, as the tests drive it. */
interface KindRig {
  readonly label: string;
  /** The address the user registers. */
  readonly url: string;
  /** The key the user types. */
  readonly key: string;
  /** Every text that must stay in the credential store: the key and, for a token, its halves. */
  readonly secrets: readonly string[];
  /** How many graphs the service took. */
  submitted(): number;
  /** The id the service gave the last graph it took. */
  lastRun(): string | undefined;
  /** How many cancels (of any shape) reached the service. */
  cancels(): number;
  /** How many output files the service served. */
  views(): number;
  hold(): void;
  release(): void;
  /** Make the next submissions refused, with a message that carries `secret`. */
  refuse(secret: string): void;
  /** Back to the default script. */
  reset(): void;
  close(): Promise<void>;
}

type CloudRig = KindRig & { readonly kind: "cloud"; readonly fake: FakeCloud };
type ModalRig = KindRig & { readonly kind: "modal"; readonly fake: FakeModal };
type Rig = CloudRig | ModalRig;

async function cloudRig(): Promise<Rig> {
  const fake = await startFakeCloud(CLOUD_KEY, { stepDelayMs: 100, steps: 6 });
  return {
    fake,
    kind: "cloud",
    label: "Comfy Cloud",
    url: fake.url,
    key: CLOUD_KEY,
    secrets: [CLOUD_KEY],
    submitted: () => fake.engine.prompts.length,
    lastRun: () => fake.engine.prompts.at(-1)?.id,
    cancels: () => fake.engine.interrupts + fake.engine.deleted.length,
    views: () => fake.engine.views.length,
    hold: () => {
      fake.engine.script({ hold: true });
    },
    release: () => {
      fake.engine.release();
    },
    refuse: (secret) => {
      fake.engine.script({ rejectPrompt: `Value not in list: ckpt_name (key ${secret})` });
    },
    reset: () => {
      fake.engine.release();
      fake.engine.script({ rejectPrompt: undefined, failRun: undefined, hold: false });
    },
    close: () => fake.close(),
  };
}

async function modalRig(): Promise<Rig> {
  const fake = await startFakeModal({ coldStartMs: 80, stepDelayMs: 100, steps: 6 });
  return {
    fake,
    kind: "modal",
    label: "Modal",
    url: fake.url,
    key: fake.token,
    secrets: [fake.token, fake.tokenId, fake.tokenSecret],
    submitted: () => fake.calls.length,
    lastRun: () => fake.calls.at(-1)?.id,
    cancels: () => fake.cancels.length,
    views: () => fake.views.length,
    hold: () => {
      fake.script({ hold: true });
    },
    release: () => {
      fake.release();
    },
    refuse: (secret) => {
      fake.script({ rejectRun: `request refused for ${secret}` });
    },
    reset: () => {
      fake.release();
      fake.script({ rejectRun: undefined, failRun: undefined, hold: false });
    },
    close: () => fake.close(),
  };
}

/** One launch of dsh with a signed-in page. */
interface Launched {
  dsh: DshInstance;
  session: PageSession;
  page: Page;
}

async function launch(home: TestHome, again: boolean): Promise<Launched> {
  const dsh = await launchDsh({ home, patches: [timingPatch()] });
  try {
    const session = await openPage(dsh.url, { dismissFirstRun: !again });
    return { dsh, session, page: session.page };
  } catch (error) {
    await dsh.stop();
    throw error;
  }
}

async function shutDown(launched: Launched, issues = true): Promise<void> {
  try {
    if (issues) expect(launched.session.issues).toEqual([]);
  } finally {
    await launched.session.close();
    await launched.dsh.stop();
  }
}

/** Every file under `dir` that holds `needle`. */
function filesHolding(dir: string, needle: string): string[] {
  const found: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) walk(path);
      else if (stat.size < 20_000_000 && readFileSync(path).includes(needle)) found.push(path);
    }
  };
  walk(dir);
  return found;
}

/** The statuses the stream's `update` events gave a record, in order. */
function statusesOf(events: StreamEvent[], record: string): string[] {
  return events.flatMap((event) => {
    const entry = event.kind === "update" ? event.data?.["record"] : undefined;
    if (typeof entry !== "object" || entry === null) return [];
    return Reflect.get(entry, "id") === record ? [String(Reflect.get(entry, "status"))] : [];
  });
}

/** How many `progress` events the stream carried for a record with a step. */
function stepsOf(events: StreamEvent[], record: string): number {
  return events.filter((event) => {
    if (event.kind !== "progress" || event.data?.["record"] !== record) return false;
    const progress: unknown = event.data["progress"];
    return (
      typeof progress === "object" && progress !== null && Reflect.get(progress, "step") !== null
    );
  }).length;
}

async function folderOf(page: Page, project: string): Promise<string> {
  const projects = await getJson<Array<{ id: string; path: string }>>(page, "/api/cs/projects");
  const found = projects.body.find((entry) => entry.id === project);
  if (found === undefined) throw new Error("The project is not listed.");
  return found.path;
}

function checkpointFile(folder: string, record: string): string {
  return join(folder, ".comfy-studio", "checkpoints", `${record}.json`);
}

async function recordOf(page: Page, project: string, record: string): Promise<WireRecord> {
  const found = (await stateOf(page, project)).components.proj.records.find(
    (entry) => entry.id === record,
  );
  if (found === undefined) throw new Error("The record is not in the state.");
  return found;
}

afterEach(removeTempFiles);

describe.each([
  ["cloud", cloudRig],
  ["modal", modalRig],
] as const)("a %s server", (_kind, makeRig) => {
  let rig: Rig;
  let home: TestHome;
  let launched: Launched | null = null;
  let serverId = "";

  const page = (): Page => {
    if (launched === null) throw new Error("dsh is not up.");
    return launched.page;
  };

  /** A project with a workflow made from the sampler graph. */
  async function setup(name: string): Promise<{ project: string; workflow: string }> {
    const project = await makeProject(page(), `${rig.label} ${name}`);
    const workflow = await importWorkflow(page(), project, SAMPLER_GRAPH, name);
    return { project, workflow };
  }

  beforeAll(async () => {
    rig = await makeRig();
    home = createTestHome();
    try {
      launched = await launch(home, false);
    } catch (error) {
      home.remove();
      await rig.close();
      throw error;
    }
  }, 60_000);

  afterAll(async () => {
    try {
      if (launched !== null) await shutDown(launched);
    } finally {
      home.remove();
      await rig.close();
    }
  }, 30_000);

  afterEach(() => {
    rig.reset();
  });

  test("registered with a key through the settings routes, it becomes a place to run", async () => {
    const saved = await postJson<{
      server: { id: string; kind: string; secrets: Record<string, boolean> };
    }>(page(), SERVER_ROUTES.save, {
      draft: {
        name: `${rig.label} fake`,
        kind: rig.kind,
        base_url: rig.url,
        secrets: { key: rig.key },
      },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.server).toMatchObject({ kind: rig.kind, secrets: { key: true } });
    serverId = saved.body.server.id;

    const tested = await postJson<{ ok: boolean }>(page(), SERVER_ROUTES.test, { id: serverId });
    expect(tested.body).toMatchObject({ ok: true });
    await expect
      .poll(async () => (await catalogOf(page())).map((entry) => [entry.target, entry.problem]), {
        timeout: 10_000,
      })
      .toEqual([[serverId, null]]);
  });

  test("a workflow runs on it and its output waits for review", async () => {
    const { project, workflow } = await setup("run");
    await collectEvents(page(), project);
    const submitted = rig.submitted();
    const views = rig.views();

    const started = await startRun(page(), project, { workflow });
    expect(started.status).toBe(200);
    expect(started.body.status).toBe("pending");
    const record = started.body.id;
    const ended = await waitEnded(page(), project, record);
    expect(ended.status).toBe("done");
    expect(ended.outputs).toHaveLength(1);
    const [output] = ended.outputs;
    if (output === undefined) throw new Error("The record has no output.");
    const state = await stateOf(page(), project);
    expect(state.components.asset.items[output]).toMatchObject({
      origin: "output",
      review: "pending",
    });
    expect(rig.submitted()).toBe(submitted + 1);
    expect(rig.views()).toBe(views + 1);
    expect(ended.report?.runs?.map((run) => run.run)).toEqual([rig.lastRun()]);

    const events = await eventsOf(page());
    const statuses = statusesOf(events, record);
    expect(statuses).toEqual(expect.arrayContaining(["running", "done"]));
    expect(statuses.indexOf("running")).toBeLessThan(statuses.indexOf("done"));
    // Progress came: from the socket on Comfy Cloud, from the polls on Modal.
    expect(stepsOf(events, record)).toBeGreaterThan(0);

    if (rig.kind === "cloud") {
      const { fake } = rig;
      expect(fake.promptKeys).toBeGreaterThan(0);
      expect(fake.socketTokens).toBeGreaterThan(0);
      // The signed storage address was followed without the key.
      expect(fake.storage.length).toBeGreaterThan(0);
      expect(fake.storage.every((request) => !request.keyed)).toBe(true);
    } else {
      const { fake } = rig;
      // Every output was stored, so the volume copy and the job record were released.
      const run = rig.lastRun() ?? "";
      expect(fake.deletedFiles.filter((path) => path.startsWith(`${run}/`))).toHaveLength(1);
      expect(fake.deletedJobs).toContain(run);
    }
  });

  test("stopping a running record sends the kind's cancel and ends it cancelled", async () => {
    const { project, workflow } = await setup("stop");
    rig.hold();
    const submitted = rig.submitted();
    const cancels = rig.cancels();
    const views = rig.views();

    const started = await startRun(page(), project, { workflow });
    expect(started.status).toBe(200);
    const record = started.body.id;
    await expect
      .poll(async () => (await recordOf(page(), project, record)).status, {
        timeout: RUN_TIMEOUT_MS,
      })
      .toBe("running");
    await expect.poll(() => rig.submitted(), { timeout: RUN_TIMEOUT_MS }).toBe(submitted + 1);

    const stopped = await postJson<WireRecord>(page(), "/api/cs/record/cancel", {
      project,
      record,
    });
    expect(stopped.status).toBe(200);
    const ended = await waitEnded(page(), project, record);
    expect(ended.status).toBe("cancelled");
    expect(ended.outputs).toEqual([]);
    expect(rig.cancels()).toBeGreaterThan(cancels);
    if (rig.kind === "modal") {
      const { fake } = rig;
      expect(fake.cancels.at(-1)).toBe(rig.lastRun());
    }
    expect(rig.views()).toBe(views);
  });

  test("a refused submission ends `not_queued`, the server's words scrubbed", async () => {
    const { project, workflow } = await setup("refused");
    const secret = rig.secrets.at(-1) ?? rig.key;
    rig.refuse(secret);
    const submitted = rig.submitted();

    const started = await startRun(page(), project, { workflow });
    expect(started.status).toBe(200);
    const ended = await waitEnded(page(), project, started.body.id);
    expect(ended).toMatchObject({ status: "failed", error: { code: "not_queued" }, outputs: [] });
    expect(ended.error?.message).toContain("[redacted]");
    for (const one of rig.secrets) expect(ended.error?.message).not.toContain(one);
    expect(rig.submitted()).toBe(submitted);
    expect(ended.report?.runs ?? []).toEqual([]);

    if (rig.kind === "modal") {
      // The gateway takes any graph; one the worker's ComfyUI refuses is a run that failed.
      const { fake } = rig;
      fake.script({
        rejectRun: undefined,
        failRun: `Prompt outputs failed validation: Value not in list (${secret})`,
      });
      const again = await startRun(page(), project, { workflow });
      const failed = await waitEnded(page(), project, again.body.id);
      expect(failed).toMatchObject({
        status: "failed",
        error: { code: "run_failed" },
        outputs: [],
      });
      expect(failed.error?.message).toContain("Prompt outputs failed validation");
      expect(failed.error?.message).not.toContain(secret);
      expect(rig.submitted()).toBe(submitted + 1);
    }
  });

  test("the key is in no answer, page, log or file but the credential store", async () => {
    const answers = [
      JSON.stringify(await getJson<unknown>(page(), SERVER_ROUTES.list)),
      JSON.stringify(await getJson<unknown>(page(), "/api/cs/catalog")),
      JSON.stringify(await getJson<unknown>(page(), "/api/cs/projects")),
    ];
    const projects = await getJson<Array<{ id: string }>>(page(), "/api/cs/projects");
    for (const project of projects.body) {
      answers.push(JSON.stringify(await stateOf(page(), project.id)));
    }
    const pageText = await page().content();
    const root = dirname(home.dshHome);
    for (const secret of rig.secrets) {
      for (const answer of answers) expect(answer).not.toContain(secret);
      expect(pageText).not.toContain(secret);
      expect(launched?.dsh.output()).not.toContain(secret);
      expect(filesHolding(root, secret)).toEqual([join(home.dshHome, ".credentials.yaml")]);
    }
  });

  test("a run that dsh's restart interrupts goes on and brings its output", async () => {
    const { project, workflow } = await setup("restart");
    const folder = await folderOf(page(), project);
    rig.hold();
    const submitted = rig.submitted();
    const started = await startRun(page(), project, { workflow });
    expect(started.status).toBe(200);
    const record = started.body.id;
    await expect.poll(() => rig.submitted(), { timeout: RUN_TIMEOUT_MS }).toBe(submitted + 1);
    await expect
      .poll(() => existsSync(checkpointFile(folder, record)), { timeout: RUN_TIMEOUT_MS })
      .toBe(true);
    const run = rig.lastRun();
    const cancels = rig.cancels();

    const first = launched;
    launched = null;
    if (first !== null) await shutDown(first);
    // dsh's shutdown sends the service nothing.
    expect(rig.cancels()).toBe(cancels);

    launched = await launch(home, true);
    await expect
      .poll(async () => (await stateOf(page(), project)).progress[record]?.part, {
        timeout: RUN_TIMEOUT_MS,
      })
      .toEqual({ index: 1, count: 1 });
    rig.release();
    const ended = await waitEnded(page(), project, record);
    expect(ended.status).toBe("done");
    expect(ended.outputs).toHaveLength(1);
    // Followed, not submitted again.
    expect(rig.submitted()).toBe(submitted + 1);
    expect(ended.report?.runs?.map((one) => one.run)).toEqual([run]);
    const [output] = ended.outputs;
    if (output === undefined) throw new Error("The record has no output.");
    expect((await stateOf(page(), project)).components.asset.items[output]).toMatchObject({
      origin: "output",
      review: "pending",
    });
    expect(existsSync(checkpointFile(folder, record))).toBe(false);
  }, 120_000);

  test("a cloud run the server forgets ends failed with the lost-run sentence without waiting or cancelling", async () => {
    if (rig.kind !== "cloud") return;
    const { project, workflow } = await setup("lost");
    rig.hold();
    const submitted = rig.submitted();
    const cancels = rig.cancels();
    const started = await startRun(page(), project, { workflow });
    expect(started.status).toBe(200);
    const record = started.body.id;
    await expect
      .poll(async () => (await recordOf(page(), project, record)).status, {
        timeout: RUN_TIMEOUT_MS,
      })
      .toBe("running");
    await expect.poll(() => rig.submitted(), { timeout: RUN_TIMEOUT_MS }).toBe(submitted + 1);

    rig.fake.engine.forget();
    const ended = await waitEnded(page(), project, record);
    expect(ended).toMatchObject({
      status: "failed",
      error: { code: "run_failed", message: LOST_RUN_MESSAGE },
      outputs: [],
    });
    expect(rig.cancels()).toBe(cancels);
  });
});
