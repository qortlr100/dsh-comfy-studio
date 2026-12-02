// Blender rendering (@cs/blender, stage 2-7, docs/archive/PLAN_2-7.md) on a real dsh. With a
// render worker configured the agent has the render and status tools. By default its render is a
// proposal; the user accepts it, the render runs in the background on the worker, its output
// enters the asset library for review and the worker's job is deleted. Once the user allows it in
// the project's settings, the agent's next render runs without a proposal.
//
// The first test uses the package's fake worker. The second renders for real and runs only when
// CS_TEST_BLENDER_URL names a render worker; the address is never written here.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { FakeWorker } from "../../packages/blender/src/testing/fake-worker.ts";
import { openPage, type PageSession } from "../harness/browser.ts";
import { createTestHome, launchDsh, type DshInstance, type TestHome } from "../harness/dsh.ts";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  BLENDER_TOOLS,
  TURN_TIMEOUT_MS,
  agentRequests,
  createProject,
  isTitleRequest,
  patchFile,
  removeTempFiles,
  seeText,
  send,
  solidPng,
  turnOf,
  visibleChat,
  waitIdle,
  withChat,
} from "./chat-rig.ts";
import type { ListedProject } from "./chat-rig.ts";

afterEach(removeTempFiles);

const RENDER_TOOL = "cs_blender_render";
const STATUS_TOOL = "cs_blender_status";
const REAL_WORKER = process.env["CS_TEST_BLENDER_URL"] ?? "";
/** A real render of a few small frames takes seconds; the worker may be busy with another job first. */
const REAL_RENDER_TIMEOUT_MS = 180_000;

/** Turns the default cube; the default scene has a camera and a light. */
const SCRIPT = [
  "import bpy",
  'cube = bpy.data.objects.get("Cube")',
  "if cube is not None:",
  "    cube.rotation_euler[2] = 0.0",
  '    cube.keyframe_insert(data_path="rotation_euler", frame=1)',
  "    cube.rotation_euler[2] = 1.5",
  '    cube.keyframe_insert(data_path="rotation_euler", frame=8)',
  'print("CS-SCRIPT-RAN")',
].join("\n");

const ONE_FRAME = {
  script: SCRIPT,
  frame_start: 1,
  frame_end: 1,
  width: 128,
  height: 96,
  samples: 2,
};
const ANIMATION = {
  script: SCRIPT,
  frame_start: 1,
  frame_end: 8,
  fps: 8,
  width: 161,
  height: 91,
  samples: 2,
  output: "mp4",
};

interface Answer<T> {
  status: number;
  body: T;
}

interface WireRecord {
  id: string;
  operation: string | null;
  status: string;
  actor: string;
  outputs: string[];
  error?: { code: string; message: string };
  report?: {
    job: string;
    settings: { width: number; height: number; output: string };
    frames: { start: number; end: number } | null;
    blender: string | null;
  };
}

interface WireStateBody {
  components: {
    proj: {
      records: WireRecord[];
      proposals: Record<string, { id: string; operation: string; status: string }>;
    };
    asset: { items: Record<string, { origin: string; review: string }> };
    blender: { settings: { agent_run: boolean } };
  };
}

function stateOf(page: Page, project: ListedProject): Promise<WireStateBody> {
  return page.evaluate<WireStateBody>(
    `fetch("/api/cs/state?project=${project.id}").then((response) => response.json())`,
  );
}

function postJson<T>(page: Page, path: string, body: unknown): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: ${JSON.stringify(JSON.stringify(body))},
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
}

/** The first bytes of an asset's file, as latin1 text. */
function headOf(page: Page, asset: string): Promise<string> {
  return page.evaluate<string>(
    `fetch("/api/cs/asset?id=${asset}", { cache: "no-store", headers: { range: "bytes=0-11" } })
      .then(async (response) => String.fromCharCode(...new Uint8Array(await response.arrayBuffer())))`,
  );
}

/**
 * Whether the turn has called a tool already. Not `afterTool`: a background render can finish
 * right after the call, and the project layer then tells the agent so in a project update, which
 * is a user message after the tool's result.
 */
function calledTool(request: FakeRequest): boolean {
  const start = request.messages.findLastIndex(
    (message) => message.role === "user" && message.text.startsWith("cs-turn:"),
  );
  return request.messages.slice(start + 1).some((message) => message.role === "tool");
}

/** The tool result of a turn's last request. */
function toolResult(requests: FakeRequest[]): string {
  return requests.at(-1)?.messages.findLast((message) => message.role === "tool")?.text ?? "";
}

/** The project's render records, as the state lists them. */
async function renders(page: Page, project: ListedProject): Promise<WireRecord[]> {
  const state = await stateOf(page, project);
  return state.components.proj.records.filter((record) => record.operation === "blender.render");
}

/** A script whose turns call one tool each: `status`, `frame` (one png), `animation` (an mp4). */
const script: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) return { text: "Blender chat" };
  const turn = turnOf(request);
  if (turn !== "status" && turn !== "frame" && turn !== "animation") return { text: "plain reply" };
  if (calledTool(request)) return { text: `called the tool (${turn})` };
  if (turn === "status")
    return { toolCalls: [{ name: STATUS_TOOL, arguments: { reason: "check the worker" } }] };
  return {
    toolCalls: [
      {
        name: RENDER_TOOL,
        arguments: { ...(turn === "frame" ? ONE_FRAME : ANIMATION), reason: `render the ${turn}` },
      },
    ],
  };
};

test("an agent's Blender render waits for the user by default, runs on the worker in the background, and runs at once when the project allows it", async () => {
  const worker = await FakeWorker.start();
  /** What the worker was asked to render, kept because a finished job is deleted there. */
  const asked: Array<{
    script: string | null;
    settings: Record<string, unknown>;
    files: string[];
  }> = [];
  worker.makeOutputs = (job) => {
    asked.push({ script: job.script, settings: job.settings, files: job.files });
    return job.settings["output"] === "png"
      ? [{ name: "frame_0001.png", bytes: solidPng(128, 96, [40, 90, 200]) }]
      : [{ name: "output.mp4", bytes: Buffer.from("not a real video") }];
  };
  try {
    await withChat(
      script,
      async ({ llm, session, page }) => {
        const project = await createProject(page);
        const chat = visibleChat(page);

        // The views are told that an agent's render depends on the state.
        const operations = await page.evaluate<Array<{ name: string; agent: string }>>(
          `fetch("/api/cs/operations").then((response) => response.json())`,
        );
        expect(operations).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "blender.render", agent: "by_state" }),
            expect.objectContaining({ name: "blender.settings", agent: "none" }),
          ]),
        );
        expect((await stateOf(page, project)).components.blender.settings).toEqual({
          agent_run: false,
        });

        // The status read answers at once and says what the agent may do.
        await send(page, "cs-turn:status is the render worker there?");
        await seeText(chat, "called the tool (status)");
        await waitIdle(page);
        const [offered] = agentRequests(llm, "status");
        expect(offered?.tools).toEqual(expect.arrayContaining(BLENDER_TOOLS));
        expect(offered?.tools).not.toContain("cs_blender_settings");
        const status = toolResult(agentRequests(llm, "status"));
        expect(status).toContain("5.3.0");
        expect(status).toMatch(/"reachable":\s*true/);
        expect(status).toMatch(/"agent_run":\s*false/);
        // The worker is named by nothing an agent could use to reach it: no address, no port.
        expect(status).not.toContain(worker.url);
        expect(status).not.toContain(new URL(worker.url).port);

        // By default the agent's render is a proposal: the worker hears nothing of it.
        await send(page, "cs-turn:frame render one frame");
        await seeText(chat, "called the tool (frame)");
        await waitIdle(page);
        expect(toolResult(agentRequests(llm, "frame"))).toMatch(
          /^proposed \S+: the call of cs_blender_render waits/,
        );
        const [proposal] = Object.values((await stateOf(page, project)).components.proj.proposals);
        expect(proposal).toMatchObject({ operation: "blender.render", status: "pending" });
        if (proposal === undefined) throw new Error("No proposal is listed.");
        expect(await renders(page, project)).toEqual([]);
        expect(worker.calls("POST", /\/jobs$/)).toEqual([]);

        // The user accepts: the answer comes at once, and the render goes on in the background.
        const decided = await postJson<{ proposal: { status: string }; record: WireRecord }>(
          page,
          "/api/cs/proposal/decide",
          { project: project.id, proposal: proposal.id, decision: "accept", surface: "view" },
        );
        expect(decided.status).toBe(200);
        expect(decided.body.record).toMatchObject({ operation: "blender.render", actor: "user" });
        await expect
          .poll(async () => (await renders(page, project)).map((record) => record.status), {
            timeout: TURN_TIMEOUT_MS,
          })
          .toEqual(["done"]);

        // One frame, one image waiting for review; the report says what was rendered.
        const [first] = await renders(page, project);
        if (first === undefined) throw new Error("The render is not in the state.");
        expect(first.outputs).toHaveLength(1);
        expect(first.report).toMatchObject({
          settings: { width: 128, height: 96, output: "png" },
          frames: { start: 1, end: 1 },
          blender: "5.3.0",
        });
        const library = (await stateOf(page, project)).components.asset.items;
        const [frame] = first.outputs;
        if (frame === undefined) throw new Error("The render has no output.");
        expect(library[frame]).toMatchObject({ origin: "output", review: "pending" });
        expect((await headOf(page, frame)).slice(1, 4)).toBe("PNG");
        // The worker got the agent's script after our header and the call's settings, and its
        // job was deleted once the output was here.
        expect(worker.calls("POST", /\/jobs$/)).toHaveLength(1);
        expect(asked).toHaveLength(1);
        expect(asked[0]).toMatchObject({
          settings: { width: 128, height: 96, output: "png", frameStart: 1, frameEnd: 1 },
          files: [],
        });
        const sent = asked[0]?.script ?? "";
        expect(sent).toContain("CS_FILES");
        expect(sent.endsWith(SCRIPT)).toBe(true);
        expect(worker.deleted).toEqual([first.report?.job]);
        expect(worker.jobs.size).toBe(0);

        // The user lets agents render in this project.
        const allowed = await postJson<WireRecord>(page, "/api/cs/operation", {
          project: project.id,
          operation: "blender.settings",
          params: { agent_run: true },
          surface: "view",
        });
        expect(allowed).toMatchObject({ status: 200, body: { status: "done", actor: "user" } });

        // Now the agent's render runs: no new proposal, and a video comes back. Odd sides of
        // a video are rounded down to even.
        await send(page, "cs-turn:animation render the animation");
        await seeText(chat, "called the tool (animation)");
        await waitIdle(page);
        const ran = toolResult(agentRequests(llm, "animation"));
        expect(ran).toMatch(/pending/);
        expect(ran).not.toMatch(/^proposed /);
        await expect
          .poll(async () => (await renders(page, project)).map((record) => record.status), {
            timeout: TURN_TIMEOUT_MS,
          })
          .toEqual(["done", "done"]);
        const second = (await renders(page, project)).find((record) => record.id !== first.id);
        expect(second).toMatchObject({
          actor: "agent",
          report: { settings: { width: 160, height: 90, output: "mp4" } },
        });
        expect(second?.outputs).toHaveLength(1);
        expect(
          Object.values((await stateOf(page, project)).components.proj.proposals),
        ).toHaveLength(1);
        expect(worker.jobs.size).toBe(0);
        expect(worker.deleted).toHaveLength(2);

        expect(llm.requests.map((request) => request.state)).not.toContain("failed");
        // The fake worker's "mp4" is not a video, so no thumbnail can be made of it: when the page
        // gets to draw the new asset before the test ends, its thumbnail request answers 404 and
        // the view falls back (ui-kit MediaThumb). That one note depends on timing; nothing else
        // may be there.
        expect(session.issues.filter((issue) => !issue.includes("(/api/cs/asset/thumb)"))).toEqual(
          [],
        );
      },
      { launch: { env: { CS_BLENDER_URL: worker.url } } },
    );
  } finally {
    await worker.close();
  }
});

interface LaunchedWorkerDsh {
  dsh: DshInstance;
  session: PageSession;
  page: Page;
}

interface HeldRender {
  project: ListedProject;
  record: string;
  job: string;
  checkpoint: string;
}

async function launchWithWorker(
  home: TestHome,
  workerUrl: string,
  again: boolean,
): Promise<LaunchedWorkerDsh> {
  const patch = patchFile(
    [{ id: "cs-blender", config: { baseURL: workerUrl, pollMs: 40 } }],
    "blender-timing.patch.yml",
  );
  const dsh = await launchDsh({ home, patches: [patch], env: { CS_BLENDER_URL: workerUrl } });
  try {
    const session = await openPage(dsh.url, { dismissFirstRun: !again });
    return { dsh, session, page: session.page };
  } catch (error) {
    await dsh.stop();
    throw error;
  }
}

async function shutDownWorkerDsh(launched: LaunchedWorkerDsh, issues = true): Promise<void> {
  try {
    if (issues) expect(launched.session.issues).toEqual([]);
  } finally {
    await launched.session.close();
    await launched.dsh.stop();
  }
}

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

async function startHeldRenderAndStop(
  home: TestHome,
  worker: FakeWorker,
  title: string,
): Promise<HeldRender> {
  const first = await launchWithWorker(home, worker.url, false);
  let held: HeldRender;
  try {
    const made = await postJson<ListedProject>(first.page, "/api/cs/projects", { title });
    expect(made.status).toBe(200);
    const projects = await first.page.evaluate<ListedProject[]>(
      `fetch("/api/cs/projects", { cache: "no-store" }).then((response) => response.json())`,
    );
    const project = projects.find((candidate) => candidate.id === made.body.id);
    if (project === undefined) throw new Error("The created project is not listed.");

    worker.mode = { kind: "hold-running" };
    const started = await postJson<WireRecord>(first.page, "/api/cs/operation", {
      project: project.id,
      operation: "blender.render",
      params: ONE_FRAME,
      inputs: [],
      surface: "view",
    });
    expect(started.status).toBe(200);
    const record = started.body.id;

    await expect
      .poll(async () => (await renders(first.page, project)).find((r) => r.id === record)?.status, {
        timeout: TURN_TIMEOUT_MS,
      })
      .toBe("running");
    await expect
      .poll(() => (worker.jobs.size === 1 ? worker.only().state : null), {
        timeout: TURN_TIMEOUT_MS,
      })
      .toBe("running");
    const job = worker.only().id;
    const checkpoint = join(project.path, ".comfy-studio", "checkpoints", `${record}.json`);
    await expect.poll(() => existsSync(checkpoint), { timeout: TURN_TIMEOUT_MS }).toBe(true);

    const raw = readFileSync(checkpoint, "utf8");
    expect(JSON.parse(raw)).toEqual({
      v: 1,
      job,
      started_at: expect.any(String),
    });
    const parsedUrl = new URL(worker.url);
    expect(raw).not.toContain(worker.url);
    expect(raw).not.toContain(parsedUrl.port);
    expect(raw).not.toContain("http");
    expect(raw).not.toContain("CS-SCRIPT-RAN");

    held = { project, record, job, checkpoint };
  } catch (error) {
    await shutDownWorkerDsh(first, false);
    throw error;
  }

  await shutDownWorkerDsh(first);
  expect(worker.calls("POST", /\/cancel$/)).toEqual([]);
  expect(worker.deleted).toEqual([]);
  expect(statusOnDisk(held.project.path, held.record)).toBe("running");
  return held;
}

test("a held Blender render goes on after a DSH restart and its output waits for review", async () => {
  const home = createTestHome();
  const worker = await FakeWorker.start();
  worker.makeOutputs = () => [{ name: "frame_0001.png", bytes: solidPng(128, 96, [40, 90, 200]) }];
  try {
    const held = await startHeldRenderAndStop(home, worker, "Blender Resumed");
    const readsBeforeRestart = worker.calls("GET", /^\/jobs\/[0-9a-f]{32}$/).length;

    const second = await launchWithWorker(home, worker.url, true);
    try {
      await expect
        .poll(() => worker.calls("GET", /^\/jobs\/[0-9a-f]{32}$/).length, {
          timeout: TURN_TIMEOUT_MS,
        })
        .toBeGreaterThan(readsBeforeRestart);
      worker.release();

      let ended: WireRecord | undefined;
      await expect
        .poll(
          async () => {
            ended = (await renders(second.page, held.project)).find((r) => r.id === held.record);
            return ended?.status;
          },
          { timeout: TURN_TIMEOUT_MS },
        )
        .toBe("done");
      expect(ended?.outputs).toHaveLength(1);
      expect(worker.calls("POST", /^\/jobs$/)).toHaveLength(1);
      const output = ended?.outputs[0];
      if (output === undefined) throw new Error("The resumed render has no output.");
      const library = (await stateOf(second.page, held.project)).components.asset.items;
      expect(library[output]).toMatchObject({ origin: "output", review: "pending" });
      expect(worker.deleted).toEqual([held.job]);
      expect(worker.jobs.size).toBe(0);
      expect(existsSync(held.checkpoint)).toBe(false);
      expect(statusOnDisk(held.project.path, held.record)).toBe("done");
    } finally {
      await shutDownWorkerDsh(second);
    }
  } finally {
    await worker.close();
    home.remove();
  }
}, 120_000);

test("a Blender render whose job the worker lost while DSH was down ends failed with worker_lost", async () => {
  const home = createTestHome();
  const worker = await FakeWorker.start();
  try {
    const held = await startHeldRenderAndStop(home, worker, "Blender Lost");
    worker.jobs.clear();

    const second = await launchWithWorker(home, worker.url, true);
    try {
      let ended: WireRecord | undefined;
      await expect
        .poll(
          async () => {
            ended = (await renders(second.page, held.project)).find((r) => r.id === held.record);
            return ended?.status;
          },
          { timeout: TURN_TIMEOUT_MS },
        )
        .toBe("failed");
      expect(ended?.error?.code).toBe("worker_lost");
      expect(ended?.outputs).toEqual([]);
      expect(worker.calls("POST", /^\/jobs$/)).toHaveLength(1);
      expect(worker.deleted).toEqual([]);
      expect(existsSync(held.checkpoint)).toBe(false);
    } finally {
      await shutDownWorkerDsh(second);
    }
  } finally {
    await worker.close();
    home.remove();
  }
}, 120_000);

test.skipIf(REAL_WORKER === "")(
  "a real render worker renders the agent's frame and animation into assets",
  async () => {
    await withChat(
      script,
      async ({ llm, session, page }) => {
        const project = await createProject(page);
        const chat = visibleChat(page);
        const allowed = await postJson<WireRecord>(page, "/api/cs/operation", {
          project: project.id,
          operation: "blender.settings",
          params: { agent_run: true },
          surface: "view",
        });
        expect(allowed.status).toBe(200);

        await send(page, "cs-turn:status is the render worker there?");
        await seeText(chat, "called the tool (status)");
        await waitIdle(page);
        expect(toolResult(agentRequests(llm, "status"))).toMatch(/"reachable":\s*true/);

        for (const turn of ["frame", "animation"]) {
          await send(page, `cs-turn:${turn} render it`);
          await seeText(chat, `called the tool (${turn})`);
          await waitIdle(page);
        }
        await expect
          .poll(async () => (await renders(page, project)).map((record) => record.status), {
            timeout: REAL_RENDER_TIMEOUT_MS,
            interval: 1000,
          })
          .toEqual(["done", "done"]);

        const [frame, animation] = await renders(page, project);
        if (frame === undefined || animation === undefined) throw new Error("No renders.");
        expect(frame.report).toMatchObject({
          settings: { width: 128, height: 96, output: "png" },
          frames: { start: 1, end: 1 },
        });
        expect(animation.report).toMatchObject({
          settings: { width: 160, height: 90, output: "mp4" },
          frames: { start: 1, end: 8 },
        });
        const [image] = frame.outputs;
        const [video] = animation.outputs;
        if (image === undefined || video === undefined) throw new Error("No outputs.");
        expect((await headOf(page, image)).slice(1, 4)).toBe("PNG");
        expect((await headOf(page, video)).slice(4, 8)).toBe("ftyp");
        const library = (await stateOf(page, project)).components.asset.items;
        expect(library[image]).toMatchObject({ origin: "output", review: "pending" });
        expect(library[video]).toMatchObject({ origin: "output", review: "pending" });

        expect(session.issues).toEqual([]);
      },
      { launch: { env: { CS_BLENDER_URL: REAL_WORKER } } },
    );
  },
  REAL_RENDER_TIMEOUT_MS + 120_000,
);
