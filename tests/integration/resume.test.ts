// A generation that dsh's restart interrupts goes on (stage 4-2b, docs/archive/PLAN_4-2b.md): a run is
// started on the fake ComfyUI server (comfy-fake.ts) with the run held, dsh is taken down and
// launched again on the same home (and so the same projects folder), and the record that waited
// over the restart follows the run the server still holds. Each case is one pair of launches:
//
//   1. the run is released after the restart: the record ends `done` with its output for review;
//   2. the server forgot the run meanwhile: the record ends `failed` with the lost-run sentence;
//   3. the user stops the record after the restart: it ends `cancelled`, the server is asked once.
//
// What dsh's shutdown sends the server is asserted too: nothing. The last test runs only when
// CS_TEST_COMFY_URL names a real ComfyUI server; the address is never written here.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { LOST_RUN_MESSAGE } from "../../packages/comfy-provider/src/run.ts";
import { openPage } from "../harness/browser.ts";
import type { PageSession } from "../harness/browser.ts";
import { createTestHome, launchDsh } from "../harness/dsh.ts";
import type { DshInstance, TestHome } from "../harness/dsh.ts";
import { removeTempFiles } from "./chat-rig.ts";
import {
  EMPTY_GRAPH,
  RUN_TIMEOUT_MS,
  SAMPLER_GRAPH,
  catalogOf,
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
import type { WireRecord } from "./comfy-provider-rig.ts";
import { startFakeComfy } from "./comfy-fake.ts";
import type { FakeComfy } from "./comfy-fake.ts";

const REAL_SERVER = process.env["CS_TEST_COMFY_URL"] ?? "";

/** One launch of dsh with a signed-in page. */
interface Launched {
  dsh: DshInstance;
  session: PageSession;
  page: Page;
}

/** Where a started run is: its project, the project's folder and the record. */
interface Started {
  project: string;
  folder: string;
  record: string;
}

let comfy: FakeComfy;

beforeAll(async () => {
  comfy = await startFakeComfy({ stepDelayMs: 20, steps: 3 });
});

afterAll(async () => {
  await comfy.close();
});

afterEach(() => {
  comfy.release();
  comfy.script({ hold: false });
  removeTempFiles();
});

/**
 * Launch dsh on `home` and open a signed-in page.
 * @param home - the test home, kept across launches.
 * @param again - whether dsh ran on this home before: the first-run dialogs then do not come again.
 * @param timed - whether to lower the provider's timings (`timingPatch`); the real server keeps its own.
 * @returns the launch.
 */
async function launch(home: TestHome, again: boolean, timed = true): Promise<Launched> {
  // The patch file is made per launch: `removeTempFiles` takes it away after each test. A small
  // `lostCheckEvery`, so that a run whose server forgot it ends within a few polls.
  const patches = timed ? [timingPatch({ lostCheckEvery: 2 })] : [];
  const dsh = await launchDsh({ home, patches });
  try {
    const session = await openPage(dsh.url, { dismissFirstRun: !again });
    return { dsh, session, page: session.page };
  } catch (error) {
    await dsh.stop();
    throw error;
  }
}

/**
 * Close the page and take dsh down the harness's usual way (SIGTERM).
 * @param launched - the launch.
 * @param issues - whether the page must have logged no error.
 */
async function shutDown(launched: Launched, issues = true): Promise<void> {
  try {
    if (issues) expect(launched.session.issues).toEqual([]);
  } finally {
    await launched.session.close();
    await launched.dsh.stop();
  }
}

/**
 * @param page - a signed-in page.
 * @param project - the project's ID.
 * @returns the project's folder.
 */
async function folderOf(page: Page, project: string): Promise<string> {
  const projects = await getJson<Array<{ id: string; path: string }>>(page, "/api/cs/projects");
  const found = projects.body.find((entry) => entry.id === project);
  if (found === undefined) throw new Error("The project is not listed.");
  return found.path;
}

/** The checkpoint file of a record (`packages/project/src/checkpoints.ts`). */
function checkpointFile(folder: string, record: string): string {
  return join(folder, ".comfy-studio", "checkpoints", `${record}.json`);
}

/**
 * The record's status as the record file holds it: its line with every update line applied.
 * @param folder - the project's folder.
 * @param record - the record's ID.
 * @returns the status, or undefined when the file has no such record.
 */
function statusOnDisk(folder: string, record: string): string | undefined {
  let status: string | undefined;
  const lines = readFileSync(join(folder, ".comfy-studio", "records.jsonl"), "utf8").split("\n");
  for (const line of lines) {
    if (line === "") continue;
    const entry: unknown = JSON.parse(line);
    if (typeof entry !== "object" || entry === null) continue;
    const id = Reflect.get(entry, "id") ?? Reflect.get(entry, "update");
    const value: unknown = Reflect.get(entry, "status");
    if (id === record && typeof value === "string") status = value;
  }
  return status;
}

/** The record in the project's state. */
async function recordOf(page: Page, project: string, record: string): Promise<WireRecord> {
  const found = (await stateOf(page, project)).components.proj.records.find(
    (entry) => entry.id === record,
  );
  if (found === undefined) throw new Error("The record is not in the state.");
  return found;
}

/**
 * Register the fake, make a project with a workflow, and start a run that the fake holds; resolve once the record runs
 * and its checkpoint names the queued run.
 * @param page - a signed-in page.
 * @param name - the project's name.
 * @returns the run's place.
 */
async function startHeld(page: Page, name: string): Promise<Started> {
  await registerServer(page, comfy.url);
  await expect.poll(async () => (await catalogOf(page)).length, { timeout: 10_000 }).toBe(1);
  const project = await makeProject(page, name);
  const workflow = await importWorkflow(page, project, SAMPLER_GRAPH, "sampler");
  const folder = await folderOf(page, project);
  // Held from here on: `/system_stats` is held too, so the server is registered first.
  comfy.script({ hold: true });
  const promptsBefore = comfy.prompts.length;

  const started = await startRun(page, project, { workflow });
  expect(started.status).toBe(200);
  const record = started.body.id;
  await expect
    .poll(async () => (await recordOf(page, project, record)).status, { timeout: RUN_TIMEOUT_MS })
    .toBe("running");
  await expect
    .poll(() => comfy.prompts.length, { timeout: RUN_TIMEOUT_MS })
    .toBe(promptsBefore + 1);
  await expect
    .poll(() => existsSync(checkpointFile(folder, record)), { timeout: RUN_TIMEOUT_MS })
    .toBe(true);
  return { project, folder, record };
}

/**
 * Stop dsh while the run is held and check what the restart leaves: no cancel reached the server, the record is still
 * `running` on disk, and its checkpoint names the run.
 * @param launched - the first launch.
 * @param started - the run's place.
 */
async function stopWhileHeld(launched: Launched, started: Started): Promise<void> {
  const interrupts = comfy.interrupts;
  const deleted = comfy.deleted.length;
  await shutDown(launched);
  expect(comfy.interrupts).toBe(interrupts);
  expect(comfy.deleted).toHaveLength(deleted);
  expect(statusOnDisk(started.folder, started.record)).toBe("running");
  const saved: unknown = JSON.parse(
    readFileSync(checkpointFile(started.folder, started.record), "utf8"),
  );
  expect(saved).toEqual({
    v: 1,
    target: { provider: "comfy", target: expect.any(String) },
    runs: [],
    current: {
      index: 0,
      run: comfy.prompts.at(-1)?.id,
      seeds: { "3.seed": comfy.prompts.at(-1)?.graph["3"]?.inputs["seed"] },
    },
  });
}

/** Wait until the restarted dsh follows the record again: a resumed record reports its part as it starts. */
async function untilResumed(page: Page, started: Started): Promise<void> {
  await expect
    .poll(async () => (await stateOf(page, started.project)).progress[started.record]?.part, {
      timeout: RUN_TIMEOUT_MS,
    })
    .toEqual({ index: 1, count: 1 });
}

test("a held run goes on after a restart and its output waits for review", async () => {
  const home = createTestHome();
  try {
    const first = await launch(home, false);
    let started: Started;
    try {
      started = await startHeld(first.page, "Resumed");
    } catch (error) {
      await shutDown(first, false);
      throw error;
    }
    await stopWhileHeld(first, started);
    const prompts = comfy.prompts.length;
    const views = comfy.views.length;

    const second = await launch(home, true);
    try {
      await untilResumed(second.page, started);
      comfy.release();
      const ended = await waitEnded(second.page, started.project, started.record);
      expect(ended.status).toBe("done");
      expect(ended.outputs).toHaveLength(1);
      // The run was followed, not submitted again.
      expect(comfy.prompts).toHaveLength(prompts);
      expect(comfy.views).toHaveLength(views + 1);
      expect(ended.report?.runs?.map((run) => run.run)).toEqual([comfy.prompts.at(-1)?.id]);
      const [output] = ended.outputs;
      if (output === undefined) throw new Error("The record has no output.");
      const state = await stateOf(second.page, started.project);
      expect(state.components.asset.items[output]).toMatchObject({
        origin: "output",
        review: "pending",
      });
      expect(state.progress[started.record]).toBeUndefined();
      expect(existsSync(checkpointFile(started.folder, started.record))).toBe(false);
      expect(statusOnDisk(started.folder, started.record)).toBe("done");
    } finally {
      await shutDown(second);
    }
  } finally {
    home.remove();
  }
}, 120_000);

test("a run the server forgot during the restart ends failed with the lost-run sentence", async () => {
  const home = createTestHome();
  try {
    const first = await launch(home, false);
    let started: Started;
    try {
      started = await startHeld(first.page, "Forgotten");
    } catch (error) {
      await shutDown(first, false);
      throw error;
    }
    await stopWhileHeld(first, started);
    comfy.forget();
    const interrupts = comfy.interrupts;

    const second = await launch(home, true);
    try {
      const ended = await waitEnded(second.page, started.project, started.record);
      expect(ended.status).toBe("failed");
      expect(ended.error).toEqual({ code: "run_failed", message: LOST_RUN_MESSAGE });
      expect(ended.outputs).toEqual([]);
      // There was nothing left on the server to cancel.
      expect(comfy.interrupts).toBe(interrupts);
      expect(existsSync(checkpointFile(started.folder, started.record))).toBe(false);
    } finally {
      await shutDown(second);
    }
  } finally {
    home.remove();
  }
}, 120_000);

test("stopping a resumed record cancels the run on the server once and ends it cancelled", async () => {
  const home = createTestHome();
  try {
    const first = await launch(home, false);
    let started: Started;
    try {
      started = await startHeld(first.page, "Stopped");
    } catch (error) {
      await shutDown(first, false);
      throw error;
    }
    await stopWhileHeld(first, started);
    const interrupts = comfy.interrupts;
    const deleted = comfy.deleted.length;

    const second = await launch(home, true);
    try {
      await untilResumed(second.page, started);
      const stopped = await postJson<WireRecord>(second.page, "/api/cs/record/cancel", {
        project: started.project,
        record: started.record,
      });
      expect(stopped.status).toBe(200);
      const ended = await waitEnded(second.page, started.project, started.record);
      expect(ended.status).toBe("cancelled");
      expect(ended.error?.code).toBe("stopped");
      expect(ended.outputs).toEqual([]);
      // The run was running on the server: one interrupt, nothing taken off the queue.
      expect(comfy.interrupts).toBe(interrupts + 1);
      expect(comfy.deleted).toHaveLength(deleted);
      expect(existsSync(checkpointFile(started.folder, started.record))).toBe(false);
    } finally {
      await shutDown(second);
    }
  } finally {
    home.remove();
  }
}, 120_000);

test.skipIf(REAL_SERVER === "")(
  "a run on a real ComfyUI server that a restart interrupts still brings its output",
  async ({ annotate }) => {
    const home = createTestHome();
    try {
      const first = await launch(home, false, false);
      let started: Started;
      let doneBefore = false;
      try {
        const saved = await registerServer(first.page, REAL_SERVER, "Real server");
        await expect
          .poll(async () => (await catalogOf(first.page)).map((entry) => entry.target), {
            timeout: 15_000,
          })
          .toEqual([saved.id]);
        const project = await makeProject(first.page, "Real resume");
        const workflow = await importWorkflow(first.page, project, EMPTY_GRAPH, "empty");
        const folder = await folderOf(first.page, project);
        const run = await startRun(first.page, project, { workflow });
        expect(run.status).toBe(200);
        started = { project, folder, record: run.body.id };
        // Stop as soon as the server took the run (its checkpoint exists), or it already ended.
        await expect
          .poll(
            async () =>
              existsSync(checkpointFile(folder, started.record)) ||
              (await recordOf(first.page, project, started.record)).status === "done",
            { timeout: RUN_TIMEOUT_MS },
          )
          .toBe(true);
        doneBefore = (await recordOf(first.page, project, started.record)).status === "done";
      } finally {
        await shutDown(first);
      }

      const second = await launch(home, true, false);
      try {
        const ended = await waitEnded(second.page, started.project, started.record);
        expect(ended.status).toBe("done");
        expect(ended.outputs).toHaveLength(1);
        await annotate(
          doneBefore
            ? "The run had finished before dsh stopped; nothing was resumed."
            : "The run was resumed after the restart.",
        );
      } finally {
        await shutDown(second);
      }
    } finally {
      home.remove();
    }
  },
  120_000,
);
