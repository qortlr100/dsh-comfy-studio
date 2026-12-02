/**
 * The executor of one render on the worker: create the job, upload its files, start it, poll it until it ends, check
 * and download its outputs into the scratch directory. It knows nothing of projects; `operations.ts` gives it the files
 * and imports what it returns. The design is `docs/archive/PLAN_2-7.md` ("흐름").
 *
 * Lifetime. Once the worker made a job, the job is deleted on the worker when the render ends, on every path: success,
 * a failure of the render, a stop, or an error of ours. The deletion is best effort: it never throws, never replaces the
 * error the render ended with, and each of its calls is bounded by `cleanupMs`, without the caller's signal (which may
 * be aborted by then). When the caller's signal aborts, the job is cancelled first, then deleted, and the render ends
 * with a plain `Error` (the runner records a stop for an error thrown after an abort). Creating the job does not listen
 * to the signal: a job the worker made while we stopped listening would be left behind, so creation runs to its answer
 * (within the control limit) and the stop is honoured right after it.
 *
 * Limits while the job runs. Every job read that reports a frame range is checked against the frame limits (the range
 * of a `.blend` file is known only then); a job that stays `created` or `queued` for `queueMs`, or still runs
 * `runGraceMs` past its own time limit, is given up. Each of these cancels and deletes the job. A download that fails
 * for a transient reason is tried again for `unreachableMs`, so that a short network fault does not lose a finished
 * render.
 *
 * Every timer is the injected {@link Timers}' and every one is cleared; a download that does not finish leaves no file.
 * No message names the worker's address.
 *
 * @module @cs/blender/render
 */
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { OperationFailure, ProjectError } from "@cs/project";
import {
  duration,
  LocalFileError,
  REAL_TIMERS,
  WorkerError,
  type Timers,
  type WorkerClient,
} from "./client.ts";
import {
  BLENDER_LIMITS,
  BLENDER_TIMING,
  WORKER_OUTPUT_NAMES,
  type RenderOutput,
  type WorkerJob,
  type WorkerJobRequest,
} from "./types.ts";

/** The timing of one render; each defaults to its {@link BLENDER_TIMING} value. */
export interface RenderTiming {
  /** Milliseconds between two status reads. */
  pollMs: number;
  /** Milliseconds the worker may stay unreachable in a row while the job runs, or while one output downloads. */
  unreachableMs: number;
  /** Milliseconds between two tries of a download. */
  retryMs: number;
  /** Milliseconds a running job may go past its own time limit. */
  runGraceMs: number;
  /** Milliseconds a job may stay created or queued. */
  queueMs: number;
  /** Milliseconds each cleanup call may take. */
  cleanupMs: number;
}

/** One file to upload. */
export interface RenderFile {
  /** The name it is uploaded under, as the job request declares it. */
  upload: string;
  /** The local file; only read. */
  path: string;
  size: number;
}

/** What one render needs. */
export interface RenderInput {
  worker: WorkerClient;
  /** The job request; `files` names exactly the `upload` names of {@link RenderInput.files}. */
  request: WorkerJobRequest;
  files: RenderFile[];
  /** Stops the render: the job is cancelled and deleted. */
  signal: AbortSignal;
  /** Where the outputs are downloaded to. */
  scratchDir: string;
  timing?: Partial<RenderTiming>;
  timers?: Timers;
  /** A clock in milliseconds, for the tolerances and the deadlines; `performance.now` by default. */
  now?: () => number;
  /** Told the job's ID once the worker made it. */
  onJob?: (id: string) => void;
  /** Told once all files are uploaded and the worker has started the job. */
  onStarted?: (id: string) => void;
  /** Told each state read while the job runs. */
  onStatus?: (job: WorkerJob) => void;
  /** Told what went wrong behind the render's own outcome (a failed cleanup call, a local error's details). */
  onWarning?: (message: string) => void;
}

/** What resuming a render that an earlier process started needs. */
export interface ResumeRenderInput {
  worker: WorkerClient;
  /** The worker job ID saved before the restart. */
  job: string;
  /** ISO-8601 UTC timestamp saved when the job started on the worker. */
  startedAt: string;
  /** Render settings of the record (`toWorker(normalize(...))`), for frame/output checks and deadlines. */
  settings: WorkerJobRequest["settings"];
  /** Stops the resumed render: the job is cancelled and deleted on the worker. */
  signal: AbortSignal;
  /** Where the outputs are downloaded to. */
  scratchDir: string;
  timing?: Partial<RenderTiming>;
  timers?: Timers;
  /** A clock in milliseconds, for the tolerances and the deadlines; `performance.now` by default. */
  now?: () => number;
  /** Wall clock in milliseconds (`Date.now` by default), used with `startedAt` to keep pre-restart elapsed time. */
  wallNow?: () => number;
  /** Told each state read while the job runs. */
  onStatus?: (job: WorkerJob) => void;
  /** Told what went wrong behind the render's own outcome. */
  onWarning?: (message: string) => void;
}

/** One downloaded output. */
export interface RenderedFile {
  /** The local file in the scratch directory. */
  path: string;
  size: number;
  /** The frame of a `png` output; null for the video. */
  frame: number | null;
}

/** What a render that finished returns. */
export interface RenderOutcome {
  job: string;
  /** The outputs: one video, or the frames in frame order. */
  files: RenderedFile[];
  /** The frames the worker said it rendered; null when it did not say. */
  frames: { start: number; end: number } | null;
  /** Seconds from the job's start to its end on the worker; null when it did not say. */
  seconds: number | null;
}

/** The failure codes of a render. */
export const RENDER_FAILURES = {
  /** The worker ran the job and it failed (a script error, no camera, a timeout of the worker). */
  failed: "render_failed",
  /** The worker restarted and lost the running or queued job. */
  interrupted: "render_interrupted",
  /** The job was cancelled on the worker by someone else. */
  cancelled: "render_cancelled",
  /** The job's frame range is longer than a render may be. */
  frames: "too_many_frames",
  /** The job ran far past its own time limit without the worker ending it. */
  overdue: "render_timeout",
  /** The job waited too long on the worker without starting. */
  queue: "queue_timeout",
  /** The worker could not be reached, or did not answer in time. */
  unreachable: "worker_unreachable",
  /** The worker no longer knows the job. */
  lost: "worker_lost",
  /** The worker refused a call or answered against the protocol. */
  worker: "worker_error",
  /** The worker's outputs are not what the render asked for. */
  output: "bad_output",
  /** A local file could not be read or written. */
  local: "local_file",
  /** The render's saved checkpoint could not be read after a restart. */
  cannotResume: "cannot_resume",
} as const;

/** The message of a render the caller's signal stopped. */
export const STOPPED_MESSAGE = "The render was stopped; its job was cancelled on the worker.";

/** The fixed message of a local failure that is not ours, by phase; the original goes to the warning hook. */
export const LOCAL_FAILURE_MESSAGES = {
  write: "The render's files could not be written on this machine.",
  import: "The render's outputs could not be imported into the project.",
} as const;

/** An errno code (`ENOSPC`). */
const ERRNO = /^E[A-Z0-9]{1,20}$/;

/**
 * Call a warning hook without letting it change the outcome.
 * @param warn - the hook.
 * @param message - the warning.
 */
function safely(warn: ((message: string) => void) | undefined, message: string): void {
  try {
    warn?.(message);
  } catch {
    // A logger that throws must not change the render's outcome.
  }
}

/**
 * Turn an error of a local step into a failure that holds no path.
 * @param phase - what the step did.
 * @param error - what it threw.
 * @param warn - told the original error.
 * @returns a failure or a refusal as it is (its message is ours); a {@link LocalFileError} as `local_file`; anything
 *   else as `local_file` with the phase's fixed message and the errno code only.
 */
export function localFailure(
  phase: keyof typeof LOCAL_FAILURE_MESSAGES,
  error: unknown,
  warn?: (message: string) => void,
): Error {
  if (error instanceof OperationFailure || error instanceof ProjectError) return error;
  if (error instanceof LocalFileError)
    return new OperationFailure(RENDER_FAILURES.local, error.message);
  const message = LOCAL_FAILURE_MESSAGES[phase];
  safely(warn, `${message} ${error instanceof Error ? error.message : String(error)}`);
  const code =
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    ERRNO.test(error.code)
      ? error.code
      : null;
  return new OperationFailure(
    RENDER_FAILURES.local,
    code === null ? message : `${message.slice(0, -1)} (${code}).`,
  );
}

/**
 * @param state - a job state.
 * @returns whether the job has ended.
 */
function terminal(state: WorkerJob["state"]): boolean {
  return state === "done" || state === "failed" || state === "cancelled";
}

/**
 * @param error - a failure of a call to the worker.
 * @returns whether it is waited out: no answer, no answer (or no bytes) in time, an answer that broke off, or a server
 *   error of the worker or a proxy.
 */
function transient(error: WorkerError): boolean {
  return (
    error.kind === "unreachable" ||
    error.kind === "timeout" ||
    (error.kind === "refused" && error.status >= 500)
  );
}

/**
 * @param error - what a step of the render threw.
 * @param warn - told the original of a local error.
 * @returns it as the render's failure: a worker error as an `OperationFailure` with the code of its kind; an
 *   `OperationFailure` as it is; a local error by {@link localFailure}.
 */
function asFailure(error: unknown, warn: ((message: string) => void) | undefined): Error {
  if (error instanceof WorkerError) {
    return new OperationFailure(
      error.kind === "unreachable" || error.kind === "timeout"
        ? RENDER_FAILURES.unreachable
        : RENDER_FAILURES.worker,
      error.message,
    );
  }
  return localFailure("write", error, warn);
}

/**
 * @param job - a job that ended `failed`.
 * @returns the render's failure: the worker's error and the end of its log; for a job the worker lost to its own
 *   restart, a sentence that says to start the render again.
 */
function failedRender(job: WorkerJob): OperationFailure {
  const tail = job.log === null ? "" : `\nThe end of the worker's log:\n${job.log}`;
  if (job.recoveryState === "interrupted") {
    return new OperationFailure(
      RENDER_FAILURES.interrupted,
      `The render worker restarted while this render was queued or running, so the render stopped. Start the render again.${tail}`,
    );
  }
  return new OperationFailure(
    RENDER_FAILURES.failed,
    `The render failed on the worker: ${job.error ?? "the worker gave no reason."}${tail}`,
  );
}

/**
 * Check the frame range a job read reports.
 * @param job - a job read.
 * @param settings - the job's settings.
 * @throws OperationFailure `too_many_frames` when the range is longer than a render may be.
 */
function checkFrames(job: WorkerJob, settings: WorkerJobRequest["settings"]): void {
  if (job.frameStart === null || job.frameEnd === null) return;
  const span = job.frameEnd - job.frameStart + 1;
  const png = settings.output === "png";
  const limit = png ? BLENDER_LIMITS.pngFrames : BLENDER_LIMITS.frames;
  if (span <= limit) return;
  const range = `${String(job.frameStart)}-${String(job.frameEnd)} (${String(span)} frames)`;
  const most = `a render has at most ${String(limit)} frames${png ? " as png (one image asset each)" : ""}`;
  throw new OperationFailure(
    RENDER_FAILURES.frames,
    settings.frameStart === undefined
      ? `The .blend file's own frame range is ${range}; ${most}, so the render was given up. Pass frame_start and ` +
          "frame_end to render a part of it."
      : `The render worker reports a frame range of ${range}, more than this render asked for; ${most}, so the ` +
          "render was given up.",
  );
}

/** One output the render downloads. */
interface Picked {
  name: string;
  size: number;
  frame: number | null;
}

/**
 * @param size - a listed size.
 * @returns whether the component takes an output of this size.
 */
function sizeFits(size: number): boolean {
  return Number.isSafeInteger(size) && size > 0 && size <= BLENDER_LIMITS.outputBytes;
}

/**
 * @param message - what is wrong with the outputs.
 * @returns the render's failure.
 */
function bad(message: string): OperationFailure {
  return new OperationFailure(RENDER_FAILURES.output, message);
}

/**
 * Choose the outputs to download from a finished job's list. Only names of the protocol count; anything else listed is
 * ignored and never fetched.
 * @param job - the finished job.
 * @param output - what the render asked for.
 * @returns `output.mp4` for a video; the `frame_<n>.png` files in frame order for images.
 * @throws OperationFailure `bad_output` when the list does not hold what the render asked for, holds more frames than
 *   `BLENDER_LIMITS.pngFrames`, or lists a size outside 1 byte to `BLENDER_LIMITS.outputBytes`.
 */
export function pickOutputs(job: WorkerJob, output: RenderOutput): Picked[] {
  if (output === "mp4") {
    const videos = job.outputs.filter((entry) => WORKER_OUTPUT_NAMES.video.test(entry.name));
    const [video, ...more] = videos;
    if (video === undefined) throw bad("The render finished, but the worker listed no output.mp4.");
    if (more.length > 0) throw bad("The worker listed output.mp4 more than once.");
    if (!sizeFits(video.size)) {
      throw bad(
        "The worker listed output.mp4 with a size outside 1 byte to 2 GiB, so it was not fetched.",
      );
    }
    return [{ name: video.name, size: video.size, frame: null }];
  }
  const seen = new Set<string>();
  const frames: Picked[] = [];
  for (const entry of job.outputs) {
    const match = WORKER_OUTPUT_NAMES.frame.exec(entry.name);
    if (match === null || seen.has(entry.name)) continue;
    seen.add(entry.name);
    if (!sizeFits(entry.size)) {
      throw bad(
        "The worker listed a frame with a size outside 1 byte to 2 GiB, so no frame was fetched.",
      );
    }
    frames.push({ name: entry.name, size: entry.size, frame: Number(match[1]) });
  }
  if (frames.length === 0) throw bad("The render finished, but the worker listed no frame image.");
  if (frames.length > BLENDER_LIMITS.pngFrames) {
    throw bad(
      `The worker listed ${String(frames.length)} frame images; a png render keeps at most ${String(BLENDER_LIMITS.pngFrames)}.`,
    );
  }
  return frames.toSorted(
    (a, b) => (a.frame ?? 0) - (b.frame ?? 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
}

/**
 * @param job - a finished job.
 * @returns the seconds between its start and its end, when it gave both as times.
 */
function secondsOf(job: WorkerJob): number | null {
  if (job.startedAt === null || job.finishedAt === null) return null;
  const started = Date.parse(job.startedAt);
  const finished = Date.parse(job.finishedAt);
  if (!Number.isFinite(started) || !Number.isFinite(finished) || finished < started) return null;
  return Math.round(finished - started) / 1000;
}

/**
 * Wait, unless the signal aborts first.
 * @param ms - how long.
 * @param signal - stops the wait.
 * @param timers - the timers.
 * @returns when the time is up.
 * @throws Error {@link STOPPED_MESSAGE} when the signal aborts.
 */
function sleep(ms: number, signal: AbortSignal, timers: Timers): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error(STOPPED_MESSAGE));
      return;
    }
    const onAbort = (): void => {
      timers.clear(handle);
      reject(new Error(STOPPED_MESSAGE));
    };
    const handle = timers.set(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Run one render.
 * @param input - the worker, the job, the files, the signal and the scratch directory.
 * @returns the downloaded outputs and what the worker said about the job.
 * @throws OperationFailure with a code of {@link RENDER_FAILURES} for a render that did not finish; Error
 *   {@link STOPPED_MESSAGE} when the signal stopped it.
 */
export async function render(input: RenderInput): Promise<RenderOutcome> {
  const { worker, signal, request } = input;
  const timers = input.timers ?? REAL_TIMERS;
  const timing: RenderTiming = { ...BLENDER_TIMING, ...input.timing };
  const now = input.now ?? (() => performance.now());
  if (signal.aborted) throw new Error(STOPPED_MESSAGE);

  let id: string;
  try {
    // No signal: see the module comment.
    id = await worker.createJob(request);
  } catch (error) {
    if (signal.aborted) throw new Error(STOPPED_MESSAGE, { cause: error });
    throw asFailure(error, input.onWarning);
  }
  input.onJob?.(id);

  return await followAndCollect({
    worker,
    job: id,
    settings: request.settings,
    signal,
    scratchDir: input.scratchDir,
    timing,
    timers,
    now,
    wallNow: Date.now,
    priorMs: 0,
    resumed: false,
    prepare: async () => {
      if (signal.aborted) throw new Error(STOPPED_MESSAGE);
      for (const file of input.files)
        await worker.upload(id, file.upload, file.path, file.size, signal);
      await worker.start(id, { signal });
      input.onStarted?.(id);
    },
    ...(input.onStatus === undefined ? {} : { onStatus: input.onStatus }),
    ...(input.onWarning === undefined ? {} : { onWarning: input.onWarning }),
  });
}

/**
 * Resume a render whose job an earlier process already uploaded and started on the worker.
 * @param input - the worker, the job ID, its start time, the settings, the signal and the scratch directory.
 * @returns the downloaded outputs and what the worker said about the job.
 * @throws OperationFailure with a code of {@link RENDER_FAILURES} for a render that did not finish; Error
 *   {@link STOPPED_MESSAGE} when the signal stopped it.
 */
export async function resumeRender(input: ResumeRenderInput): Promise<RenderOutcome> {
  const timers = input.timers ?? REAL_TIMERS;
  const timing: RenderTiming = { ...BLENDER_TIMING, ...input.timing };
  const now = input.now ?? (() => performance.now());
  const wallNow = input.wallNow ?? Date.now;
  const startedAtMs = Date.parse(input.startedAt);
  const priorMs = Number.isFinite(startedAtMs) ? Math.max(0, wallNow() - startedAtMs) : 0;

  return await followAndCollect({
    worker: input.worker,
    job: input.job,
    settings: input.settings,
    signal: input.signal,
    scratchDir: input.scratchDir,
    timing,
    timers,
    now,
    wallNow,
    priorMs,
    resumed: true,
    prepare: null,
    ...(input.onStatus === undefined ? {} : { onStatus: input.onStatus }),
    ...(input.onWarning === undefined ? {} : { onWarning: input.onWarning }),
  });
}

interface FollowInput {
  worker: WorkerClient;
  job: string;
  settings: WorkerJobRequest["settings"];
  signal: AbortSignal;
  scratchDir: string;
  timing: RenderTiming;
  timers: Timers;
  now: () => number;
  wallNow: () => number;
  priorMs: number;
  resumed: boolean;
  prepare: (() => Promise<void>) | null;
  onStatus?: (job: WorkerJob) => void;
  onWarning?: (message: string) => void;
}

/**
 * Compute pre-restart running elapsed milliseconds from the worker's `startedAt` timestamp so queue wait time is
 * never charged against `runLimitMs`; falls back to `fallbackMs` when the worker omitted `startedAt`.
 */
function runElapsedOf(read: WorkerJob, wallNow: () => number, fallbackMs: number): number {
  if (read.startedAt === null) return fallbackMs;
  const started = Date.parse(read.startedAt);
  return Number.isFinite(started) ? Math.max(0, wallNow() - started) : fallbackMs;
}

/** Follow a worker job to its end (optionally preparing and starting it first), collect its outputs, and clean up. */
async function followAndCollect(input: FollowInput): Promise<RenderOutcome> {
  const { worker, job, settings, signal, scratchDir, timing, timers, now, priorMs, prepare } =
    input;
  let dir: string | null = null;
  let kept = false;
  /** Whether the job may still run on the worker, so that cleanup cancels it before deleting it. */
  let live = true;
  try {
    if (prepare !== null) await prepare();
    else if (signal.aborted) throw new Error(STOPPED_MESSAGE);
    const final = await poll();
    live = false;
    if (final.state === "failed") throw failedRender(final);
    if (final.state === "cancelled") {
      throw new OperationFailure(
        RENDER_FAILURES.cancelled,
        "The render was cancelled on the worker before it finished.",
      );
    }
    // The range of a .blend file may show only now.
    checkFrames(final, settings);
    const picked = pickOutputs(final, settings.output);
    dir = await mkdtemp(join(scratchDir, "render-"));
    const files: RenderedFile[] = [];
    for (const [index, item] of picked.entries()) {
      const path = join(
        dir,
        item.frame === null ? "output.mp4" : `frame-${String(index + 1).padStart(4, "0")}.png`,
      );
      await download(item, path);
      files.push({ path, size: item.size, frame: item.frame });
    }
    kept = true;
    return {
      job,
      files,
      frames:
        final.frameStart !== null && final.frameEnd !== null
          ? { start: final.frameStart, end: final.frameEnd }
          : null,
      seconds: secondsOf(final),
    };
  } catch (error) {
    if (signal.aborted) {
      live = true;
      throw new Error(STOPPED_MESSAGE, { cause: error });
    }
    throw asFailure(error, input.onWarning);
  } finally {
    await cleanup(worker, job, live, timing.cleanupMs, input.onWarning);
    if (!kept && dir !== null)
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }

  /** Read the job every `pollMs` until it ends, within the tolerance and the deadlines. */
  async function poll(): Promise<WorkerJob> {
    const runLimitMs = settings.timeoutSeconds * 1000 + timing.runGraceMs;
    let since: number | null = null;
    let waitingSince: number | null = null;
    let runningSince: number | null = null;
    for (;;) {
      let read: WorkerJob | null = null;
      try {
        read = await worker.job(job, { signal });
        since = null;
      } catch (error) {
        if (signal.aborted) throw new Error(STOPPED_MESSAGE, { cause: error });
        if (!(error instanceof WorkerError)) throw error;
        if (error.status === 404 || error.status === 410) {
          throw new OperationFailure(
            RENDER_FAILURES.lost,
            "The render worker no longer knows this render's job (it was deleted, or the worker lost its data). Start the render again.",
          );
        }
        if (!transient(error)) throw error;
        since ??= now();
        if (now() - since >= timing.unreachableMs) {
          throw new OperationFailure(
            RENDER_FAILURES.unreachable,
            `The render worker could not be reached for ${duration(timing.unreachableMs)} while the render ran, so the render was given up. ${error.message}`,
          );
        }
      }
      if (read !== null) {
        input.onStatus?.(read);
        if (terminal(read.state)) return read;
        checkFrames(read, settings);
        const at = now();
        if (read.state === "running") {
          runningSince ??=
            waitingSince === null && input.resumed
              ? at - runElapsedOf(read, input.wallNow, priorMs)
              : at;
          if (at - runningSince >= runLimitMs) {
            throw new OperationFailure(
              RENDER_FAILURES.overdue,
              `The render was still running on the worker ${duration(runLimitMs)} after it started, past its ` +
                `${duration(settings.timeoutSeconds * 1000)} limit, so it was given up and its job cancelled. ` +
                "Render fewer frames, fewer samples or a smaller size.",
            );
          }
        } else {
          waitingSince ??= at - priorMs;
          if (at - waitingSince >= timing.queueMs) {
            throw new OperationFailure(
              RENDER_FAILURES.queue,
              `The render waited on the worker for ${duration(timing.queueMs)} without starting (the worker is busy ` +
                "with other renders), so it was given up and its job cancelled. Start the render again later.",
            );
          }
        }
      }
      await sleep(timing.pollMs, signal, timers);
    }
  }

  /** Download one output, trying again after a transient failure for `unreachableMs` from its first failure. */
  async function download(item: Picked, path: string): Promise<void> {
    let firstFailure: number | null = null;
    for (;;) {
      try {
        // A failed try removes its partial file, so the next one creates it anew.
        await worker.download(job, item.name, path, item.size, signal);
        return;
      } catch (error) {
        if (signal.aborted || !(error instanceof WorkerError) || !transient(error)) throw error;
        firstFailure ??= now();
        if (now() - firstFailure >= timing.unreachableMs) {
          throw new OperationFailure(
            RENDER_FAILURES.unreachable,
            `The render worker could not send ${item.name} for ${duration(timing.unreachableMs)} after the render finished, so the render was given up. ${error.message}`,
          );
        }
      }
      await sleep(timing.retryMs, signal, timers);
    }
  }
}

/**
 * End a job on the worker: cancel it when it may still run, then delete it. Never throws.
 * @param worker - the client.
 * @param id - the job.
 * @param live - whether to cancel first.
 * @param timeoutMs - the limit of each call.
 * @param warn - told why a call failed.
 */
async function cleanup(
  worker: WorkerClient,
  id: string,
  live: boolean,
  timeoutMs: number,
  warn: ((message: string) => void) | undefined,
): Promise<void> {
  const report = (error: unknown): void => {
    safely(
      warn,
      `Could not end job ${id.slice(0, 8)} on the render worker: ${error instanceof Error ? error.message : String(error)}`,
    );
  };
  if (live) {
    try {
      await worker.cancel(id, { timeoutMs });
    } catch (error) {
      // A job that has ended or was never started cannot be cancelled; deleting it still ends it.
      if (!(error instanceof WorkerError && error.kind === "refused" && error.status < 500))
        report(error);
    }
  }
  try {
    await worker.remove(id, { timeoutMs });
  } catch (error) {
    report(error);
  }
}

/** What `blender.status` knows of a render that runs in this process. */
export interface RunningRender {
  /** The worker's job; null until the worker made it. */
  job: string | null;
  /** The last state read; null before the first. */
  last: WorkerJob | null;
}

/** The renders of this process that have not ended, by record ID. */
export class RenderRegistry {
  private readonly renders = new Map<string, RunningRender>();

  /** @param record - a render that starts. */
  start(record: string): void {
    this.renders.set(record, { job: null, last: null });
  }

  /** @param record - a render; @param job - the job the worker made for it. */
  setJob(record: string, job: string): void {
    const entry = this.renders.get(record);
    if (entry !== undefined) entry.job = job;
  }

  /** @param record - a render; @param last - its job's latest state. */
  update(record: string, last: WorkerJob): void {
    const entry = this.renders.get(record);
    if (entry !== undefined) entry.last = last;
  }

  /** @param record - a render that ended. */
  end(record: string): void {
    this.renders.delete(record);
  }

  /**
   * @param record - a record ID.
   * @returns what is known of its render while it runs here, else undefined.
   */
  get(record: string): Readonly<RunningRender> | undefined {
    const entry = this.renders.get(record);
    return entry === undefined ? undefined : { ...entry };
  }

  /** @returns how many renders are tracked. */
  get size(): number {
    return this.renders.size;
  }
}
