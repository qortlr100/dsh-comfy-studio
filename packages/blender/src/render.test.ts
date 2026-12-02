/**
 * One render against the fake worker: the whole flow for mp4 and for png, the ways a render fails (the worker's error
 * with its log, a restart of the worker, a cancel on the worker, a worker that cannot be reached for a while or for too
 * long, a job the worker lost, outputs that are hostile or too large), a stop at every stage, and that the job is
 * deleted on the worker and nothing is left behind (timers, connections, files) after each of them.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OperationFailure } from "@cs/project";
import { asError } from "@cs/project/testing/support";
import { describe, expect, it, vi } from "vitest";
import {
  RENDER_FAILURES,
  render,
  resumeRender,
  STOPPED_MESSAGE,
  type RenderInput,
} from "./render.ts";
import type { FakeWorker } from "./testing/fake-worker.ts";
import {
  addressTexts,
  clientOf,
  countingTimers,
  manualClock,
  startFake,
  tempDir,
} from "./testing/support.ts";
import { BLENDER_LIMITS, type RenderOutput, type WorkerJobRequest } from "./types.ts";

/** A job path of the fake. */
const JOB = /^\/jobs\/[0-9a-f]{32}$/;

/**
 * A render's world: the fake, a client, input files and a scratch directory. The client's limits are longer than a
 * test may take, so that a render that waited for one of them fails its test instead of passing late.
 */
async function setup() {
  const fake = await startFake();
  const counting = countingTimers();
  const worker = clientOf(fake, { controlMs: 10_000, stallMs: 10_000 }, counting.timers);
  const dir = tempDir();
  const scratch = join(dir, "scratch");
  mkdirSync(scratch);
  writeFileSync(join(dir, "scene.blend"), "blend bytes");
  writeFileSync(join(dir, "robot.glb"), "glb bytes!");
  const files = [
    { upload: "scene.blend", path: join(dir, "scene.blend"), size: 11 },
    { upload: "file-1.glb", path: join(dir, "robot.glb"), size: 10 },
  ];
  const warnings: string[] = [];
  const job = (
    output: RenderOutput,
    range: { frameStart: number; frameEnd: number } | null = null,
  ): WorkerJobRequest => ({
    script: "import bpy\n",
    settings: {
      fps: 24,
      width: 64,
      height: 64,
      samples: 1,
      output,
      timeoutSeconds: 3600,
      ...range,
    },
    files: files.map((file) => file.upload),
  });
  const input = (overrides: Partial<RenderInput> = {}): RenderInput => ({
    worker,
    request: job("mp4"),
    files,
    signal: new AbortController().signal,
    scratchDir: scratch,
    timing: { pollMs: 10, unreachableMs: 300, retryMs: 10 },
    timers: counting.timers,
    onWarning: (message) => {
      warnings.push(message);
    },
    ...overrides,
  });
  /** No timer armed, no connection open, and the job deleted on the worker. */
  const leftNothing = async (): Promise<void> => {
    expect(counting.live()).toBe(0);
    fake.resumeHeld();
    await vi.waitFor(() => {
      expect(fake.openConnections()).toBe(0);
    });
    expect(fake.jobs.size).toBe(0);
    expect(fake.calls("DELETE", JOB)).toHaveLength(fake.deleted.length);
  };
  return { fake, worker, counting, dir, scratch, files, job, input, leftNothing, warnings };
}

/** Run a render that must fail; returns its failure. */
async function failure(promise: Promise<unknown>): Promise<OperationFailure> {
  const caught = await promise.then(
    () => {
      throw new Error("the render succeeded");
    },
    (error: unknown) => error,
  );
  return asError(caught, OperationFailure);
}

/** @returns a clock that is 100 ms later at each look, so that a tolerance runs out after a few tries. */
function ticking(): () => number {
  const clock = manualClock();
  return () => {
    clock.advance(100);
    return clock.now();
  };
}

/** Wait until the fake's only job is in `state`. */
async function jobIn(fake: FakeWorker, state: string): Promise<void> {
  await vi.waitFor(() => {
    expect(fake.jobs.size).toBe(1);
    expect(fake.only().state).toBe(state);
  });
}

describe("a render that finishes", () => {
  it("makes, uploads, starts, polls, downloads the video and deletes the job", async () => {
    const world = await setup();
    const jobs: string[] = [];
    const started: string[] = [];
    let requestsAtStart: string[] = [];
    let reads = 0;

    const outcome = await render(
      world.input({
        onJob: (id) => {
          jobs.push(id);
        },
        onStarted: (id) => {
          started.push(id);
          requestsAtStart = world.fake.requests.map(
            (entry) => `${entry.method} ${entry.path.replace(id, "ID")}`,
          );
        },
        onStatus: () => {
          reads += 1;
        },
      }),
    );

    expect(jobs).toEqual([outcome.job]);
    expect(started).toEqual([outcome.job]);
    expect(requestsAtStart).toEqual([
      "POST /jobs",
      "PUT /jobs/ID/files/scene.blend",
      "PUT /jobs/ID/files/file-1.glb",
      "POST /jobs/ID/start",
    ]);
    expect(reads).toBeGreaterThan(0);
    expect(outcome.frames).toEqual({ start: 1, end: 48 });
    expect(outcome.seconds).toBe(1.5);
    expect(outcome.files).toHaveLength(1);
    const [file] = outcome.files;
    expect(file?.frame).toBeNull();
    expect(readFileSync(file?.path ?? "", "utf8")).toBe(`fake mp4 of job ${outcome.job}`);
    expect(file?.path.startsWith(world.scratch)).toBe(true);
    // The uploads and the order of the calls.
    expect(world.fake.calls("PUT").map((entry) => entry.path)).toEqual([
      `/jobs/${outcome.job}/files/scene.blend`,
      `/jobs/${outcome.job}/files/file-1.glb`,
    ]);
    expect(
      world.fake.requests.map(
        (entry) => `${entry.method} ${entry.path.replace(outcome.job, "ID")}`,
      ),
    ).toEqual(
      expect.arrayContaining([
        "POST /jobs",
        "POST /jobs/ID/start",
        "GET /jobs/ID/outputs/output.mp4",
        "DELETE /jobs/ID",
      ]),
    );
    // A job that ended is not cancelled, only deleted.
    expect(world.fake.calls("POST", /\/cancel$/)).toEqual([]);
    expect(world.fake.deleted).toEqual([outcome.job]);
    await world.leftNothing();
  });

  it("downloads png frames in frame order and fetches nothing else", async () => {
    const world = await setup();
    world.fake.makeOutputs = () => [
      { name: "frame_0003.png", bytes: Buffer.from("three") },
      { name: "frame_0001.png", bytes: Buffer.from("one") },
      { name: "frame_0002.png", bytes: Buffer.from("two") },
      { name: "../frame_0004.png", bytes: Buffer.from("escape") },
      { name: "output.mp4", bytes: Buffer.from("not asked for") },
    ];
    world.fake.extraOutputs = [
      { name: "/etc/frame_0005.png", size: 4 },
      { name: "sub/frame_0006.png", size: 4 },
    ];

    const outcome = await render(
      world.input({ request: world.job("png", { frameStart: 1, frameEnd: 3 }) }),
    );

    expect(outcome.files.map((file) => file.frame)).toEqual([1, 2, 3]);
    expect(outcome.files.map((file) => readFileSync(file.path, "utf8"))).toEqual([
      "one",
      "two",
      "three",
    ]);
    expect(
      world.fake.calls("GET", /\/outputs\//).map((entry) => entry.path.split("/").at(-1)),
    ).toEqual(["frame_0001.png", "frame_0002.png", "frame_0003.png"]);
    await world.leftNothing();
  });
});

describe("a render that fails", () => {
  it("reports the worker's error and the end of its log", async () => {
    const world = await setup();
    const log = `${"noise ".repeat(1000)}Traceback: NameError: name 'cam' is not defined`;
    world.fake.mode = { kind: "fail", error: "the scene has no active camera", log };

    const error = await failure(render(world.input()));

    expect(error.code).toBe("render_failed");
    expect(error.message).toContain(
      "The render failed on the worker: the scene has no active camera",
    );
    expect(error.message).toContain("NameError: name 'cam' is not defined");
    expect(error.message.length).toBeLessThan(
      BLENDER_LIMITS.logChars + BLENDER_LIMITS.errorChars + 200,
    );
    expect(readdirSync(world.scratch)).toEqual([]);
    await world.leftNothing();
  });

  it("says to start again when the worker restarted", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    const running = render(world.input());
    await jobIn(world.fake, "running");

    world.fake.restart();
    const error = await failure(running);

    expect(error.code).toBe("render_interrupted");
    expect(error.message).toContain("restarted");
    expect(error.message).toContain("Start the render again");
    await world.leftNothing();
  });

  it("fails when the job is cancelled on the worker", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    const running = render(world.input());
    await jobIn(world.fake, "running");

    world.fake.cancelOnWorker(world.fake.only().id);

    expect((await failure(running)).code).toBe("render_cancelled");
    await world.leftNothing();
  });

  it("waits out a worker that is unreachable for less than the tolerance", async () => {
    const world = await setup();
    world.fake.faults = [{ method: "GET", path: JOB, action: { status: 503 }, times: 3 }];
    // A clock that does not move: the tolerance cannot run out, however slow the machine.
    const clock = manualClock();

    const outcome = await render(world.input({ now: clock.now }));

    expect(outcome.files).toHaveLength(1);
    expect(world.fake.calls("GET", JOB).length).toBeGreaterThanOrEqual(4);
    await world.leftNothing();
  });

  it("gives up a worker that stays unreachable, and still deletes the job", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    world.fake.faults = [{ method: "GET", path: JOB, action: "drop" }];
    // The tolerance of 300 ms runs out after a few failed reads, however fast or slow the machine.
    const error = await failure(render(world.input({ now: ticking() })));

    expect(error.code).toBe("worker_unreachable");
    expect(error.message).toContain("could not be reached for 300 ms");
    // A job that may still run is cancelled before it is deleted.
    expect(world.fake.calls("POST", /\/cancel$/)).toHaveLength(1);
    await world.leftNothing();
  });

  it("fails at once when the worker lost the job", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    const running = render(world.input());
    await jobIn(world.fake, "running");

    const id = world.fake.only().id;
    world.fake.jobs.delete(id);
    const error = await failure(running);

    expect(error.code).toBe("worker_lost");
    expect(world.fake.calls("DELETE", JOB)).toHaveLength(1);
    expect(world.warnings).toEqual([]);
  });

  it("refuses hostile, missing, oversized and too many outputs without fetching them", async () => {
    const world = await setup();
    world.fake.makeOutputs = () => [
      { name: "../frame_0001.png", bytes: Buffer.from("x") },
      { name: "/abs/frame_0001.png", bytes: Buffer.from("x") },
      { name: "a/frame_0001.png", bytes: Buffer.from("x") },
    ];
    const png = world.job("png", { frameStart: 1, frameEnd: 1 });
    expect((await failure(render(world.input({ request: png })))).code).toBe("bad_output");

    world.fake.makeOutputs = null;
    world.fake.lies.set("output.mp4", BLENDER_LIMITS.outputBytes + 1);
    const big = await failure(render(world.input()));
    expect(big.code).toBe("bad_output");
    expect(big.message).toContain("2 GiB");
    world.fake.lies.set("output.mp4", 0);
    expect((await failure(render(world.input()))).code).toBe("bad_output");

    world.fake.lies.clear();
    world.fake.makeOutputs = () =>
      Array.from({ length: BLENDER_LIMITS.pngFrames + 1 }, (_, index) => ({
        name: `frame_${String(index + 1).padStart(4, "0")}.png`,
        bytes: Buffer.from("x"),
      }));
    expect((await failure(render(world.input({ request: png })))).code).toBe("bad_output");

    expect(world.fake.calls("GET", /\/outputs\//)).toEqual([]);
    expect(readdirSync(world.scratch)).toEqual([]);
    await world.leftNothing();
  });

  it("refuses a download of another size than listed and keeps no partial file", async () => {
    const world = await setup();
    world.fake.chunkedDownloads = true;
    world.fake.makeOutputs = () => [
      { name: "output.mp4", bytes: Buffer.from("twenty bytes of mp4!") },
    ];
    world.fake.lies.set("output.mp4", 10);

    const error = await failure(render(world.input()));

    expect(error.code).toBe("worker_error");
    expect(readdirSync(world.scratch)).toEqual([]);
    await world.leftNothing();
  });

  it("deletes a job whose upload failed, and makes none when creation failed", async () => {
    const world = await setup();
    world.fake.faults = [
      {
        method: "PUT",
        path: /\/files\//,
        action: { status: 507, body: { error: "disk full" } },
        times: 1,
      },
    ];

    const upload = await failure(render(world.input()));
    expect(upload.code).toBe("worker_error");
    expect(upload.message).toContain("disk full");
    expect(world.fake.calls("DELETE", JOB)).toHaveLength(1);

    world.fake.faults = [{ method: "POST", path: /^\/jobs$/, action: { status: 503 }, times: 1 }];
    expect((await failure(render(world.input()))).code).toBe("worker_error");
    expect(world.fake.calls("DELETE", JOB)).toHaveLength(1);
    await world.leftNothing();
  });

  it("keeps the render's own failure when the cleanup fails", async () => {
    const world = await setup();
    world.fake.mode = { kind: "fail", error: "Blender exited with code 1" };
    world.fake.faults = [{ method: "DELETE", path: JOB, action: { status: 500 } }];

    const error = await failure(render(world.input()));

    expect(error.code).toBe("render_failed");
    expect(error.message).toContain("Blender exited with code 1");
    expect(world.warnings).toHaveLength(1);
    expect(world.warnings[0]).toContain("500");
    expect(world.counting.live()).toBe(0);
  });

  it("names no path of this machine when a local step fails", async () => {
    const world = await setup();
    const missing = join(world.dir, "no-such-scratch");

    const error = await failure(render(world.input({ scratchDir: missing })));

    expect(error.code).toBe("local_file");
    expect(error.message).toBe("The render's files could not be written on this machine (ENOENT).");
    // The original, with its path, goes to the warning hook only.
    expect(world.warnings.some((warning) => warning.includes(missing))).toBe(true);
    await world.leftNothing();
  });
});

describe("the frame limit", () => {
  it("gives up a job whose .blend range is longer than the limit while it runs", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    world.fake.fileRange = { start: 1, end: 1000 };

    const error = await failure(render(world.input()));

    expect(error.code).toBe("too_many_frames");
    expect(error.message).toBe(
      "The .blend file's own frame range is 1-1000 (1000 frames); a render has at most 480 frames, so the render " +
        "was given up. Pass frame_start and frame_end to render a part of it.",
    );
    expect(world.fake.calls("POST", /\/cancel$/)).toHaveLength(1);
    expect(world.fake.calls("GET", /\/outputs\//)).toEqual([]);
    await world.leftNothing();
  });

  it("checks the range again once the job is done, before fetching anything", async () => {
    const world = await setup();
    world.fake.fileRange = { start: 10, end: 500 };
    world.fake.rangeOnlyWhenDone = true;

    const error = await failure(render(world.input()));

    expect(error.code).toBe("too_many_frames");
    expect(error.message).toContain("10-500 (491 frames)");
    // A job that is done is only deleted.
    expect(world.fake.calls("POST", /\/cancel$/)).toEqual([]);
    expect(world.fake.calls("GET", /\/outputs\//)).toEqual([]);
    await world.leftNothing();
  });

  it("holds png renders to the png limit, and takes a range at the limit", async () => {
    const world = await setup();
    world.fake.fileRange = { start: 1, end: BLENDER_LIMITS.pngFrames + 1 };

    const png = await failure(render(world.input({ request: world.job("png") })));
    expect(png.code).toBe("too_many_frames");
    expect(png.message).toContain("at most 24 frames as png (one image asset each)");

    world.fake.fileRange = { start: 1, end: BLENDER_LIMITS.frames };
    const outcome = await render(world.input());
    expect(outcome.frames).toEqual({ start: 1, end: BLENDER_LIMITS.frames });
    await world.leftNothing();
  });
});

describe("the deadlines", () => {
  it("gives up a job that keeps running past its time limit and the grace", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    const clock = manualClock();
    const states: string[] = [];
    const running = render(
      world.input({
        now: clock.now,
        timing: { pollMs: 10, runGraceMs: 1000 },
        onStatus: (job) => {
          states.push(job.state);
        },
      }),
    );
    await vi.waitFor(() => {
      expect(states).toContain("running");
    });

    // One step short of the limit: still running.
    clock.advance(3600 * 1000 + 999);
    const reads = states.length;
    await vi.waitFor(() => {
      expect(states.length).toBeGreaterThan(reads + 1);
    });
    clock.advance(1);
    const error = await failure(running);

    expect(error.code).toBe("render_timeout");
    expect(error.message).toBe(
      "The render was still running on the worker 60 min after it started, past its 60 min limit, so it was given " +
        "up and its job cancelled. Render fewer frames, fewer samples or a smaller size.",
    );
    expect(world.fake.calls("POST", /\/cancel$/)).toHaveLength(1);
    await world.leftNothing();
  });

  it("gives up a job that waits in the queue too long", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-queued" };
    const clock = manualClock();
    const states: string[] = [];
    const queued = render(
      world.input({
        now: clock.now,
        onStatus: (job) => {
          states.push(job.state);
        },
      }),
    );
    await vi.waitFor(() => {
      expect(states).toContain("queued");
    });

    clock.advance(4 * 60 * 60 * 1000);
    const error = await failure(queued);

    expect(error.code).toBe("queue_timeout");
    expect(error.message).toBe(
      "The render waited on the worker for 4 h without starting (the worker is busy with other renders), so it " +
        "was given up and its job cancelled. Start the render again later.",
    );
    expect(world.fake.calls("POST", /\/cancel$/)).toHaveLength(1);
    await world.leftNothing();
  });
});

describe("a download that fails for a while", () => {
  it("is tried again after a dropped connection and a server error", async () => {
    const world = await setup();
    world.fake.makeOutputs = () => [
      { name: "frame_0001.png", bytes: Buffer.from("one") },
      { name: "frame_0002.png", bytes: Buffer.from("two") },
    ];
    world.fake.faults = [
      { method: "GET", path: /\/outputs\/frame_0001\.png$/, action: "drop", times: 1 },
      { method: "GET", path: /\/outputs\/frame_0002\.png$/, action: { status: 502 }, times: 1 },
    ];
    const clock = manualClock();

    const outcome = await render(
      world.input({ now: clock.now, request: world.job("png", { frameStart: 1, frameEnd: 2 }) }),
    );

    expect(outcome.files.map((file) => readFileSync(file.path, "utf8"))).toEqual(["one", "two"]);
    expect(world.fake.calls("GET", /\/outputs\//)).toHaveLength(4);
    await world.leftNothing();
  });

  it("is tried again after a broken-off and a stalled body, from a new file", async () => {
    const world = await setup();
    const worker = clientOf(world.fake, { stallMs: 200 }, world.counting.timers);
    world.fake.faults = [{ method: "GET", path: /\/outputs\//, action: "stall", times: 1 }];

    const outcome = await render(world.input({ worker, now: manualClock().now }));

    expect(readFileSync(outcome.files[0]?.path ?? "", "utf8")).toBe(
      `fake mp4 of job ${outcome.job}`,
    );
    expect(world.fake.calls("GET", /\/outputs\//)).toHaveLength(2);
    await world.leftNothing();
  });

  it("gives up after the tolerance, and still deletes the job", async () => {
    const world = await setup();
    world.fake.faults = [{ method: "GET", path: /\/outputs\//, action: "drop" }];

    const error = await failure(render(world.input({ now: ticking() })));

    expect(error.code).toBe("worker_unreachable");
    expect(error.message).toContain(
      "The render worker could not send output.mp4 for 300 ms after the render finished",
    );
    expect(world.fake.calls("GET", /\/outputs\//).length).toBeGreaterThanOrEqual(2);
    expect(world.fake.calls("POST", /\/cancel$/)).toEqual([]);
    expect(readdirSync(world.scratch)).toEqual([]);
    await world.leftNothing();
  });

  it("is not tried again for a size mismatch", async () => {
    const world = await setup();
    world.fake.lies.set("output.mp4", 5);

    expect((await failure(render(world.input()))).code).toBe("worker_error");
    expect(world.fake.calls("GET", /\/outputs\//)).toHaveLength(1);
    await world.leftNothing();
  });
});

describe("messages", () => {
  it("never name the worker's address", async () => {
    const world = await setup();
    const messages: string[] = [];
    const collect = async (overrides: Partial<RenderInput> = {}): Promise<void> => {
      messages.push((await failure(render(world.input(overrides)))).message);
    };
    world.fake.mode = { kind: "fail", error: "boom", log: "Traceback" };
    await collect();
    world.fake.mode = { kind: "finish" };
    world.fake.faults = [{ method: "GET", path: JOB, action: "drop" }];
    await collect({ now: ticking() });
    world.fake.faults = [{ method: "GET", path: /\/outputs\//, action: "drop" }];
    await collect({ now: ticking() });
    world.fake.faults = [{ method: "GET", path: JOB, action: { status: 404 } }];
    await collect();
    world.fake.faults = [{ method: "POST", path: /^\/jobs$/, action: { status: 503 }, times: 1 }];
    await collect();
    world.fake.faults = [{ method: "PUT", path: /\/files\//, action: { status: 400 }, times: 1 }];
    await collect();
    world.fake.faults = [{ method: "POST", path: /\/start$/, action: "drop", times: 1 }];
    await collect();
    world.fake.faults = [{ method: "DELETE", path: JOB, action: "drop" }];
    world.fake.lies.set("output.mp4", 5);
    await collect();
    world.fake.faults = [];
    world.fake.lies.clear();
    world.fake.fileRange = { start: 1, end: 1000 };
    await collect();

    expect(messages).toHaveLength(9);
    expect(world.warnings.length).toBeGreaterThan(0);
    for (const message of [...messages, ...world.warnings]) {
      for (const text of addressTexts(world.fake)) expect(message).not.toContain(text);
      expect(message).not.toContain("http");
    }
  });
});

/** Stop a render once `ready` holds; expect it to end promptly as stopped, cancelled and deleted on the worker. */
async function stopWhen(
  world: Awaited<ReturnType<typeof setup>>,
  ready: () => Promise<void>,
  request?: WorkerJobRequest,
): Promise<void> {
  const controller = new AbortController();
  const running = render(
    world.input({ signal: controller.signal, ...(request === undefined ? {} : { request }) }),
  );
  await ready();
  // A stop that waited for a poll or for one of the client's limits (10 s) would outlast the test's own timeout.
  controller.abort();
  await expect(running).rejects.toThrow(STOPPED_MESSAGE);
  expect(world.fake.calls("POST", /\/cancel$/)).toHaveLength(1);
  expect(world.fake.deleted).toHaveLength(1);
  expect(readdirSync(world.scratch)).toEqual([]);
  await world.leftNothing();
}

describe("a stop", () => {
  it("cancels and deletes a queued job", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-queued" };
    await stopWhen(world, () => jobIn(world.fake, "queued"));
  });

  it("cancels and deletes a job while its files upload", async () => {
    const world = await setup();
    world.fake.faults = [{ method: "PUT", path: /\/files\//, action: "hang", times: 1 }];
    await stopWhen(world, async () => {
      await vi.waitFor(() => {
        expect(world.fake.calls("PUT")).toHaveLength(1);
      });
    });
  });

  it("cancels and deletes a running job", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    await stopWhen(world, () => jobIn(world.fake, "running"));
  });

  it("deletes the job and keeps no file when stopped while downloading", async () => {
    const world = await setup();
    // The first frame arrives, the second stalls: the stop must remove the first one too.
    world.fake.faults = [{ method: "GET", path: /\/outputs\/frame_0002\.png$/, action: "stall" }];
    await stopWhen(
      world,
      async () => {
        await vi.waitFor(() => {
          expect(world.fake.calls("GET", /\/outputs\//)).toHaveLength(2);
        });
      },
      world.job("png", { frameStart: 1, frameEnd: 3 }),
    );
  });

  it("does not start when the signal is already aborted", async () => {
    const world = await setup();
    const controller = new AbortController();
    controller.abort();

    await expect(render(world.input({ signal: controller.signal }))).rejects.toThrow(
      STOPPED_MESSAGE,
    );
    expect(world.fake.requests).toEqual([]);
  });

  it("deletes a job made while the stop came", async () => {
    const world = await setup();
    const controller = new AbortController();
    world.fake.faults = [
      {
        method: "POST",
        path: /^\/jobs$/,
        action: { status: 201, body: { id: "c".repeat(32) } },
        times: 1,
      },
    ];
    const running = render(world.input({ signal: controller.signal }));
    controller.abort();

    await expect(running).rejects.toThrow(STOPPED_MESSAGE);
    expect(world.fake.calls("DELETE", JOB).map((entry) => entry.path)).toEqual([
      `/jobs/${"c".repeat(32)}`,
    ]);
  });
});

/** Create, upload, and start a job on the fake worker, then reset the request log. */
async function startJob(
  world: Awaited<ReturnType<typeof setup>>,
  request = world.job("mp4"),
): Promise<string> {
  const id = await world.worker.createJob(request);
  for (const file of world.files) {
    await world.worker.upload(id, file.upload, file.path, file.size, new AbortController().signal);
  }
  await world.worker.start(id);
  world.fake.requests.length = 0;
  return id;
}

describe("resumeRender", () => {
  it("collects outputs of a job already done on the worker and deletes it", async () => {
    const world = await setup();
    const request = world.job("mp4");
    const id = await startJob(world, request);
    let reads = 0;

    const outcome = await resumeRender({
      worker: world.worker,
      job: id,
      startedAt: new Date().toISOString(),
      settings: request.settings,
      signal: new AbortController().signal,
      scratchDir: world.scratch,
      timing: { pollMs: 10, unreachableMs: 300, retryMs: 10 },
      timers: world.counting.timers,
      onStatus: () => {
        reads += 1;
      },
      onWarning: (message) => {
        world.warnings.push(message);
      },
    });

    expect(outcome.job).toBe(id);
    expect(reads).toBeGreaterThan(0);
    expect(outcome.files).toHaveLength(1);
    expect(readFileSync(outcome.files[0]?.path ?? "", "utf8")).toBe(`fake mp4 of job ${id}`);
    expect(world.fake.calls("POST", /^\/jobs$/)).toEqual([]);
    expect(world.fake.calls("PUT")).toEqual([]);
    expect(world.fake.calls("POST", /\/start$/)).toEqual([]);
    expect(world.fake.calls("POST", /\/cancel$/)).toEqual([]);
    expect(world.fake.deleted).toEqual([id]);
    await world.leftNothing();
  });

  it("follows a still-running job until released and downloads its outputs", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    const request = world.job("mp4");
    const id = await startJob(world, request);
    const states: string[] = [];

    const resuming = resumeRender({
      worker: world.worker,
      job: id,
      startedAt: new Date().toISOString(),
      settings: request.settings,
      signal: new AbortController().signal,
      scratchDir: world.scratch,
      timing: { pollMs: 10, unreachableMs: 300, retryMs: 10 },
      timers: world.counting.timers,
      onStatus: (job) => {
        states.push(job.state);
      },
    });
    await vi.waitFor(() => {
      expect(states).toContain("running");
    });
    world.fake.release();

    const outcome = await resuming;
    expect(outcome.job).toBe(id);
    expect(outcome.files).toHaveLength(1);
    expect(readFileSync(outcome.files[0]?.path ?? "", "utf8")).toBe(`fake mp4 of job ${id}`);
    expect(world.fake.calls("POST", /\/cancel$/)).toEqual([]);
    expect(world.fake.deleted).toEqual([id]);
    await world.leftNothing();
  });

  it("fails at once with worker_lost when the worker forgot the job", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    const request = world.job("mp4");
    const id = await startJob(world, request);
    world.fake.jobs.delete(id);

    const error = await failure(
      resumeRender({
        worker: world.worker,
        job: id,
        startedAt: new Date().toISOString(),
        settings: request.settings,
        signal: new AbortController().signal,
        scratchDir: world.scratch,
        timing: { pollMs: 10, unreachableMs: 300, retryMs: 10 },
        timers: world.counting.timers,
        onWarning: (message) => {
          world.warnings.push(message);
        },
      }),
    );

    expect(error.code).toBe(RENDER_FAILURES.lost);
    expect(world.fake.calls("DELETE", JOB)).toHaveLength(1);
    expect(world.warnings).toEqual([]);
    expect(world.counting.live()).toBe(0);
    expect(world.fake.jobs.size).toBe(0);
  });

  it("fails with render_interrupted when the worker restarted", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    const request = world.job("mp4");
    const id = await startJob(world, request);
    world.fake.restart();

    const error = await failure(
      resumeRender({
        worker: world.worker,
        job: id,
        startedAt: new Date().toISOString(),
        settings: request.settings,
        signal: new AbortController().signal,
        scratchDir: world.scratch,
        timing: { pollMs: 10, unreachableMs: 300, retryMs: 10 },
        timers: world.counting.timers,
      }),
    );

    expect(error.code).toBe(RENDER_FAILURES.interrupted);
    expect(error.message).toContain("restarted");
    await world.leftNothing();
  });

  it("cancels and deletes the job when pre-aborted", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    const request = world.job("mp4");
    const id = await startJob(world, request);
    const controller = new AbortController();
    controller.abort();

    await expect(
      resumeRender({
        worker: world.worker,
        job: id,
        startedAt: new Date().toISOString(),
        settings: request.settings,
        signal: controller.signal,
        scratchDir: world.scratch,
        timing: { pollMs: 10, unreachableMs: 300, retryMs: 10 },
        timers: world.counting.timers,
      }),
    ).rejects.toThrow(STOPPED_MESSAGE);

    expect(world.fake.calls("POST", /\/cancel$/)).toHaveLength(1);
    expect(world.fake.deleted).toEqual([id]);
    await world.leftNothing();
  });

  it("cancels and deletes the job when aborted mid-poll", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    const request = world.job("mp4");
    const id = await startJob(world, request);
    const controller = new AbortController();
    let polled = false;

    const resuming = resumeRender({
      worker: world.worker,
      job: id,
      startedAt: new Date().toISOString(),
      settings: request.settings,
      signal: controller.signal,
      scratchDir: world.scratch,
      timing: { pollMs: 10, unreachableMs: 300, retryMs: 10 },
      timers: world.counting.timers,
      onStatus: () => {
        polled = true;
      },
    });
    await vi.waitFor(() => {
      expect(polled).toBe(true);
    });
    controller.abort();

    await expect(resuming).rejects.toThrow(STOPPED_MESSAGE);
    expect(world.fake.calls("POST", /\/cancel$/)).toHaveLength(1);
    expect(world.fake.deleted).toEqual([id]);
    await world.leftNothing();
  });

  it("excludes queue time from runLimitMs using the worker's startedAt when running", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    const base = world.job("mp4");
    const request: WorkerJobRequest = {
      ...base,
      settings: { ...base.settings, timeoutSeconds: 10 },
    };
    const id = await startJob(world, request);
    // Queued at t=0, started executing on the worker at t=15_000, resumed at t=20_000 (5_000 running elapsed;
    // total wall age 20_000 already exceeds runLimitMs 11_000 if queue wait were incorrectly counted).
    world.fake.only().startedAt = new Date(15_000).toISOString();
    const clock = manualClock();
    const states: string[] = [];

    const resuming = resumeRender({
      worker: world.worker,
      job: id,
      startedAt: new Date(0).toISOString(),
      settings: request.settings,
      signal: new AbortController().signal,
      scratchDir: world.scratch,
      timing: { pollMs: 10, runGraceMs: 1000 },
      timers: world.counting.timers,
      now: clock.now,
      wallNow: () => 20_000,
      onStatus: (job) => {
        states.push(job.state);
      },
    });
    await vi.waitFor(() => {
      expect(states.length).toBeGreaterThanOrEqual(2);
    });

    clock.advance(5999);
    const readsBeforeLimit = states.length;
    await vi.waitFor(() => {
      expect(states.length).toBeGreaterThan(readsBeforeLimit + 1);
    });
    clock.advance(1);

    const error = await failure(resuming);
    expect(error.code).toBe(RENDER_FAILURES.overdue);
    expect(world.fake.calls("POST", /\/cancel$/)).toHaveLength(1);
    await world.leftNothing();
  });

  it("falls back to checkpoint startedAt for runLimitMs when worker startedAt is absent", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-running" };
    const base = world.job("mp4");
    const request: WorkerJobRequest = {
      ...base,
      settings: { ...base.settings, timeoutSeconds: 10 },
    };
    const id = await startJob(world, request);
    world.fake.only().startedAt = null;
    const clock = manualClock();
    const states: string[] = [];

    const resuming = resumeRender({
      worker: world.worker,
      job: id,
      startedAt: new Date(10_000).toISOString(),
      settings: request.settings,
      signal: new AbortController().signal,
      scratchDir: world.scratch,
      timing: { pollMs: 10, runGraceMs: 1000 },
      timers: world.counting.timers,
      now: clock.now,
      wallNow: () => 20_500,
      onStatus: (job) => {
        states.push(job.state);
      },
    });
    await vi.waitFor(() => {
      expect(states.length).toBeGreaterThanOrEqual(2);
    });
    clock.advance(500);

    const error = await failure(resuming);
    expect(error.code).toBe(RENDER_FAILURES.overdue);
    expect(world.fake.calls("POST", /\/cancel$/)).toHaveLength(1);
    await world.leftNothing();
  });

  it("counts pre-restart elapsed time toward queueMs", async () => {
    const world = await setup();
    world.fake.mode = { kind: "hold-queued" };
    const request = world.job("mp4");
    const id = await startJob(world, request);
    const clock = manualClock();
    const states: string[] = [];

    const resuming = resumeRender({
      worker: world.worker,
      job: id,
      startedAt: new Date(10_000).toISOString(),
      settings: request.settings,
      signal: new AbortController().signal,
      scratchDir: world.scratch,
      timing: { pollMs: 10, queueMs: 5000 },
      timers: world.counting.timers,
      now: clock.now,
      wallNow: () => 14_500,
      onStatus: (job) => {
        states.push(job.state);
      },
    });
    await vi.waitFor(() => {
      expect(states.length).toBeGreaterThanOrEqual(2);
    });
    clock.advance(500);

    const error = await failure(resuming);
    expect(error.code).toBe(RENDER_FAILURES.queue);
    expect(world.fake.calls("POST", /\/cancel$/)).toHaveLength(1);
    await world.leftNothing();
  });
});
