/**
 * The copy job: a project's `.comfy-studio/` directory to the bucket, under `<prefix>/<project id>/<path>`, as a
 * replica. Stage plan: `docs/PLAN_2-8.md` ("3. S3 복제").
 *
 * What is sent: every regular file of the directory except the thumbnails (`assets/thumbs/`, made again on demand), the
 * files being written (`*.partial`, `*.tmp`) and lock files. Symbolic links are not followed. Nothing local is ever
 * written, moved or deleted, and the job never deletes a remote object.
 *
 * - Objects (`assets/objects/<sha256>`) are named by their content: one that the bucket holds with the same size is
 *   skipped, else it is sent with its name as the payload hash, so the service checks the bytes.
 * - Every other file is sent each time, and only as much of it as the job saw when it began: a log (`*.jsonl`, append
 *   only) up to the end of its last whole line, any other file as its bytes read then (small ones) or its first bytes.
 *
 * What the job relies on about the folder's layout. These facts belong to `@cs/project`'s record store
 * (`record-store.ts`: `records.jsonl`, `line.json`) and `@cs/asset`'s store (`store.ts`, `thumbs.ts`: `assets/`); a
 * change to how those write their files touches this module too.
 * - `records.jsonl` and `assets/index.jsonl` are append-only, one whole JSON line per append; nothing rewrites them.
 * - `line.json` is replaced whole by a rename (`line.json.tmp` → `line.json`), never written in place.
 * - An object `assets/objects/<sha256>` is complete under its name (it is renamed there from a `.partial` file) and is
 *   written before the index line that lists it and the record that names it; an object is never changed.
 * - `assets/thumbs/` holds previews made again on demand, and `*.partial`, `*.tmp` are files being written: neither is
 *   content of the project.
 *
 * Consistency of a replica. The project layer writes in this order: an object, then its line in `assets/index.jsonl`,
 * then the record that names it in `records.jsonl`, then `line.json`. The job takes its snapshot in the opposite
 * order (`line.json`, `records.jsonl`, the other logs, then the objects), so each later snapshot holds everything an
 * earlier one names, and sends in the writing order: the objects first, then the logs and `line.json` last, one after
 * another. The logs form a chain, `assets/index.jsonl` → `records.jsonl` → `line.json`: once one of them was not sent,
 * none of the later ones is sent (they are counted as failed with the reason), and when an object could not be sent,
 * none of them is. So the replica is always some state the folder was in: its logs never name an object or a record it
 * lacks. The one exception to "a failed object holds the logs back" is an object larger than one request can send
 * ({@link STORAGE_LIMITS.maxObjectBytes}): it could never be sent, so it is listed as a failure in every job and the
 * logs go on; such a replica lacks that one file.
 *
 * A job stops as a whole only for its settings or keys, or when {@link STOP_AFTER_FAILURES} files in a row failed with
 * no success between them (an endpoint that refuses or does not answer is not asked thousands of times); otherwise
 * failed files are counted and listed and the job ends `done`.
 *
 * Files are opened without following a symbolic link in their last part (`O_NOFOLLOW`), so a file swapped for a link
 * after the walk is not followed; a link in place of a directory between the walk and the open is not guarded.
 *
 * @module @cs/storage/mirror
 */
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectId } from "@cs/project/types";
import { PROJECT_DIR } from "@cs/project/folder";
import { READ_NO_FOLLOW, S3Error, type S3Client } from "./s3.ts";
import { STORAGE_LIMITS, type MirrorJob } from "./types.ts";

/** How many files in a row may fail, with no success between them, before the job stops as a whole. */
export const STOP_AFTER_FAILURES = 8;
/** The most bytes of a file other than a log that the snapshot reads into memory; larger ones are streamed. */
const SNAPSHOT_LIMIT_BYTES = 1024 * 1024;
/** Bytes read per step when the end of a log's last whole line is looked for. */
const TAIL_STEP_BYTES = 64 * 1024;
/** How long stopping a job waits for its requests to end, in milliseconds. */
export const STOP_WAIT_MS = 5_000;
/** An object's path under `.comfy-studio`. */
const OBJECT_PATH = /^assets\/objects\/([0-9a-f]{64})$/;

/** One file of a job. */
export interface PlannedFile {
  /** The path under `.comfy-studio`, `/`-separated. */
  path: string;
  absolute: string;
  /** The bytes to send: the size at walk time, cut to the last whole line for a log. */
  size: number;
  /** An object of `assets/objects/`, named by the SHA-256 of its bytes. */
  immutable: boolean;
  /** The SHA-256 of an object (its name); null for the other files. */
  sha256: string | null;
  /** The bytes of a small file other than a log, read when the job began. */
  bytes?: Uint8Array;
  /**
   * Set when the file is there but its snapshot could not be taken (the error's code, such as `EACCES`): the file is
   * not sent and counts as failed, so a log after it in the chain is not sent either.
   */
  unreadable?: string;
}

/** The logs every project has, in the order their snapshots are taken: the last written first. */
const CHAIN_SNAPSHOT_ORDER = ["line.json", "records.jsonl", "assets/index.jsonl"] as const;

/**
 * @param error - what a file system call threw.
 * @returns whether the file or directory is not there (any more).
 */
function isGone(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * @param error - what a file system call threw.
 * @returns its code, or a word for an error without one.
 */
function codeOf(error: unknown): string {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : "unreadable";
}

/**
 * @param path - a path under `.comfy-studio`.
 * @returns whether the file is not part of a replica: a thumbnail, a file being written, a lock file.
 */
function excluded(path: string): boolean {
  const name = path.split("/").at(-1) ?? "";
  return (
    path === "assets/thumbs" ||
    path.startsWith("assets/thumbs/") ||
    name.endsWith(".partial") ||
    name.includes(".partial.") ||
    name.endsWith(".tmp") ||
    name.endsWith(".lock")
  );
}

/**
 * @param path - a mutable file's path.
 * @returns its place in the sending order: the other files, the logs, `records.jsonl`, and `line.json` last.
 */
function rank(path: string): number {
  if (path === "line.json") return 3;
  if (path === "records.jsonl") return 2;
  if (path.endsWith(".jsonl")) return 1;
  return 0;
}

/**
 * @param dir - the `.comfy-studio` directory.
 * @returns every regular file under it that belongs to a replica, as path → absolute path and size; symbolic links
 *   are not followed, and what went away since it was listed is left out.
 * @throws the file system's error for a directory or file that is there and cannot be read: a listing that silently
 *   lacked a folder of objects would let the logs go to a replica without them.
 */
async function walk(dir: string): Promise<Map<string, { absolute: string; size: number }>> {
  const found = new Map<string, { absolute: string; size: number }>();
  const visit = async (relative: string): Promise<void> => {
    const absolute = relative === "" ? dir : join(dir, relative);
    let entries;
    try {
      entries = await readdir(absolute, { withFileTypes: true });
    } catch (error) {
      if (isGone(error) && relative !== "") return;
      throw error;
    }
    for (const entry of entries) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (excluded(path)) continue;
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) {
        try {
          const info = await lstat(join(dir, path));
          if (info.isFile()) found.set(path, { absolute: join(dir, path), size: info.size });
        } catch (error) {
          // Gone since the listing: not part of this copy.
          if (!isGone(error)) throw error;
        }
      }
    }
  };
  await visit("");
  return found;
}

/**
 * @param path - a log file.
 * @param size - its size when looked at.
 * @returns the length of its whole lines within the first `size` bytes: up to and with the last `\n`, 0 when none.
 */
async function wholeLines(path: string, size: number): Promise<number> {
  if (size === 0) return 0;
  const file = await open(path, READ_NO_FOLLOW);
  try {
    const buffer = Buffer.allocUnsafe(TAIL_STEP_BYTES);
    let end = size;
    while (end > 0) {
      const start = Math.max(0, end - TAIL_STEP_BYTES);
      const { bytesRead } = await file.read(buffer, 0, end - start, start);
      const at = buffer.subarray(0, bytesRead).lastIndexOf(0x0a);
      if (at !== -1) return start + at + 1;
      end = start;
    }
    return 0;
  } finally {
    await file.close();
  }
}

/**
 * The files of a project's replica, in the order they are sent, with the snapshot of each mutable file taken in the
 * order the module comment gives.
 * @param projectFolder - the project folder (the one that holds `.comfy-studio`).
 * @param observe - told after the snapshot of each of the project's logs was taken; for tests, which change the
 *   folder between two snapshots the way a running project does.
 * @returns the objects first (by path), then the other files by {@link rank}.
 * @throws Error when the folder has no `.comfy-studio` directory, and the file system's error for a directory that is
 *   there and cannot be listed.
 */
export async function planFiles(
  projectFolder: string,
  observe?: (path: string) => void,
): Promise<PlannedFile[]> {
  const dir = join(projectFolder, PROJECT_DIR);
  const info = await lstat(dir);
  if (!info.isDirectory()) throw new Error("The project folder has no .comfy-studio directory.");

  /**
   * @param path - a mutable file's path under `.comfy-studio`.
   * @returns its snapshot; null when the file is not there; an `unreadable` entry when it is there and cannot be read.
   */
  const snapshot = async (path: string): Promise<PlannedFile | null> => {
    const absolute = join(dir, ...path.split("/"));
    const plain = { path, absolute, immutable: false, sha256: null };
    try {
      const now = await lstat(absolute);
      if (!now.isFile()) return { ...plain, size: 0, unreadable: "not a regular file" };
      if (path.endsWith(".jsonl")) return { ...plain, size: await wholeLines(absolute, now.size) };
      if (now.size > SNAPSHOT_LIMIT_BYTES) return { ...plain, size: now.size };
      const handle = await open(absolute, READ_NO_FOLLOW);
      try {
        const bytes = await handle.readFile();
        return { ...plain, size: bytes.byteLength, bytes };
      } finally {
        await handle.close();
      }
    } catch (error) {
      // Gone (a temporary file renamed away, a log the project does not have yet): not part of this copy.
      if (isGone(error)) return null;
      return { ...plain, size: 0, unreadable: codeOf(error) };
    }
  };

  // The logs every project has, by their paths and not from a listing taken earlier, from the last written to the
  // first written: a log that appears while the snapshots are taken (the index, with the project's first asset) is
  // still found when a record that names its content is in the snapshot of the records.
  const others: PlannedFile[] = [];
  const chain = new Set<string>(CHAIN_SNAPSHOT_ORDER);
  for (const path of CHAIN_SNAPSHOT_ORDER) {
    const taken = await snapshot(path);
    if (taken !== null) others.push(taken);
    observe?.(path);
  }

  // Everything else after the logs, so that every object the logs name is in the list.
  const listed = await walk(dir);
  const objects: PlannedFile[] = [];
  const rest: string[] = [];
  for (const [path, { absolute, size }] of listed) {
    const match = OBJECT_PATH.exec(path);
    if (match?.[1] !== undefined)
      objects.push({ path, absolute, size, immutable: true, sha256: match[1] });
    else if (!chain.has(path)) rest.push(path);
  }
  for (const path of rest.toSorted()) {
    const taken = await snapshot(path);
    if (taken !== null) others.push(taken);
  }
  objects.sort((a, b) => (a.path < b.path ? -1 : 1));
  others.sort((a, b) => rank(a.path) - rank(b.path) || (a.path < b.path ? -1 : 1));
  return [...objects, ...others];
}

/** What the jobs need from their host. */
export interface MirrorDeps {
  /** @returns the folder of a project; throws `ProjectError` `unknown_project`. */
  folderOf(project: ProjectId): string;
  /**
   * @returns the client of the configured bucket; throws {@link S3Error} `config` for settings that cannot address
   *   one. Called once per job.
   */
  client(): S3Client;
  /** The largest file one request may send; {@link STORAGE_LIMITS.maxObjectBytes} by default. */
  maxObjectBytes?: number;
  /** Told about a job that ended in a way no message explains. */
  onInternalError?: (error: unknown) => void;
}

/** One job in memory. */
interface Running {
  job: MirrorJob;
  controller: AbortController;
  /** Settles when the job has ended; never rejects. */
  done: Promise<void>;
  /** Why the job was stopped from outside, when it was. */
  stopReason: string | null;
}

/**
 * @param error - what a file's requests threw.
 * @returns a sentence without secrets.
 */
function messageOf(error: unknown): string {
  if (error instanceof S3Error) return error.message;
  const code =
    error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : null;
  return code !== null && /^E[A-Z]+$/.test(code)
    ? `The local file could not be read (${code}).`
    : "The file could not be copied.";
}

/** The copy jobs: one per project at a time, the last one of each project kept in memory. */
export class Mirrors {
  private readonly jobs = new Map<ProjectId, Running>();
  private readonly deps: MirrorDeps;
  private disposed = false;

  constructor(deps: MirrorDeps) {
    this.deps = deps;
  }

  /**
   * Start copying a project, or answer the job that is copying it.
   * @param project - the project.
   * @returns the job as it is now.
   * @throws ProjectError `unknown_project`.
   */
  start(project: ProjectId): MirrorJob {
    const current = this.jobs.get(project);
    if (current !== undefined && current.job.status === "running")
      return structuredClone(current.job);
    const folder = this.deps.folderOf(project);
    const job: MirrorJob = {
      project,
      status: "running",
      started_at: new Date().toISOString(),
      finished_at: null,
      total: 0,
      uploaded: 0,
      skipped: 0,
      failed: 0,
      bytes: 0,
      failures: [],
      error: null,
    };
    const running: Running = {
      job,
      controller: new AbortController(),
      done: Promise.resolve(),
      stopReason: null,
    };
    if (this.disposed) {
      running.stopReason = "The storage service is shutting down.";
      running.controller.abort();
    }
    running.done = this.run(running, folder).catch((error: unknown) => {
      this.end(running, "failed", "The copy stopped unexpectedly.");
      this.deps.onInternalError?.(error);
    });
    this.jobs.set(project, running);
    return structuredClone(job);
  }

  /**
   * @param project - a project.
   * @returns its running or last job, or null when it had none since the service started.
   */
  job(project: ProjectId): MirrorJob | null {
    const running = this.jobs.get(project);
    return running === undefined ? null : structuredClone(running.job);
  }

  /** @returns the running or last job of each project. */
  list(): MirrorJob[] {
    return [...this.jobs.values()].map((running) => structuredClone(running.job));
  }

  /**
   * Stop a project's job, wait for it a little, and forget it: the project is being removed.
   * @param project - the project.
   * @param waitMs - how long to wait for the job's requests to end.
   * @returns the job as it ended, or null when it had none.
   */
  async stop(project: ProjectId, waitMs = STOP_WAIT_MS): Promise<MirrorJob | null> {
    const running = this.jobs.get(project);
    if (running === undefined) return null;
    if (running.job.status === "running") {
      running.stopReason = "The project was removed, so the copy stopped.";
      running.controller.abort();
      await settleWithin(running.done, waitMs);
    }
    this.jobs.delete(project);
    return structuredClone(running.job);
  }

  /**
   * Stop every job; no job starts after it.
   * @param waitMs - how long to wait for their requests to end.
   */
  async dispose(waitMs = STOP_WAIT_MS): Promise<void> {
    this.disposed = true;
    const pending: Promise<void>[] = [];
    for (const running of this.jobs.values()) {
      if (running.job.status !== "running") continue;
      running.stopReason = "The storage service stopped, so the copy stopped.";
      running.controller.abort();
      pending.push(running.done);
    }
    await settleWithin(
      Promise.all(pending).then(() => undefined),
      waitMs,
    );
  }

  /**
   * End a job once.
   * @param running - the job.
   * @param status - how it ended.
   * @param error - why it stopped as a whole, or null.
   */
  private end(running: Running, status: "done" | "failed", error: string | null): void {
    if (running.job.status !== "running") return;
    running.job.status = status;
    running.job.error = error;
    running.job.finished_at = new Date().toISOString();
  }

  /**
   * @param running - the job.
   * @param path - the failed file.
   * @param message - why, without secrets.
   */
  private fail(running: Running, path: string, message: string): void {
    running.job.failed += 1;
    if (running.job.failures.length < STORAGE_LIMITS.failuresListed)
      running.job.failures.push({ path, message });
  }

  /**
   * Run a job to its end.
   * @param running - the job.
   * @param folder - the project folder.
   */
  private async run(running: Running, folder: string): Promise<void> {
    const { job, controller } = running;
    const signal = controller.signal;
    const stopped = (): boolean => {
      if (!signal.aborted) return false;
      this.end(running, "failed", running.stopReason ?? "The copy was stopped.");
      return true;
    };
    if (stopped()) return;
    let s3: S3Client;
    try {
      s3 = this.deps.client();
    } catch (error) {
      this.end(running, "failed", messageOf(error));
      return;
    }
    let files: PlannedFile[];
    try {
      files = await planFiles(folder);
    } catch (error) {
      this.end(running, "failed", `The project's files could not be listed: ${messageOf(error)}`);
      return;
    }
    job.total = files.length;
    if (stopped()) return;

    const keyOf = (file: PlannedFile): string => `${job.project}/${file.path}`;
    let inARow = 0;
    /** Set when the job stops as a whole; the workers take no further file. */
    let fatal: string | null = null;
    const outcome = (file: PlannedFile, error: unknown): void => {
      if (error === null) {
        inARow = 0;
        return;
      }
      // A request stopped by the job's own stop is not a failure of its file.
      if (error instanceof S3Error && error.kind === "aborted") return;
      // Missing keys or unusable settings are the job's failure, not one of its files'.
      if (error instanceof S3Error && (error.kind === "config" || error.kind === "credentials")) {
        fatal ??= error.message;
        controller.abort();
        return;
      }
      this.fail(running, file.path, messageOf(error));
      if (++inARow >= STOP_AFTER_FAILURES) {
        fatal ??=
          `Stopped after ${String(STOP_AFTER_FAILURES)} files in a row could not be copied; the last said: ` +
          messageOf(error);
      }
      if (fatal !== null) controller.abort();
    };

    const sendObject = async (file: PlannedFile): Promise<void> => {
      const key = keyOf(file);
      const there = await s3.head(key, { signal });
      if (there !== null && there.size === file.size) {
        job.skipped += 1;
        return;
      }
      await s3.putFile(key, file.absolute, {
        size: file.size,
        sha256: file.sha256 ?? undefined,
        signal,
      });
      job.uploaded += 1;
      job.bytes += file.size;
    };
    const sendOther = async (file: PlannedFile): Promise<void> => {
      const key = keyOf(file);
      if (file.bytes !== undefined) await s3.putBytes(key, file.bytes, { signal });
      else await s3.putFile(key, file.absolute, { size: file.size, signal });
      job.uploaded += 1;
      job.bytes += file.size;
    };

    const maxBytes = this.deps.maxObjectBytes ?? STORAGE_LIMITS.maxObjectBytes;
    /** A file one request cannot send: listed, and no request is made for it. */
    const tooLarge = (file: PlannedFile): boolean => {
      if (file.size <= maxBytes) return false;
      this.fail(
        running,
        file.path,
        `This file is ${String(file.size)} bytes, more than one request can send (${sizeText(maxBytes)}), so it is ` +
          "not copied." +
          (file.immutable ? " It does not hold the logs back." : ""),
      );
      return true;
    };

    // The objects, `parallel` at a time.
    const objects = files.filter((file) => file.immutable);
    /** Objects that could not be sent and could be on a later run: they hold the logs back. */
    let objectsFailed = 0;
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        if (fatal !== null || signal.aborted) return;
        const file = objects[next];
        next += 1;
        if (file === undefined) return;
        // Not part of the streak either: it says nothing about the endpoint.
        if (tooLarge(file)) continue;
        try {
          await sendObject(file);
          outcome(file, null);
        } catch (error) {
          if (!(error instanceof S3Error && error.kind === "aborted")) objectsFailed += 1;
          outcome(file, error);
        }
      }
    };
    await Promise.all(Array.from({ length: STORAGE_LIMITS.parallel }, () => worker()));

    // The other files, one after another in their order. The logs are a chain: each is sent only when every object
    // and every log before it is in the bucket.
    const others = files.filter((file) => !file.immutable);
    let blocker: string | null =
      objectsFailed === 0
        ? null
        : `${String(objectsFailed)} object${objectsFailed === 1 ? "" : "s"} could not be copied: the replica's logs ` +
          "would name files it lacks";
    for (const file of others) {
      if (fatal !== null || signal.aborted) break;
      const inChain = rank(file.path) > 0;
      if (blocker !== null) {
        this.fail(running, file.path, `Not sent, because ${blocker}. Copy again to retry.`);
        continue;
      }
      const held = `${file.path} could not be copied: the later logs would name what the replica's ${file.path} lacks`;
      if (file.unreadable !== undefined) {
        this.fail(running, file.path, `The local file could not be read (${file.unreadable}).`);
        if (inChain) blocker = held;
        continue;
      }
      if (tooLarge(file)) {
        if (inChain) blocker = held;
        continue;
      }
      try {
        await sendOther(file);
        outcome(file, null);
      } catch (error) {
        if (inChain && !(error instanceof S3Error && error.kind === "aborted")) blocker = held;
        outcome(file, error);
      }
    }

    if (fatal !== null) this.end(running, "failed", fatal);
    else if (!stopped()) this.end(running, "done", null);
  }
}

/**
 * @param bytes - a byte count.
 * @returns it in GiB, MiB or bytes, with the exact count.
 */
function sizeText(bytes: number): string {
  const gib = 1024 * 1024 * 1024;
  const mib = 1024 * 1024;
  if (bytes >= gib && bytes % gib === 0)
    return `${String(bytes / gib)} GiB, ${String(bytes)} bytes`;
  if (bytes >= mib && bytes % mib === 0)
    return `${String(bytes / mib)} MiB, ${String(bytes)} bytes`;
  return `${String(bytes)} bytes`;
}

/**
 * @param promise - a promise that never rejects.
 * @param ms - the most milliseconds to wait.
 */
async function settleWithin(promise: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
