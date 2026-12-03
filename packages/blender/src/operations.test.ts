/**
 * The Blender operations on the real project layer over the fake worker: the operation table, an agent's render as a
 * proposal and under the project setting, a user's render to its end with its assets and report, a failed render, the
 * refusals that write no record and call the worker zero times, a stop, the status read, and the summaries.
 */
import { OperationFailure } from "@cs/project";
import type { OperationResult, ProjectRecord } from "@cs/project/types";
import { agentOrigin, defined, standIn, tempRoot, userOrigin } from "@cs/project/testing/support";
import { describe, expect, it, vi } from "vitest";
import { checkpointValue } from "./checkpoint.ts";
import { CANNOT_RESUME_RENDER, RENDER_DESCRIPTION } from "./operations.ts";
import { RENDER_FAILURES, STOPPED_MESSAGE } from "./render.ts";
import { mount, type Mounted, type RenderOptions } from "./testing/mount.ts";
import { addressTexts, startFake } from "./testing/support.ts";
import {
  BLENDER_LIMITS,
  BLENDER_OPERATIONS,
  type RenderReport,
  type StatusReport,
} from "./types.ts";

const SCRIPT = "import bpy\nbpy.ops.mesh.primitive_cube_add()\n";

/** Mount over a new fake. */
async function setup(options: Parameters<typeof mount>[1] = {}) {
  const fake = await startFake();
  return await mount(fake, options);
}

/** The report of a record. */
function reportOf(f: Mounted, id: string): RenderReport {
  const record = defined(
    f.state().components.proj.records.find((candidate) => candidate.id === id),
  );
  return standIn<RenderReport>(defined(record.report, "the report"));
}

describe("the operation table", () => {
  it("declares the flags, the agent call, the inputs and the descriptions", async () => {
    const f = await setup();

    const render = f.spec(BLENDER_OPERATIONS.render);
    expect(render).toMatchObject({
      component: "blender",
      resource: "none",
      background: true,
      resumable: true,
      deterministic: false,
      omitParamsFromResult: true,
    });
    expect(render.inputs["blend"]?.many).toBeUndefined();
    expect(render.inputs["files"]).toMatchObject({ many: true });
    expect(render.outputs).toEqual([{ role: "output", type: "any" }]);
    const agent = render.agent;
    if (typeof agent !== "function") throw new Error("blender.render needs an agent function");
    expect(agent(f.state())).toBe("propose");
    await f.call(BLENDER_OPERATIONS.settings, { agent_run: true });
    expect(agent(f.state())).toBe("run");

    expect(f.spec(BLENDER_OPERATIONS.settings)).toMatchObject({
      agent: "none",
      outsideHistory: true,
    });
    expect(f.spec(BLENDER_OPERATIONS.status)).toMatchObject({ readOnly: true, resource: "none" });
    // Only the render makes results, for the call guards of the drama team.
    expect(f.spec(BLENDER_OPERATIONS.render).pipelineStage).toBe("production");
    expect(f.spec(BLENDER_OPERATIONS.settings).pipelineStage).toBeUndefined();
    for (const name of Object.values(BLENDER_OPERATIONS)) expect(f.spec(name).label).toBeDefined();
    for (const text of [
      "cs_proj_wait",
      "cs_media_view",
      "CS_INPUTS[0]",
      "CS_FILES",
      "CS_NAMES",
      "png",
    ]) {
      expect(RENDER_DESCRIPTION).toContain(text);
    }
    expect(RENDER_DESCRIPTION).toContain(String(BLENDER_LIMITS.longSide));
  });
});

describe("an agent's render", () => {
  it("is a proposal by default that runs as the user's call once accepted", async () => {
    const f = await setup();
    const params = { script: SCRIPT, frame_start: 1, frame_end: 1 };

    await expect(f.run(params, { agent: true })).rejects.toMatchObject({
      code: "agent_not_allowed",
    });
    const proposal = await f.csProject.propose({
      ...f.request(params, { agent: true }),
      ...agentOrigin(),
    });
    expect(f.fake.requests).toEqual([]);

    const outcome = await f.csProject.decideProposal(
      f.project,
      proposal.id,
      "accept",
      userOrigin(),
    );
    const written = defined(outcome.result?.record);
    expect(written).toMatchObject({ status: "pending", actor: "user" });
    await f.csProject.wait(f.project, [written.id]);
    expect(f.csProject.getRecord(f.project, written.id).status).toBe("done");
    expect(f.fake.deleted).toHaveLength(1);
  });

  it("runs at once after the user turned agent_run on, and the setting survives undo", async () => {
    const f = await setup();
    await f.call(BLENDER_OPERATIONS.settings, { agent_run: true });

    const queued = defined((await f.run({ script: SCRIPT }, { agent: true })).record);
    expect(queued).toMatchObject({ actor: "agent", status: "pending" });
    await f.csProject.wait(f.project, [queued.id]);
    expect(f.csProject.getRecord(f.project, queued.id).status).toBe("done");

    await f.csProject.undo(f.project);
    expect(f.state().components.blender?.settings.agent_run).toBe(true);
  });

  it("cannot change the setting", async () => {
    const f = await setup();

    await expect(
      f.call(BLENDER_OPERATIONS.settings, { agent_run: true }, true),
    ).rejects.toMatchObject({
      code: "agent_not_allowed",
    });
    await expect(f.call(BLENDER_OPERATIONS.settings, { agent_run: "yes" })).rejects.toMatchObject({
      code: "invalid_params",
    });
    expect(f.state().components.blender?.settings.agent_run).toBe(false);
  });
});

describe("a user's render", () => {
  it("ends done with a video asset made by the record and a report", async () => {
    const f = await setup();
    const blend = f.upload("Shot.BLEND", "blend bytes");
    const robot = f.upload('robot "v2".glb', "glb bytes", "model/gltf-binary");
    const texture = f.upload("tex.png", "png bytes", "image/png");

    const record = await f.runToEnd(
      { script: SCRIPT, frame_start: 1, frame_end: 24, width: 641, height: 361, fps: 12 },
      {
        blend: [{ asset: blend }],
        files: [{ asset: robot }, { asset: texture }, { asset: robot }],
      },
    );

    expect(record.status).toBe("done");
    expect(record.outputs).toHaveLength(1);
    const output = defined(record.outputs[0]);
    expect(f.state().components.proj.created_by[output]).toBe(record.id);
    const report = reportOf(f, record.id);
    expect(report.job).toMatch(/^[0-9a-f]{32}$/);
    expect(f.assets.get(output)).toMatchObject({
      mime: "video/mp4",
      name: `render-${report.job.slice(0, 8)}.mp4`,
      width: 640,
      height: 360,
      duration_sec: 2,
    });
    expect(report).toEqual({
      job: report.job,
      settings: {
        frame_start: 1,
        frame_end: 24,
        fps: 12,
        width: 640,
        height: 360,
        samples: 32,
        output: "mp4",
        engine: null,
        device: null,
      },
      frames: { start: 1, end: 24 },
      seconds: 1.5,
      blender: "5.3.0",
    });
    // What the worker received: the scene, each file once, the header before the script.
    expect(f.fake.calls("PUT").map((entry) => entry.path.split("/").at(-1))).toEqual([
      "scene.blend",
      "file-1.glb",
      "file-2.png",
    ]);
    expect(f.fake.deleted).toEqual([report.job]);
    const created = f.fake.calls("POST", /^\/jobs$/);
    expect(created).toHaveLength(1);
    expect(f.counting.live()).toBe(0);
  });

  it("makes one image asset per frame for png", async () => {
    const f = await setup();

    const record = await f.runToEnd({
      script: SCRIPT,
      frame_start: 7,
      frame_end: 9,
      output: "png",
    });

    expect(record.status).toBe("done");
    const short = reportOf(f, record.id).job.slice(0, 8);
    expect(record.outputs.map((asset) => f.assets.get(asset).name)).toEqual([
      `render-${short}-0007.png`,
      `render-${short}-0008.png`,
      `render-${short}-0009.png`,
    ]);
    expect(record.outputs.map((asset) => f.assets.get(asset).mime)).toEqual([
      "image/png",
      "image/png",
      "image/png",
    ]);
    expect(f.spec(BLENDER_OPERATIONS.render).summarize(record)).toBe(
      "rendered 3 frames 1280x720 as png",
    );
  });

  it("lists identical frames once, in frame order", async () => {
    const f = await setup();
    // A static shot: frames 1 and 3 are the same image.
    f.fake.makeOutputs = () => [
      { name: "frame_0001.png", bytes: Buffer.from("same") },
      { name: "frame_0002.png", bytes: Buffer.from("other") },
      { name: "frame_0003.png", bytes: Buffer.from("same") },
    ];

    const record = await f.runToEnd({
      script: SCRIPT,
      frame_start: 1,
      frame_end: 3,
      output: "png",
    });

    expect(record.status).toBe("done");
    expect(record.outputs).toHaveLength(2);
    expect(record.outputs.map((asset) => f.assets.get(asset).name)).toEqual([
      `render-${reportOf(f, record.id).job.slice(0, 8)}-0001.png`,
      `render-${reportOf(f, record.id).job.slice(0, 8)}-0002.png`,
    ]);
  });

  it("fails with a fixed sentence when an output cannot be imported, and logs the original", async () => {
    const f = await setup();
    f.assets.failImport = Object.assign(
      new Error("ENOSPC: no space left on device, write '/srv/projects/p/objects/abc'"),
      { code: "ENOSPC" },
    );

    const record = await f.runToEnd({ script: SCRIPT });

    expect(record.status).toBe("failed");
    expect(record.error).toMatchObject({
      code: "local_file",
      message: "The render's outputs could not be imported into the project (ENOSPC).",
    });
    expect(f.warnings.some((warning) => warning.includes("/srv/projects/p/objects/abc"))).toBe(
      true,
    );
    expect(f.fake.deleted).toHaveLength(1);
  });

  it("copies an input the store keeps no file of into the scratch directory", async () => {
    const f = await setup();
    const robot = f.upload("robot.glb", "glb bytes");
    f.assets.local = false;
    // Without a local file the project's ownership comes from the record that made it; this asset has none.
    await expect(f.run({ script: SCRIPT }, { files: [{ asset: robot }] })).rejects.toMatchObject({
      code: "invalid_inputs",
    });
    f.assets.local = true;
    const made = await f.runToEnd({ script: SCRIPT, frame_start: 1, frame_end: 1 });
    f.assets.local = false;

    const record = await f.runToEnd(
      { script: SCRIPT },
      { files: [{ record: made.id, output: 0 }] },
    );

    expect(record.status).toBe("done");
    expect(f.fake.calls("PUT")).toHaveLength(1);
  });

  it("ends failed with the worker's message", async () => {
    const f = await setup();
    f.fake.mode = {
      kind: "fail",
      error: "the scene has no active camera",
      log: "Traceback...\nError",
    };

    const record = await f.runToEnd({ script: SCRIPT });

    expect(record.status).toBe("failed");
    expect(record.error?.code).toBe("render_failed");
    expect(record.error?.message).toContain("the scene has no active camera");
    expect(record.error?.message).toContain("Traceback...");
    expect(record.outputs).toEqual([]);
    expect(f.spec(BLENDER_OPERATIONS.render).summarize(record)).toBe(
      "Blender render failed: The render failed on the worker: the scene has no active camera",
    );
    expect(f.fake.deleted).toHaveLength(1);
  });

  it("ends cancelled when the user stops it, and the job is cancelled and deleted", async () => {
    const f = await setup();
    f.fake.mode = { kind: "hold-running" };
    const queued = defined((await f.run({ script: SCRIPT })).record);
    await vi.waitFor(() => {
      expect(f.fake.jobs.size).toBe(1);
      expect(f.fake.only().state).toBe("running");
    });

    const stopped = await f.csProject.cancel(f.project, queued.id, userOrigin());

    expect(stopped.status).toBe("cancelled");
    expect(stopped.error?.code).toBe("stopped");
    expect(f.fake.calls("POST", /\/cancel$/)).toHaveLength(1);
    expect(f.fake.deleted).toHaveLength(1);
    expect(f.registry.size).toBe(0);
    expect(f.spec(BLENDER_OPERATIONS.render).summarize(stopped)).toBe(
      "stopped a Blender render before it finished",
    );
  });
});

/** Expect a call to be refused with `code` and `text`, writing no record and calling the worker zero times. */
async function refuses(
  f: Mounted,
  params: Record<string, unknown>,
  code: string,
  text: string,
  options: RenderOptions = {},
): Promise<void> {
  const before = f.csProject.listRecords(f.project).length;
  await expect(f.run(params, options)).rejects.toMatchObject({ code });
  await expect(f.run(params, options)).rejects.toThrow(text);
  expect(f.csProject.listRecords(f.project)).toHaveLength(before);
  expect(f.fake.requests).toEqual([]);
}

describe("refusals that write no record", () => {
  it("refuses inputs that are not this project's, not a .blend, too many or too large", async () => {
    const f = await setup();
    const stranger = f.assets.put("other.glb", "someone else's", { where: "other" });
    const notBlend = f.upload("scene.blend.zip", "zip");
    const huge = f.assets.put("huge.glb", "small really", {
      claimedSize: BLENDER_LIMITS.fileBytes + 1,
    });
    const files = Array.from({ length: BLENDER_LIMITS.files + 1 }, (_, index) => ({
      asset: f.upload(`f${String(index)}.png`, `png ${String(index)}`),
    }));
    const fits = Array.from({ length: BLENDER_LIMITS.files }, (_, index) => ({
      asset: f.upload(`ok${String(index)}.png`, `ok ${String(index)}`),
    }));

    await refuses(f, { script: SCRIPT }, "invalid_inputs", "not an asset of this project", {
      files: [{ asset: stranger }],
    });
    await refuses(f, {}, "invalid_inputs", "not a .blend file", { blend: [{ asset: notBlend }] });
    await refuses(f, { script: SCRIPT }, "invalid_inputs", "at most 16 files", { files });
    await refuses(f, { script: SCRIPT }, "invalid_inputs", "at most 200 MiB", {
      files: [{ asset: huge }],
    });
    await refuses(f, { script: SCRIPT }, "invalid_inputs", "at most one blend input", {
      blend: [{ asset: notBlend }, { asset: notBlend }],
    });
    // Sixteen files are fine.
    expect(
      (await f.csProject.check(f.request({ script: SCRIPT }, { files: fits }))).problems,
    ).toEqual([]);
  });

  it("refuses settings that do not fit and a call with neither script nor blend", async () => {
    const f = await setup();

    await refuses(f, {}, "invalid_params", "`script` or a `blend`");
    await refuses(f, { script: SCRIPT, width: 4000 }, "invalid_params", "longer side");
    await refuses(f, { script: SCRIPT, frame_start: 1 }, "invalid_params", "together");
    await refuses(
      f,
      { script: SCRIPT, frame_start: 1, frame_end: 30, output: "png" },
      "invalid_params",
      "png",
    );
    await refuses(f, { script: SCRIPT, samples: 1000 }, "invalid_params", "'samples'");
    await refuses(
      f,
      { script: "#".repeat(BLENDER_LIMITS.scriptBytes) },
      "invalid_params",
      "generated header",
    );
    await refuses(f, { script: SCRIPT, quality: "high" }, "invalid_params", "");
  });
});

describe("blender.status", () => {
  it("reads the worker, the limits and the setting", async () => {
    const f = await setup();

    const report = standIn<StatusReport>((await f.call(BLENDER_OPERATIONS.status)).report);

    expect(report).toEqual({
      worker: {
        reachable: true,
        message: null,
        blender: "5.3.0",
        busy: false,
        queued: 0,
        backends: ["cycles/cpu", "cycles/gpu", "eevee/cpu", "eevee/gpu"],
      },
      limits: {
        long_side: 1920,
        short_side: 1080,
        frames: 480,
        png_frames: 24,
        samples: 256,
        files: 16,
        file_bytes: BLENDER_LIMITS.fileBytes,
        job_seconds: 3600,
      },
      agent_run: false,
    });
    // An agent may read it.
    await expect(f.call(BLENDER_OPERATIONS.status, {}, true)).resolves.toBeDefined();
  });

  it("answers reachable false with a sentence for a worker that is down or slow", async () => {
    const f = await setup({ statusMs: 100 });
    f.fake.faults = [{ path: /^\/health$/, action: "hang" }];

    const slow = standIn<StatusReport>((await f.call(BLENDER_OPERATIONS.status)).report);
    expect(slow.worker).toMatchObject({ reachable: false, busy: null, queued: null, backends: [] });
    expect(slow.worker.message).toContain("did not answer");

    const address = addressTexts(f.fake);
    await f.fake.close();
    const down = standIn<StatusReport>((await f.call(BLENDER_OPERATIONS.status)).report);
    expect(down.worker.reachable).toBe(false);
    expect(down.worker.message).toContain("could not be reached");
    for (const report of [slow, down]) {
      for (const text of [...address, "http"]) expect(report.worker.message).not.toContain(text);
    }
  });

  it("says so when the worker answers but is not ready", async () => {
    const f = await setup();
    f.fake.unhealthy = true;

    const unready = standIn<StatusReport>((await f.call(BLENDER_OPERATIONS.status)).report);

    expect(unready.worker).toMatchObject({
      reachable: true,
      message: "The render worker answers but says it is not ready.",
    });
  });

  it("reports a running render's progress from the registry, and refuses an unknown record", async () => {
    const f = await setup();
    f.fake.mode = { kind: "hold-running" };
    const queued = defined((await f.run({ script: SCRIPT, frame_start: 1, frame_end: 10 })).record);
    await vi.waitFor(() => {
      expect(f.fake.jobs.size).toBe(1);
      expect(f.fake.only().state).toBe("running");
    });
    f.fake.advance(f.fake.only().id, 5);

    await vi.waitFor(async () => {
      const report = standIn<StatusReport>(
        (await f.call(BLENDER_OPERATIONS.status, { record: queued.id })).report,
      );
      expect(report.render).toEqual({
        record: queued.id,
        status: "running",
        job: { state: "running", frame: 5, frame_start: 1, frame_end: 10 },
        outputs: [],
      });
    });

    f.fake.release();
    await f.csProject.wait(f.project, [queued.id]);
    const done = standIn<StatusReport>(
      (await f.call(BLENDER_OPERATIONS.status, { record: queued.id })).report,
    );
    expect(done.render).toMatchObject({ status: "done", job: null });
    expect(done.render?.outputs).toHaveLength(1);

    const settings = defined(f.state().components.proj.records.at(0)).id;
    await expect(f.call(BLENDER_OPERATIONS.status, { record: "nope" })).rejects.toThrow(
      "Unknown Blender render",
    );
    await expect(f.call(BLENDER_OPERATIONS.status, { record: settings })).rejects.toThrow(
      "Unknown Blender render",
    );
  });
});

describe("summaries", () => {
  it("summarizes a queued and a done render", async () => {
    const f = await setup();
    const spec = f.spec(BLENDER_OPERATIONS.render);
    f.fake.mode = { kind: "hold-queued" };
    const queued = defined((await f.run({ script: SCRIPT })).record);
    expect(spec.summarize(queued)).toBe("queued a Blender render");
    await vi.waitFor(() => {
      expect(f.fake.jobs.size).toBe(1);
      expect(f.fake.only().state).toBe("queued");
    });
    f.fake.release();
    await f.csProject.wait(f.project, [queued.id]);

    expect(spec.summarize(f.csProject.getRecord(f.project, queued.id))).toBe(
      "rendered 48 frames 1280x720 as mp4",
    );
    f.fake.mode = { kind: "finish" };
    const one = await f.runToEnd({ script: SCRIPT, frame_start: 3, frame_end: 3 });
    expect(spec.summarize(one)).toBe("rendered 1 frame 1280x720 as png");
  });
});

/**
 * Call `blender.render`'s `execute` directly the way the runner does, with stand-ins for `checkpoint`,
 * `saveCheckpoint`, and `importAsset`.
 */
function executeRender(
  f: Mounted,
  params: Record<string, unknown>,
  checkpoint: unknown,
  options: { signal?: AbortSignal; record?: ProjectRecord | null } = {},
) {
  const spec = f.spec(BLENDER_OPERATIONS.render);
  const saves: unknown[] = [];
  const promise: Promise<OperationResult> = spec.execute({
    project: f.project,
    record: options.record ?? null,
    params,
    inputs: [],
    state: f.state(),
    scratchDir: tempRoot(),
    signal: options.signal ?? new AbortController().signal,
    importAsset: (source, meta) => f.assets.importAsset(f.project, source, meta, null),
    progress: () => undefined,
    checkpoint: standIn(checkpoint),
    saveCheckpoint: (value) => {
      saves.push(structuredClone(value));
    },
  });
  return { promise, saves };
}

describe("a resumed render", () => {
  it("saves a minimal v1 checkpoint once the worker starts the job", async () => {
    const f = await setup();
    f.fake.mode = { kind: "hold-running" };
    const controller = new AbortController();

    const exec = executeRender(f, { script: SCRIPT, frame_start: 1, frame_end: 4 }, null, {
      signal: controller.signal,
    });
    await vi.waitFor(() => {
      expect(exec.saves).toHaveLength(1);
    });

    const job = f.fake.only().id;
    const saved = exec.saves[0];
    expect(saved).toEqual({
      v: 1,
      job,
      started_at: expect.any(String),
    });
    const text = JSON.stringify(saved);
    for (const forbidden of [...addressTexts(f.fake), "http", "bpy", "primitive_cube_add", "/"]) {
      expect(text).not.toContain(forbidden);
    }

    controller.abort();
    await expect(exec.promise).rejects.toThrow(STOPPED_MESSAGE);
  });

  it("resumes a running worker job from checkpoint, updates registry, and imports outputs", async () => {
    const f = await setup();
    f.fake.mode = { kind: "hold-running" };
    const request = {
      script: SCRIPT,
      settings: {
        fps: 24,
        width: 1280,
        height: 720,
        samples: 32,
        output: "mp4" as const,
        timeoutSeconds: 3600,
        frameStart: 1,
        frameEnd: 10,
      },
      files: [],
    };
    const job = await f.worker.createJob(request);
    await f.worker.start(job);
    f.fake.requests.length = 0;

    const record = standIn<ProjectRecord>({ id: "rec-resumed" });
    const exec = executeRender(
      f,
      { script: SCRIPT, frame_start: 1, frame_end: 10 },
      checkpointValue(job, new Date().toISOString()),
      { record },
    );

    f.fake.advance(job, 5);
    await vi.waitFor(() => {
      expect(f.registry.get("rec-resumed")).toEqual({
        job,
        last: expect.objectContaining({
          state: "running",
          frame: 5,
          frameStart: 1,
          frameEnd: 10,
        }),
      });
    });

    f.fake.release();
    const result = await exec.promise;

    expect(result.outputs).toHaveLength(1);
    expect(exec.saves).toEqual([]);
    expect(f.fake.calls("POST", /^\/jobs$/)).toEqual([]);
    expect(f.fake.calls("PUT")).toEqual([]);
    expect(f.fake.calls("POST", /\/start$/)).toEqual([]);
    expect(f.fake.deleted).toEqual([job]);
    expect(f.registry.get("rec-resumed")).toBeUndefined();
    expect(f.counting.live()).toBe(0);
  });

  it("refuses corrupt checkpoints with cannot_resume and zero worker calls", async () => {
    const f = await setup();
    const corrupt = [
      "not-an-object",
      { v: 2, job: "a".repeat(32), started_at: new Date().toISOString() },
      { v: 1, job: "not-hex", started_at: new Date().toISOString() },
      { v: 1, job: "a".repeat(32), started_at: "not-a-date" },
      { v: 1, job: "a".repeat(32), started_at: new Date().toISOString(), url: "http://secret" },
    ];

    for (const bad of corrupt) {
      const caught = await executeRender(f, { script: SCRIPT }, bad).promise.then(
        () => null,
        (error: unknown) => error,
      );
      expect(caught).toBeInstanceOf(OperationFailure);
      expect(caught).toMatchObject({
        code: RENDER_FAILURES.cannotResume,
        message: CANNOT_RESUME_RENDER,
      });
    }
    expect(f.fake.requests).toEqual([]);
  });

  it("cancels and deletes the worker job when aborted while resumed", async () => {
    const f = await setup();
    f.fake.mode = { kind: "hold-running" };
    const job = await f.worker.createJob({
      script: SCRIPT,
      settings: {
        fps: 24,
        width: 1280,
        height: 720,
        samples: 32,
        output: "mp4",
        timeoutSeconds: 3600,
      },
      files: [],
    });
    await f.worker.start(job);
    f.fake.requests.length = 0;

    const controller = new AbortController();
    const record = standIn<ProjectRecord>({ id: "rec-abort" });
    const exec = executeRender(
      f,
      { script: SCRIPT },
      checkpointValue(job, new Date().toISOString()),
      { signal: controller.signal, record },
    );

    await vi.waitFor(() => {
      expect(f.registry.get("rec-abort")?.last?.state).toBe("running");
    });
    controller.abort();

    await expect(exec.promise).rejects.toThrow(STOPPED_MESSAGE);
    expect(f.fake.calls("POST", /\/cancel$/)).toHaveLength(1);
    expect(f.fake.deleted).toEqual([job]);
    expect(f.registry.get("rec-abort")).toBeUndefined();
    expect(f.counting.live()).toBe(0);
  });
});
