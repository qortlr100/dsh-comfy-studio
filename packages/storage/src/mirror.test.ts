import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { brandString } from "@deepseek-ai/dsh-brand";
import { ProjectError, type ProjectId } from "@cs/project";
import { asError } from "@cs/project/testing/support";
import { describe, expect, it } from "vitest";
import { Mirrors, STOP_AFTER_FAILURES, planFiles } from "./mirror.ts";
import { S3Error, createS3, type S3Deps } from "./s3.ts";
import { errorXml, TEST_KEYS, type FakeS3 } from "./testing/fake-s3.ts";
import {
  expectNoSecrets,
  fakeS3,
  listing,
  projectFolder,
  settings,
  tempDir,
  type TestFolder,
} from "./testing/support.ts";
import type { MirrorJob, S3Config } from "./types.ts";

const PROJECT = brandString<ProjectId>("0f7c2a9e-3b1d-4e5f-8a6b-1c2d3e4f5a6b");

/**
 * @param fake - the fake service.
 * @param folder - the project's folder.
 * @param options - settings to change, and the keys' source.
 * @returns the jobs of one project in that folder.
 */
function mirrors(
  fake: FakeS3,
  folder: string,
  options: {
    config?: Partial<S3Config>;
    credentials?: S3Deps["credentials"];
    maxObjectBytes?: number;
  } = {},
): Mirrors {
  return new Mirrors({
    ...(options.maxObjectBytes === undefined ? {} : { maxObjectBytes: options.maxObjectBytes }),
    folderOf: (project) => {
      if (project !== PROJECT)
        throw new ProjectError("unknown_project", `There is no project ${project}.`);
      return folder;
    },
    client: () =>
      createS3(settings(fake.endpoint, options.config), {
        credentials: options.credentials ?? (() => Promise.resolve({ ...TEST_KEYS })),
        fetch: (input, init) => globalThis.fetch(input, init),
      }),
  });
}

/**
 * @param jobs - the jobs.
 * @returns the project's job once it has ended, checked for test keys.
 */
async function finished(jobs: Mirrors): Promise<MirrorJob> {
  const until = Date.now() + 10_000;
  for (;;) {
    const job = jobs.job(PROJECT);
    if (job !== null && job.status !== "running") {
      expectNoSecrets(job);
      return job;
    }
    if (Date.now() > until) throw new Error("The job did not end.");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * @param fake - the fake service.
 * @returns the keys of the PUT requests, in the order they arrived, without the project part.
 */
function putOrder(fake: FakeS3): string[] {
  return fake.of("PUT").map((request) => request.key.slice(PROJECT.length + 1));
}

/** @returns the paths of a folder's objects under `.comfy-studio`. */
function objectPaths(project: TestFolder): string[] {
  return project.objects.map((name) => `assets/objects/${name}`);
}

/** The logs a replica must hold as one consistent state. */
const LOGS = ["assets/index.jsonl", "records.jsonl", "line.json"];

/** @returns the replica's logs as text, by path. */
function replicaLogs(fake: FakeS3): Record<string, string | undefined> {
  return Object.fromEntries(
    LOGS.map((path) => [path, fake.object(`${PROJECT}/${path}`)?.toString()]),
  );
}

/** @returns the folder's logs as text, by path. */
function localLogs(project: TestFolder): Record<string, string | undefined> {
  return Object.fromEntries(
    LOGS.map((path) => [path, readFileSync(join(project.dir, path)).toString()]),
  );
}

/**
 * Replace `line.json` the way the record store does: a temporary file renamed over it.
 * @param project - the folder.
 * @param text - the new contents.
 */
function moveLine(project: TestFolder, text: string): void {
  const temporary = join(project.dir, "line.json.tmp");
  writeFileSync(temporary, text);
  renameSync(temporary, join(project.dir, "line.json"));
}

/**
 * @param project - the folder.
 * @param body - an object's bytes.
 * @returns its name, after writing it under `assets/objects/`.
 */
function writeObject(project: TestFolder, body: string): string {
  const name = createHash("sha256").update(body).digest("hex");
  writeFileSync(join(project.dir, "assets", "objects", name), body);
  return name;
}

describe("planFiles", () => {
  it("lists the objects first, then the logs and line.json last, without thumbnails, partial or temporary files", async () => {
    const project = projectFolder();
    const files = await planFiles(project.folder);
    expect(files.map((file) => file.path)).toEqual([
      ...objectPaths(project),
      "assets/index.jsonl",
      "records.jsonl",
      "line.json",
    ]);
    const [object] = files;
    expect(object?.immutable).toBe(true);
    expect(object?.sha256).toBe(project.objects[0]);
    expect(files.find((file) => file.path === "line.json")?.bytes?.toString()).toBe(
      '{"tip":"r2","at":"r2"}\n',
    );
    expect(files.filter((file) => !file.immutable).every((file) => file.sha256 === null)).toBe(
      true,
    );
  });

  it("cuts a log at its last whole line and does not follow symbolic links", async () => {
    const project = projectFolder();
    appendFileSync(join(project.dir, "records.jsonl"), '{"id":"r3","sta');
    const outside = tempDir();
    writeFileSync(join(outside, "secret.txt"), "not part of the project");
    mkdirSync(join(outside, "dir"));
    writeFileSync(join(outside, "dir", "inner.txt"), "nor this");
    symlinkSync(join(outside, "secret.txt"), join(project.dir, "linked.txt"));
    symlinkSync(join(outside, "dir"), join(project.dir, "linked-dir"));
    const files = await planFiles(project.folder);
    const records = files.find((file) => file.path === "records.jsonl");
    expect(records?.size).toBe(
      Buffer.byteLength('{"id":"r1","status":"done"}\n{"id":"r2","status":"done"}\n'),
    );
    expect(files.some((file) => file.path.startsWith("linked"))).toBe(false);
  });

  it("finds the asset index that appears with the project's first asset while the snapshots are taken", async () => {
    // A project without assets yet: no index when the copy begins.
    const project = projectFolder();
    for (const name of project.objects) rmSync(join(project.dir, "assets", "objects", name));
    rmSync(join(project.dir, "assets", "index.jsonl"));
    let imported = "";
    const files = await planFiles(project.folder, (path) => {
      // The import lands after line.json was read and before the records are: object, index line, record.
      if (path !== "line.json") return;
      imported = writeObject(project, "first asset");
      appendFileSync(join(project.dir, "assets", "index.jsonl"), `{"id":"${imported}"}\n`);
      appendFileSync(
        join(project.dir, "records.jsonl"),
        '{"id":"r3","operation":"asset.import"}\n',
      );
    });
    const sizes = Object.fromEntries(files.map((file) => [file.path, file.size]));
    // The records in the copy name the import, so the copy holds its index line and its object too.
    expect(sizes["records.jsonl"]).toBe(statSync(join(project.dir, "records.jsonl")).size);
    expect(sizes["assets/index.jsonl"]).toBe(
      statSync(join(project.dir, "assets", "index.jsonl")).size,
    );
    expect(files.map((file) => file.path)).toEqual([
      `assets/objects/${imported}`,
      "assets/index.jsonl",
      "records.jsonl",
      "line.json",
    ]);
  });

  it("keeps a log that is there and cannot be read as an unreadable file of the plan", async () => {
    const project = projectFolder();
    // A directory where the log should be: there, and not readable as a file, whoever runs the test.
    rmSync(join(project.dir, "records.jsonl"));
    mkdirSync(join(project.dir, "records.jsonl"));
    const files = await planFiles(project.folder);
    expect(files.find((file) => file.path === "records.jsonl")).toMatchObject({
      unreadable: "not a regular file",
      size: 0,
    });
    expect(files.at(-1)?.path).toBe("line.json");
  });

  it.skipIf(process.getuid?.() === 0)(
    "does not pass over a folder of objects it may not list",
    async () => {
      const project = projectFolder();
      const objects = join(project.dir, "assets", "objects");
      chmodSync(objects, 0o000);
      try {
        await expect(planFiles(project.folder)).rejects.toMatchObject({ code: "EACCES" });
      } finally {
        chmodSync(objects, 0o755);
      }
    },
  );

  it("refuses a folder without .comfy-studio", async () => {
    await expect(planFiles(tempDir())).rejects.toThrow();
  });
});

describe("a copy job", () => {
  it("sends the objects first and the logs last, skips what is not part of a replica and changes nothing local", async () => {
    const fake = await fakeS3();
    const project = projectFolder();
    const before = listing(project.folder);
    const jobs = mirrors(fake, project.folder);
    const started = jobs.start(PROJECT);
    expect(started.status).toBe("running");
    const job = await finished(jobs);
    expect(job).toMatchObject({
      status: "done",
      total: 6,
      uploaded: 6,
      skipped: 0,
      failed: 0,
      error: null,
    });
    expect(job.finished_at).not.toBeNull();
    const order = putOrder(fake);
    expect(order.slice(0, 3).toSorted()).toEqual(objectPaths(project));
    expect(order.slice(3)).toEqual(["assets/index.jsonl", "records.jsonl", "line.json"]);
    // The replica holds the folder's own bytes under `<project>/<path>`.
    for (const path of [
      ...objectPaths(project),
      "records.jsonl",
      "assets/index.jsonl",
      "line.json",
    ]) {
      expect(fake.object(`${PROJECT}/${path}`)?.equals(readFileSync(join(project.dir, path)))).toBe(
        true,
      );
    }
    expect(job.bytes).toBe(
      [...fake.objects.values()].reduce((sum, bytes) => sum + bytes.byteLength, 0),
    );
    expect([...fake.objects.keys()].some((key) => /thumbs|partial|\.tmp/.test(key))).toBe(false);
    expect(listing(project.folder)).toEqual(before);
    expect(fake.of("DELETE")).toHaveLength(0);
  });

  it("skips the objects the bucket holds and sends the logs again", async () => {
    const fake = await fakeS3();
    const project = projectFolder();
    const jobs = mirrors(fake, project.folder);
    jobs.start(PROJECT);
    await finished(jobs);
    fake.requests.length = 0;
    jobs.start(PROJECT);
    const again = await finished(jobs);
    expect(again).toMatchObject({ status: "done", total: 6, uploaded: 3, skipped: 3, failed: 0 });
    expect(fake.of("HEAD")).toHaveLength(3);
    expect(putOrder(fake)).toEqual(["assets/index.jsonl", "records.jsonl", "line.json"]);
  });

  it("replaces an object that the bucket holds with another size", async () => {
    const fake = await fakeS3();
    const project = projectFolder();
    const [first = ""] = project.objects;
    fake.objects.set(`cs-test-bucket/${PROJECT}/assets/objects/${first}`, Buffer.from("truncated"));
    const jobs = mirrors(fake, project.folder);
    jobs.start(PROJECT);
    const job = await finished(jobs);
    expect(job.uploaded).toBe(6);
    expect(
      fake
        .object(`${PROJECT}/assets/objects/${first}`)
        ?.equals(readFileSync(join(project.dir, "assets", "objects", first))),
    ).toBe(true);
  });

  it("counts and lists a failed object, sends the other objects, holds the logs back, and retries on the next run", async () => {
    const fake = await fakeS3();
    const project = projectFolder();
    const [, broken = ""] = project.objects;
    fake.hook = (request) =>
      request.method === "PUT" && request.key.endsWith(broken)
        ? { status: 500, body: errorXml("InternalError", "x".repeat(100_000)) }
        : undefined;
    const jobs = mirrors(fake, project.folder);
    jobs.start(PROJECT);
    const job = await finished(jobs);
    expect(job).toMatchObject({ status: "done", uploaded: 2, failed: 4, error: null });
    expect(job.failures[0]).toEqual({
      path: `assets/objects/${broken}`,
      message: expect.stringContaining("500 InternalError") as unknown,
    });
    expect(job.failures.slice(1).map((failure) => failure.path)).toEqual([
      "assets/index.jsonl",
      "records.jsonl",
      "line.json",
    ]);
    expect(job.failures[1]?.message).toContain("Not sent");
    expect(putOrder(fake).filter((key) => !key.startsWith("assets/objects/"))).toEqual([]);

    fake.hook = null;
    fake.requests.length = 0;
    jobs.start(PROJECT);
    const again = await finished(jobs);
    expect(again).toMatchObject({ status: "done", uploaded: 4, skipped: 2, failed: 0 });
    expect(putOrder(fake)).toEqual([
      `assets/objects/${broken}`,
      "assets/index.jsonl",
      "records.jsonl",
      "line.json",
    ]);
  });

  it("does not send line.json when records.jsonl failed: the replica keeps the older pair", async () => {
    const fake = await fakeS3();
    const project = projectFolder();
    const jobs = mirrors(fake, project.folder);
    jobs.start(PROJECT);
    expect((await finished(jobs)).failed).toBe(0);
    const before = replicaLogs(fake);

    // The project writes record r3 and moves line.json to it; then the PUT of records.jsonl fails.
    appendFileSync(join(project.dir, "records.jsonl"), '{"id":"r3","status":"done"}\n');
    moveLine(project, '{"tip":"r3","at":"r3"}\n');
    fake.requests.length = 0;
    fake.hook = (request) =>
      request.method === "PUT" && request.key.endsWith("/records.jsonl")
        ? { status: 500, body: errorXml("InternalError") }
        : undefined;
    jobs.start(PROJECT);
    const job = await finished(jobs);
    expect(job).toMatchObject({ status: "done", failed: 2, error: null });
    expect(job.failures.map((failure) => failure.path)).toEqual(["records.jsonl", "line.json"]);
    expect(job.failures[1]?.message).toContain(
      "Not sent, because records.jsonl could not be copied",
    );
    expect(putOrder(fake)).toEqual(["assets/index.jsonl", "records.jsonl"]);
    // The replica is the state after job 1: its line.json names only records it holds.
    expect(replicaLogs(fake)).toEqual(before);
  });

  it("does not send line.json when records.jsonl cannot be read: the replica keeps the older pair", async () => {
    const fake = await fakeS3();
    const project = projectFolder();
    const jobs = mirrors(fake, project.folder);
    jobs.start(PROJECT);
    expect((await finished(jobs)).failed).toBe(0);
    const before = replicaLogs(fake);

    // line.json moves on, and the records cannot be read (a directory stands where the log should be).
    rmSync(join(project.dir, "records.jsonl"));
    mkdirSync(join(project.dir, "records.jsonl"));
    moveLine(project, '{"tip":"r3","at":"r3"}\n');
    fake.requests.length = 0;
    jobs.start(PROJECT);
    const job = await finished(jobs);
    expect(job).toMatchObject({ status: "done", failed: 2, error: null });
    expect(job.failures.map((failure) => failure.path)).toEqual(["records.jsonl", "line.json"]);
    expect(job.failures[0]?.message).toBe("The local file could not be read (not a regular file).");
    expect(job.failures[1]?.message).toContain(
      "Not sent, because records.jsonl could not be copied",
    );
    expect(putOrder(fake)).toEqual(["assets/index.jsonl"]);
    expect(replicaLogs(fake)).toEqual(before);
  });

  it("does not send records.jsonl or line.json when the asset index failed", async () => {
    const fake = await fakeS3();
    const project = projectFolder();
    const jobs = mirrors(fake, project.folder);
    jobs.start(PROJECT);
    await finished(jobs);
    const before = replicaLogs(fake);

    // A new asset in the project's own order: the object, its index line, the record, then line.json.
    const name = writeObject(project, "a fourth object");
    appendFileSync(join(project.dir, "assets", "index.jsonl"), `${JSON.stringify({ id: name })}\n`);
    appendFileSync(join(project.dir, "records.jsonl"), `{"id":"r3","asset":"${name}"}\n`);
    moveLine(project, '{"tip":"r3","at":"r3"}\n');
    fake.requests.length = 0;
    fake.hook = (request) =>
      request.method === "PUT" && request.key.endsWith("/assets/index.jsonl")
        ? { status: 500, body: errorXml("InternalError") }
        : undefined;
    jobs.start(PROJECT);
    const job = await finished(jobs);
    expect(job).toMatchObject({ status: "done", uploaded: 1, skipped: 3, failed: 3 });
    expect(job.failures.map((failure) => failure.path)).toEqual([
      "assets/index.jsonl",
      "records.jsonl",
      "line.json",
    ]);
    expect(job.failures[1]?.message).toContain(
      "Not sent, because assets/index.jsonl could not be copied",
    );
    expect(putOrder(fake)).toEqual([`assets/objects/${name}`, "assets/index.jsonl"]);
    // The new object is there, but no log names it yet: the logs are those of job 1.
    expect(fake.object(`${PROJECT}/assets/objects/${name}`)).toBeDefined();
    expect(replicaLogs(fake)).toEqual(before);

    // The next run brings the logs up to date.
    fake.hook = null;
    jobs.start(PROJECT);
    expect(await finished(jobs)).toMatchObject({ failed: 0 });
    expect(replicaLogs(fake)).toEqual(localLogs(project));
  });

  it("lists an object too large for one request without asking for it, and still sends the logs", async () => {
    const fake = await fakeS3();
    const project = projectFolder(["small one", "x".repeat(2_000), "small two"]);
    const large = project.objects.find(
      (name) => readFileSync(join(project.dir, "assets", "objects", name)).byteLength === 2_000,
    );
    const jobs = mirrors(fake, project.folder, { maxObjectBytes: 1_000 });
    jobs.start(PROJECT);
    const job = await finished(jobs);
    expect(job).toMatchObject({ status: "done", total: 6, uploaded: 5, failed: 1, error: null });
    expect(job.failures).toEqual([
      {
        path: `assets/objects/${large ?? ""}`,
        message: expect.stringContaining("more than one request can send (1000 bytes)") as unknown,
      },
    ]);
    expect(fake.requests.some((request) => request.key.endsWith(large ?? "-"))).toBe(false);
    expect(putOrder(fake).slice(-3)).toEqual(["assets/index.jsonl", "records.jsonl", "line.json"]);
    expect(replicaLogs(fake)).toEqual(localLogs(project));
  });

  it(`stops as a whole after ${String(STOP_AFTER_FAILURES)} refusals in a row instead of asking for every file`, async () => {
    const fake = await fakeS3();
    const project = projectFolder(
      Array.from({ length: 60 }, (_, index) => `object ${String(index)}`),
    );
    fake.hook = () => ({ status: 403, body: errorXml("AccessDenied", TEST_KEYS.secretAccessKey) });
    const jobs = mirrors(fake, project.folder);
    jobs.start(PROJECT);
    const job = await finished(jobs);
    expect(job.status).toBe("failed");
    expect(job.total).toBe(63);
    expect(job.error).toContain(`Stopped after ${String(STOP_AFTER_FAILURES)} files in a row`);
    // HEAD answers carry no body, so no code; the settings are named, not the references they hold.
    expect(job.error).toContain("refused the request (403)");
    expect(job.error).toContain("`accessKeyEnv`");
    expect(job.failed).toBeGreaterThanOrEqual(STOP_AFTER_FAILURES);
    expect(job.failures.length).toBeLessThanOrEqual(20);
    expect(fake.requests.length).toBeLessThanOrEqual(STOP_AFTER_FAILURES + 4);
    expect(fake.of("PUT")).toHaveLength(0);
  });

  it("keeps the size of records.jsonl it saw at the start when a record is appended during the copy", async () => {
    const fake = await fakeS3();
    const project = projectFolder();
    const original = readFileSync(join(project.dir, "records.jsonl"));
    let appended = false;
    fake.hook = (request) => {
      if (!appended && request.method === "HEAD") {
        appended = true;
        appendFileSync(join(project.dir, "records.jsonl"), '{"id":"r3","status":"running"}\n');
      }
      return undefined;
    };
    const jobs = mirrors(fake, project.folder);
    jobs.start(PROJECT);
    await finished(jobs);
    expect(appended).toBe(true);
    expect(fake.object(`${PROJECT}/records.jsonl`)?.equals(original)).toBe(true);
    expect(readFileSync(join(project.dir, "records.jsonl")).byteLength).toBeGreaterThan(
      original.byteLength,
    );
  });

  it("answers the running job when started again", async () => {
    const fake = await fakeS3();
    const project = projectFolder();
    fake.hook = (request) =>
      request.method === "HEAD"
        ? { status: 404, delayMs: 50, body: errorXml("NoSuchKey") }
        : undefined;
    const jobs = mirrors(fake, project.folder);
    const first = jobs.start(PROJECT);
    const second = jobs.start(PROJECT);
    expect(second.started_at).toBe(first.started_at);
    expect(second.status).toBe("running");
    const job = await finished(jobs);
    expect(job.uploaded).toBe(6);
    expect(fake.of("PUT")).toHaveLength(6);
    expect(fake.of("HEAD")).toHaveLength(3);
  });

  it("stops and forgets the job of a project being removed", async () => {
    const fake = await fakeS3();
    const project = projectFolder();
    fake.hook = () => "hang";
    const jobs = mirrors(fake, project.folder);
    jobs.start(PROJECT);
    while (fake.requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    const startedAt = Date.now();
    const ended = await jobs.stop(PROJECT, 2000);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(ended).toMatchObject({
      status: "failed",
      error: "The project was removed, so the copy stopped.",
      failed: 0,
    });
    expect(jobs.job(PROJECT)).toBeNull();
    expect(await jobs.stop(PROJECT)).toBeNull();
  });

  it("stops every job when disposed, and starts none after", async () => {
    const fake = await fakeS3();
    const project = projectFolder();
    fake.hook = () => "hang";
    const jobs = mirrors(fake, project.folder);
    jobs.start(PROJECT);
    while (fake.requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    await jobs.dispose(2000);
    expect(jobs.job(PROJECT)).toMatchObject({
      status: "failed",
      error: "The storage service stopped, so the copy stopped.",
    });
    jobs.start(PROJECT);
    expect((await finished(jobs)).status).toBe("failed");
  });

  it("fails at once without keys or with unusable settings, before any request", async () => {
    const fake = await fakeS3();
    const project = projectFolder();
    const keyless = mirrors(fake, project.folder, {
      credentials: () =>
        Promise.reject(new S3Error("credentials", "No key is stored for CS_TEST_S3_ACCESS_KEY.")),
    });
    keyless.start(PROJECT);
    expect(await finished(keyless)).toMatchObject({
      status: "failed",
      error: "No key is stored for CS_TEST_S3_ACCESS_KEY.",
      failed: 0,
    });
    const misconfigured = mirrors(fake, project.folder, {
      config: { endpoint: "http://s3.example.test" },
    });
    misconfigured.start(PROJECT);
    expect((await finished(misconfigured)).error).toContain("must be an https address");
    expect(fake.requests).toHaveLength(0);
  });

  it("counts a file whose name cannot be a key and copies the rest", async () => {
    const fake = await fakeS3();
    const project = projectFolder();
    writeFileSync(join(project.dir, "odd\\name.txt"), "a backslash in the name");
    const jobs = mirrors(fake, project.folder);
    jobs.start(PROJECT);
    const job = await finished(jobs);
    expect(job).toMatchObject({ status: "done", total: 7, uploaded: 6, failed: 1 });
    expect(job.failures[0]?.path).toBe("odd\\name.txt");
  });

  it("refuses an unknown project", () => {
    const jobs = new Mirrors({
      folderOf: () => {
        throw new ProjectError("unknown_project", "There is no project x.");
      },
      client: () => {
        throw new Error("not reached");
      },
    });
    let thrown: unknown;
    try {
      jobs.start(brandString<ProjectId>("x"));
    } catch (error) {
      thrown = error;
    }
    expect(asError(thrown, ProjectError).code).toBe("unknown_project");
    expect(jobs.list()).toEqual([]);
  });
});
