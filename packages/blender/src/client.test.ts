/**
 * The worker client against the fake worker: each call's method, path and body, the upload's explicit length, a base
 * path, the error kinds, capped and hostile answers, redirects, the checks of job IDs and output names, downloads of
 * another size than listed, the stall and control limits, the caller's stop, and that no timer or connection is left.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asError } from "@cs/project/testing/support";
import { describe, expect, it, vi } from "vitest";
import {
  checkBaseURL,
  cleanText,
  createWorker,
  LocalFileError,
  parseCapabilities,
  WorkerError,
  type WorkerClient,
} from "./client.ts";
import type { FakeWorker } from "./testing/fake-worker.ts";
import { addressTexts, clientOf, countingTimers, startFake, tempDir } from "./testing/support.ts";
import { BLENDER_LIMITS, type WorkerJobRequest } from "./types.ts";

/** A job request for `files`. */
function jobRequest(files: string[] = [], output: "mp4" | "png" = "mp4"): WorkerJobRequest {
  return {
    script: "import bpy\n",
    settings: { fps: 24, width: 64, height: 64, samples: 1, output, timeoutSeconds: 3600 },
    files,
  };
}

/** Wait until the fake has no open connection. */
async function connectionsClosed(fake: FakeWorker): Promise<void> {
  await vi.waitFor(() => {
    expect(fake.openConnections()).toBe(0);
  });
}

/** Expect a call to fail with a WorkerError of `kind`; returns the error. */
async function failsWith(call: Promise<unknown>, kind: WorkerError["kind"]): Promise<WorkerError> {
  const error = await call.then(
    () => {
      throw new Error("the call succeeded");
    },
    (caught: unknown) => caught,
  );
  const worker = asError(error, WorkerError);
  expect(worker.kind).toBe(kind);
  return worker;
}

/** Make a job with one uploaded file, start it, wait until it is done. */
async function finishedJob(client: WorkerClient, fake: FakeWorker, dir: string): Promise<string> {
  const path = join(dir, "in.glb");
  writeFileSync(path, "glb bytes");
  const id = await client.createJob(jobRequest(["file-1.glb"]));
  await client.upload(id, "file-1.glb", path, 9);
  await client.start(id);
  await vi.waitFor(() => {
    expect(fake.jobs.get(id)?.state).toBe("done");
  });
  return id;
}

describe("the calls", () => {
  it("sends each call with its method, path and body, and reads the answers", async () => {
    const fake = await startFake();
    const counting = countingTimers();
    const client = clientOf(fake, {}, counting.timers);
    const dir = tempDir();
    const path = join(dir, "in.glb");
    writeFileSync(path, "0123456789abcdef");

    const id = await client.createJob(jobRequest(["file-1.glb"]));
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    const created = fake.calls("POST", /^\/jobs$/)[0];
    expect(created?.contentLength).toBe(String(created?.bodyBytes));
    expect(fake.jobs.get(id)?.files).toEqual(["file-1.glb"]);
    expect(fake.jobs.get(id)?.script).toBe("import bpy\n");
    expect(fake.jobs.get(id)?.settings).toMatchObject({ output: "mp4", timeoutSeconds: 3600 });

    // Ten of the sixteen bytes: the declared size, sent with an explicit length and no chunked encoding.
    await client.upload(id, "file-1.glb", path, 10);
    const put = fake.calls("PUT")[0];
    expect(put).toMatchObject({
      path: `/jobs/${id}/files/file-1.glb`,
      contentLength: "10",
      transferEncoding: null,
      bodyBytes: 10,
    });
    expect(fake.jobs.get(id)?.uploaded.get("file-1.glb")?.toString()).toBe("0123456789");

    await client.start(id);
    expect(fake.calls("POST", /\/start$/)).toHaveLength(1);
    await vi.waitFor(async () => {
      expect((await client.job(id)).state).toBe("done");
    });
    const job = await client.job(id);
    expect(job).toMatchObject({ frameStart: 1, frameEnd: 48, error: null, recoveryState: null });
    expect(job.outputs).toEqual([{ name: "output.mp4", size: `fake mp4 of job ${id}`.length }]);

    const target = join(dir, "out.mp4");
    await client.download(id, "output.mp4", target, job.outputs[0]?.size ?? 0);
    expect(readFileSync(target, "utf8")).toBe(`fake mp4 of job ${id}`);
    expect(fake.calls("GET", /\/outputs\/output\.mp4$/)).toHaveLength(1);

    // A finished job cannot be cancelled; the worker says so.
    const refused = await failsWith(client.cancel(id), "refused");
    expect(refused.status).toBe(409);
    expect(refused.detail).toBe("job already finished");

    await client.remove(id);
    expect(fake.calls("DELETE")[0]?.path).toBe(`/jobs/${id}`);
    // A job the worker no longer knows counts as removed.
    await client.remove(id);
    expect((await failsWith(client.job(id), "refused")).status).toBe(404);

    expect(counting.live()).toBe(0);
    await connectionsClosed(fake);
  });

  it("keeps a base path", async () => {
    const fake = await startFake({ basePath: "/render/api" });
    const client = createWorker(`${fake.url}/`, { fetch: globalThis.fetch });

    const health = await client.health();
    const id = await client.createJob(jobRequest());

    expect(health).toEqual({ ok: true, blender: "5.3.0", busy: false, queued: 0 });
    expect(fake.jobs.has(id)).toBe(true);
    expect(fake.requests.map((entry) => entry.path)).toEqual(["/health", "/jobs"]);
  });

  it("reads health and capabilities", async () => {
    const fake = await startFake();
    const client = clientOf(fake);

    expect(await client.capabilities()).toEqual({
      blender: "5.3.0",
      backends: ["cycles/cpu", "cycles/gpu", "eevee/cpu", "eevee/gpu"],
    });
    fake.listBackends = ["CYCLES/CPU", { engine: "BLENDER_EEVEE", device: "GPU" }, "WORKBENCH/CPU"];
    expect((await client.capabilities()).backends).toEqual(["cycles/cpu", "eevee/gpu"]);
    fake.unhealthy = true;
    expect(await client.health()).toMatchObject({ ok: false });
    expect(parseCapabilities({ blender: { version: "5.3.0" }, renderBackends: "x" })).toEqual({
      blender: "5.3.0",
      backends: [],
    });
    expect(parseCapabilities({ blender: "5.3.0\n<script>" }).blender).toBeNull();
  });
});

describe("failures", () => {
  it("maps each kind of failure", async () => {
    const fake = await startFake();
    const client = clientOf(fake);

    fake.faults = [
      {
        path: /^\/jobs$/,
        action: { status: 400, body: { error: "invalid file name\u0007\n‮in a line" } },
        times: 1,
      },
    ];
    const refused = await failsWith(client.createJob(jobRequest()), "refused");
    expect(refused.status).toBe(400);
    expect(refused.detail).toBe("invalid file name in a line");
    expect(refused.message).toBe(
      "The render worker answered creating a job with 400: invalid file name in a line",
    );

    fake.faults = [
      { path: /^\/health$/, action: { status: 500, raw: "<html>oops</html>" }, times: 1 },
    ];
    const plain = await failsWith(client.health(), "refused");
    expect(plain.detail).toBeNull();

    fake.faults = [{ path: /^\/health$/, action: "drop", times: 1 }];
    await failsWith(client.health(), "unreachable");

    // Only this call has a short limit: it is the one that times out.
    fake.faults = [{ path: /^\/health$/, action: "hang", times: 1 }];
    const slow = await failsWith(client.health({ timeoutMs: 150 }), "timeout");
    expect(slow.message).toContain("150 ms");

    fake.faults = [{ path: /^\/health$/, action: "hang", times: 1 }];
    const controller = new AbortController();
    const stopped = failsWith(
      client.health({ signal: controller.signal, timeoutMs: 10_000 }),
      "aborted",
    );
    await vi.waitFor(() => {
      expect(fake.calls("GET", /^\/health$/)).toHaveLength(4);
    });
    controller.abort();
    await stopped;
    await failsWith(client.health({ signal: controller.signal }), "aborted");

    fake.faults = [
      {
        path: /^\/health$/,
        action: { status: 302, headers: { location: "http://127.0.0.1:9/" } },
        times: 1,
      },
    ];
    const redirect = await failsWith(client.health(), "protocol");
    expect(redirect.message).toContain("redirect");

    await connectionsClosed(fake);
    const url = fake.url;
    await fake.close();
    const gone = createWorker(url, { fetch: globalThis.fetch, timing: { controlMs: 10_000 } });
    const down = await failsWith(gone.health(), "unreachable");
    expect(down.message).toContain("ECONNREFUSED");
  });

  it("caps answers and refuses what is not the protocol", async () => {
    const fake = await startFake();
    const client = clientOf(fake);

    fake.faults = [
      { path: /^\/health$/, action: { status: 200, raw: "x".repeat(1024 * 1024 + 10) }, times: 1 },
    ];
    expect((await failsWith(client.health(), "protocol")).message).toContain("1 MiB");
    fake.faults = [{ path: /^\/health$/, action: { status: 200, raw: "not json" }, times: 1 }];
    await failsWith(client.health(), "protocol");
    fake.faults = [
      {
        path: /^\/jobs$/,
        action: { status: 400, raw: JSON.stringify({ error: "e".repeat(1024 * 1024) }) },
      },
    ];
    expect((await failsWith(client.createJob(jobRequest()), "refused")).detail).toBeNull();
    fake.faults = [
      { path: /^\/jobs$/, action: { status: 400, body: { error: "e".repeat(10_000) } } },
    ];
    expect((await failsWith(client.createJob(jobRequest()), "refused")).detail).toHaveLength(
      BLENDER_LIMITS.errorChars,
    );
    fake.faults = [{ path: /^\/jobs$/, action: { status: 201, body: { id: "../../etc" } } }];
    await failsWith(client.createJob(jobRequest()), "protocol");
    fake.faults = [];

    const before = fake.requests.length;
    await failsWith(client.job("../health"), "protocol");
    await failsWith(client.remove("ABCDEF"), "protocol");
    await failsWith(client.upload("a".repeat(32), "../x", "/dev/null", 0), "protocol");
    const dir = tempDir();
    for (const name of ["../x", "/etc/passwd", "frame_1.exr", "a/output.mp4", "output.mp4.png"]) {
      await failsWith(client.download("a".repeat(32), name, join(dir, "x"), 1), "protocol");
    }
    expect(fake.requests).toHaveLength(before);
  });

  it("reads a job defensively", async () => {
    const fake = await startFake();
    const client = clientOf(fake);
    const id = await client.createJob(jobRequest());
    const path = new RegExp(`^/jobs/${id}$`);

    fake.faults = [
      { method: "GET", path, action: { status: 200, body: { state: "exploded" } }, times: 1 },
    ];
    await failsWith(client.job(id), "protocol");
    fake.faults = [
      {
        method: "GET",
        path,
        action: {
          status: 200,
          // A number too large for a double parses as Infinity.
          raw: JSON.stringify({
            state: "failed",
            frame: "5",
            frameStart: null,
            frameEnd: "TOO_LARGE",
            outputs: [
              { name: "output.mp4", size: 10 },
              { name: 5, size: 10 },
              { name: "frame_0001.png", size: -1 },
              { name: "frame_0002.png", size: 1.5 },
              "output.mp4",
            ],
            error: `boom\u0000\n${"e".repeat(5000)}`,
            log: `${"start ".repeat(1000)}the end`,
            recoveryState: "interrupted",
            startedAt: 7,
          }).replace('"TOO_LARGE"', "1e400"),
        },
        times: 1,
      },
    ];
    const job = await client.job(id);
    expect(job).toMatchObject({
      state: "failed",
      frame: null,
      frameStart: null,
      frameEnd: null,
      outputs: [{ name: "output.mp4", size: 10 }],
      recoveryState: "interrupted",
      startedAt: null,
    });
    expect(job.error?.startsWith("boom\n")).toBe(true);
    expect(job.error).toHaveLength(BLENDER_LIMITS.errorChars);
    expect(job.log).toHaveLength(BLENDER_LIMITS.logChars);
    expect(job.log?.endsWith("the end")).toBe(true);
  });
});

describe("messages", () => {
  it("never name the worker's address", async () => {
    const fake = await startFake();
    const client = clientOf(fake);
    const dir = tempDir();
    const id = await finishedJob(client, fake, dir);
    const size = `fake mp4 of job ${id}`.length;
    const job = new RegExp(`^/jobs/${id}$`);
    const messages: string[] = [];
    const collect = async (call: Promise<unknown>): Promise<void> => {
      const caught = await call.then(
        () => null,
        (error: unknown) => error,
      );
      if (!(caught instanceof Error)) throw new Error("the call succeeded");
      messages.push(caught.message);
    };

    const faults: Array<[FakeWorker["faults"][number], () => Promise<unknown>]> = [
      [{ path: /^\/jobs$/, action: { status: 400 } }, () => client.createJob(jobRequest())],
      [
        { path: /^\/jobs$/, action: { status: 201, body: { id: "x" } } },
        () => client.createJob(jobRequest()),
      ],
      [{ path: /^\/health$/, action: "drop" }, () => client.health()],
      [{ path: /^\/health$/, action: "hang" }, () => client.health({ timeoutMs: 100 })],
      [{ path: /^\/health$/, action: { status: 200, raw: "nope" } }, () => client.health()],
      [{ path: /^\/health$/, action: { status: 200, raw: "[1]" } }, () => client.health()],
      [
        { path: /^\/health$/, action: { status: 302, headers: { location: "/x" } } },
        () => client.health(),
      ],
      [{ path: job, action: { status: 200, body: { state: "odd" } } }, () => client.job(id)],
      [
        { path: job, action: { status: 200, raw: "x".repeat(1024 * 1024 + 1) } },
        () => client.job(id),
      ],
      [
        { path: /\/outputs\//, action: "stall" },
        () => clientOf(fake, { stallMs: 100 }).download(id, "output.mp4", join(dir, "s.mp4"), size),
      ],
      [
        { path: /\/outputs\//, action: "drop" },
        () => client.download(id, "output.mp4", join(dir, "d.mp4"), size),
      ],
      [
        { path: /\/start$/, action: { status: 409, body: { error: "job was already started" } } },
        () => client.start(id),
      ],
    ];
    for (const [fault, call] of faults) {
      fake.faults = [{ ...fault, times: 1 }];
      await collect(call());
    }
    fake.faults = [];
    await collect(client.download(id, "output.mp4", join(dir, "a.mp4"), size + 1));
    fake.chunkedDownloads = true;
    await collect(client.download(id, "output.mp4", join(dir, "b.mp4"), size - 1));
    await collect(client.download(id, "output.mp4", join(dir, "c.mp4"), size + 1));
    await collect(
      client.download(id, "output.mp4", join(dir, "e.mp4"), BLENDER_LIMITS.outputBytes + 1),
    );
    await collect(client.cancel(id));
    fake.resumeHeld();
    await fake.close();
    await collect(client.health());

    expect(messages).toHaveLength(faults.length + 6);
    for (const message of messages) {
      expect(message).toMatch(/render worker|job ID|output name/);
      for (const text of addressTexts(fake)) expect(message).not.toContain(text);
      expect(message).not.toContain("http");
    }
  });
});

describe("downloads", () => {
  it("refuses a file of another size than listed, both ways, and leaves no file", async () => {
    const fake = await startFake();
    const client = clientOf(fake);
    const dir = tempDir();
    const id = await finishedJob(client, fake, dir);
    const size = `fake mp4 of job ${id}`.length;
    const target = join(dir, "out.mp4");

    // The answer's length says another size.
    await failsWith(client.download(id, "output.mp4", target, size + 5), "protocol");
    expect(existsSync(target)).toBe(false);
    fake.chunkedDownloads = true;
    const more = await failsWith(client.download(id, "output.mp4", target, size - 5), "protocol");
    expect(more.message).toContain("more");
    expect(existsSync(target)).toBe(false);
    const fewer = await failsWith(client.download(id, "output.mp4", target, size + 5), "protocol");
    expect(fewer.message).toContain("fewer");
    expect(existsSync(target)).toBe(false);
    await failsWith(
      client.download(id, "output.mp4", target, BLENDER_LIMITS.outputBytes + 1),
      "protocol",
    );

    // The file is created exclusively.
    writeFileSync(target, "already here");
    await expect(client.download(id, "output.mp4", target, size)).rejects.toBeInstanceOf(
      LocalFileError,
    );
    expect(readFileSync(target, "utf8")).toBe("already here");
    await connectionsClosed(fake);
  });

  it("gives up a download that stalls, and one the caller stops", async () => {
    const fake = await startFake();
    const counting = countingTimers();
    // The short stall limit only for the downloads that stall; the job is made with the usual limits.
    const client = clientOf(fake, { stallMs: 150 }, counting.timers);
    const dir = tempDir();
    const id = await finishedJob(clientOf(fake), fake, dir);
    const size = `fake mp4 of job ${id}`.length;

    fake.faults = [{ path: /\/outputs\//, action: "stall", times: 1 }];
    const stalled = await failsWith(
      client.download(id, "output.mp4", join(dir, "a.mp4"), size),
      "timeout",
    );
    expect(stalled.message).toContain("moved no bytes");
    expect(existsSync(join(dir, "a.mp4"))).toBe(false);

    fake.faults = [{ path: /\/outputs\//, action: "stall", times: 1 }];
    const controller = new AbortController();
    const download = failsWith(
      client.download(id, "output.mp4", join(dir, "b.mp4"), size, controller.signal),
      "aborted",
    );
    await vi.waitFor(() => {
      expect(fake.calls("GET", /\/outputs\//)).toHaveLength(2);
    });
    controller.abort();
    await download;
    expect(existsSync(join(dir, "b.mp4"))).toBe(false);
    expect(counting.live()).toBe(0);
    await connectionsClosed(fake);
  });
});

describe("uploads", () => {
  it("gives up an upload whose bytes the worker does not take", async () => {
    const fake = await startFake();
    const counting = countingTimers();
    const client = clientOf(fake, { stallMs: 200, controlMs: 60_000 }, counting.timers);
    const dir = tempDir();
    const path = join(dir, "big.bin");
    const size = 48 * 1024 * 1024;
    writeFileSync(path, Buffer.alloc(size));
    const id = await client.createJob(jobRequest(["big.bin"]));

    fake.faults = [{ method: "PUT", path: /\/files\//, action: "hang", times: 1 }];
    // The control limit is far beyond the test's own timeout: only the stall limit can end this upload in time.
    const stalled = await failsWith(client.upload(id, "big.bin", path, size), "timeout");

    expect(stalled.message).toContain("moved no bytes");
    expect(counting.live()).toBe(0);
    // The fake reads the held body only now; the connection closes because the client let it go.
    fake.resumeHeld();
    await connectionsClosed(fake);
  });

  it("waits for the answer within the control limit once the body is sent", async () => {
    const fake = await startFake();
    const client = clientOf(fake, { stallMs: 60_000, controlMs: 150 });
    const dir = tempDir();
    const path = join(dir, "small.bin");
    writeFileSync(path, "tiny");
    const id = await clientOf(fake).createJob(jobRequest(["small.bin"]));

    fake.faults = [{ method: "PUT", path: /\/files\//, action: "hang", times: 1 }];
    const slow = await failsWith(client.upload(id, "small.bin", path, 4), "timeout");

    expect(slow.message).toContain("150 ms");
  });

  it("refuses a file that is gone or shorter than declared", async () => {
    const fake = await startFake();
    const client = clientOf(fake);
    const dir = tempDir();
    const id = await client.createJob(jobRequest(["a.bin"]));

    await expect(client.upload(id, "a.bin", join(dir, "missing"), 4)).rejects.toBeInstanceOf(
      LocalFileError,
    );
    writeFileSync(join(dir, "short"), "ab");
    await expect(client.upload(id, "a.bin", join(dir, "short"), 4)).rejects.toBeInstanceOf(
      LocalFileError,
    );
    // The worker refuses a file the job did not declare.
    writeFileSync(join(dir, "ok"), "abcd");
    expect(
      (await failsWith(client.upload(id, "b.bin", join(dir, "ok"), 4), "refused")).status,
    ).toBe(400);
    await connectionsClosed(fake);
  });
});

describe("helpers", () => {
  it("checks the configured address without repeating it", () => {
    expect("url" in checkBaseURL("http://render.example.test:8080")).toBe(true);
    expect("url" in checkBaseURL("https://render.example.test/base/")).toBe(true);
    for (const bad of [
      "not an address",
      "ftp://render.example.test",
      "http://user:secret@render.example.test",
      "http://render.example.test/?x=1",
      "http://render.example.test/#top",
    ]) {
      const checked = checkBaseURL(bad);
      if (!("problem" in checked)) throw new Error(`accepted ${bad}`);
      expect(checked.problem).not.toContain("secret");
      expect(checked.problem).not.toContain(bad);
    }
    expect(() => createWorker("nope", { fetch: globalThis.fetch })).toThrow(TypeError);
  });

  it("cleans text", () => {
    expect(cleanText("a\u0000b\u001bc‮d\r\ne\tf", 100)).toBe("abcd e f");
    expect(cleanText("a\r\nb\tc", 100, { lines: true })).toBe("a\nb\tc");
    expect(cleanText("abcdef", 3, { tail: true })).toBe("def");
    expect(cleanText("\ud800x", 10)).toBe("�x");
    expect(cleanText("ab😀", 3)).toBe("ab�");
  });

  it("strips invisible characters, keeping line breaks and tabs only when asked", () => {
    const hidden = [
      "­", // soft hyphen
      "؜", // Arabic letter mark
      "᠎", // Mongolian vowel separator
      "​‌‍‎‏", // zero-width characters and direction marks
      "  ", // line and paragraph separators
      "‪‮", // bidirectional embeddings
      "⁠⁡⁢⁣⁤", // word joiner, invisible operators
      "⁦⁩", // isolates
      "️", // variation selector 16
      "\u{e0100}", // variation selector supplement
      "\u{e0001}\u{e0041}\u{e007f}", // tags
      "﻿", // byte-order mark
      "\u0085\u009b", // C1
    ];
    for (const text of hidden) expect(cleanText(`a${text}b`, 100)).toBe("ab");
    expect(cleanText("a\u{e0049}\u{e0067}\u{e006e}b", 100)).toBe("ab");
    expect(cleanText("x\ny\tz", 100, { lines: true })).toBe("x\ny\tz");
    expect(cleanText("x\ny\tz", 100)).toBe("x y z");
    // Visible text of any script stays.
    expect(cleanText("렌더 ✓ café 😀", 100)).toBe("렌더 ✓ café 😀");
  });
});
