/**
 * The HTTP client of the Blender render worker: create a job, upload its files, start it, read its state, download its
 * outputs, cancel it and delete it. It knows nothing of projects. The protocol is in `docs/archive/PLAN_2-7.md` ("작업 서버의
 * 규약").
 *
 * The worker has no authentication and lives on a trusted network, but its answers are still outside data: every
 * answer is read with a cap (JSON up to {@link JSON_LIMIT_BYTES}, a downloaded file up to the size the worker listed
 * and {@link BLENDER_LIMITS.outputBytes}), redirects are never followed, a job ID or an output name goes into a path only
 * after it matched its pattern, and the worker's own text (`{error}` of an answer, a job's `error` and `log`) is capped
 * and stripped of control and invisible characters before anyone reads it. A message never names the worker's address,
 * not even its host: the worker takes no authentication, and the messages reach the agent and the project's records.
 *
 * Time limits (the pattern of `@cs/storage`'s S3 client). A control call (everything but an upload or a download) may
 * take `controlMs`, reading its answer included. An upload has no limit on its whole duration: it is given up when the
 * HTTP client takes none of the file's bytes for `stallMs` (the body is a pull-only stream, so a chunk is handed out
 * only as the socket drains); once the last byte is handed out, the answer must come within `controlMs`. A download's
 * answer must start within `controlMs`, and then it is given up when no byte arrives for `stallMs`. Each call has one
 * timer at a time, cleared on every path; the caller's signal stops a call at any time.
 *
 * @module @cs/blender/client
 */
import { constants, createReadStream, openSync } from "node:fs";
import { open, unlink, type FileHandle } from "node:fs/promises";
import {
  BLENDER_LIMITS,
  BLENDER_TIMING,
  WORKER_JOB_ID,
  WORKER_OUTPUT_NAMES,
  type WorkerHealth,
  type WorkerJob,
  type WorkerJobRequest,
  type WorkerJobState,
} from "./types.ts";

/** The most bytes of a JSON answer (or an error answer) that are read. */
export const JSON_LIMIT_BYTES = 1024 * 1024;
/** The name of a file a job declares and uploads, as the worker accepts it. */
export const UPLOAD_NAME = /^[A-Za-z0-9._-]{1,120}$/;
/** An error code of Node's network layer (`ECONNREFUSED`, `UND_ERR_SOCKET`). */
const NETWORK_CODE = /^[A-Z][A-Z0-9_]{1,40}$/;
/** A Blender version as the worker reports it (`5.3.0`). */
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+ _-]{0,39}$/;
/** A job's `recoveryState`. */
const RECOVERY_STATE = /^[a-z][a-z_]{0,31}$/;
/** The most characters of a time stamp the client keeps. */
const TIME_CHARS = 64;
/** The most characters of an output name the client keeps; longer names cannot match the output patterns anyway. */
const OUTPUT_NAME_CHARS = 255;
/** The most outputs of one job the client keeps. */
const OUTPUTS_KEPT = 10_000;

/** Open flags for reading an input file without following a symbolic link in its last part. */
const READ_NO_FOLLOW = constants.O_RDONLY | constants.O_NOFOLLOW;
/** Open flags for a new output file: created here, never an existing file or a link. */
const WRITE_NEW = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;

const JOB_STATES: ReadonlySet<string> = new Set<WorkerJobState>([
  "created",
  "queued",
  "running",
  "done",
  "failed",
  "cancelled",
]);

/**
 * Why a call to the worker failed:
 * - `unreachable`: no answer came (the connection failed or broke off).
 * - `timeout`: the answer, or the next bytes of a transfer, did not come in time.
 * - `refused`: the worker answered with an error status; `status` and `detail` say which.
 * - `protocol`: the answer was not what the protocol says (a redirect, a body that is not JSON or too long, a job ID
 *   of another shape, a file of another size than listed).
 * - `aborted`: the caller stopped the call.
 */
export type WorkerErrorKind = "unreachable" | "timeout" | "refused" | "protocol" | "aborted";

/** A failed call to the worker, with a message that never names the worker's address. */
export class WorkerError extends Error {
  readonly kind: WorkerErrorKind;
  /** The HTTP status of the answer; 0 when no answer came. */
  readonly status: number;
  /** The worker's own `{error}` text of the answer, capped and cleaned; null when it had none. */
  readonly detail: string | null;

  /**
   * @param kind - why the call failed.
   * @param message - a sentence for a person or an agent.
   * @param status - the HTTP status, or 0.
   * @param detail - the worker's error text, or null.
   */
  constructor(kind: WorkerErrorKind, message: string, status = 0, detail: string | null = null) {
    super(message);
    this.name = "WorkerError";
    this.kind = kind;
    this.status = status;
    this.detail = detail;
  }
}

/** A local file could not be read or written; the message holds no path. */
export class LocalFileError extends Error {
  /** @param message - a sentence without a path. */
  constructor(message: string) {
    super(message);
    this.name = "LocalFileError";
  }
}

/** A timer handle. */
export type TimerHandle = ReturnType<typeof setTimeout>;

/** The timers the client and the render use; tests pass counting ones to see that none is left behind. */
export interface Timers {
  set(callback: () => void, ms: number): TimerHandle;
  clear(handle: TimerHandle | undefined): void;
}

/** The process's own timers. */
export const REAL_TIMERS: Timers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => {
    clearTimeout(handle);
  },
};

/** The time limits of the client. */
export interface WorkerTiming {
  /** Milliseconds a control call may take. */
  controlMs: number;
  /** Milliseconds a transfer may go without a byte. */
  stallMs: number;
}

/** What the client needs from its host. */
export interface WorkerDeps {
  fetch: typeof fetch;
  /** Defaults from {@link BLENDER_TIMING}. */
  timing?: Partial<WorkerTiming>;
  /** Defaults to {@link REAL_TIMERS}. */
  timers?: Timers;
}

/** Options of a control call. */
export interface CallOptions {
  signal?: AbortSignal;
  /** A shorter limit than `controlMs`, for a status read that must answer quickly. */
  timeoutMs?: number;
}

/** What the component reads of `GET /capabilities`. */
export interface WorkerCapabilities {
  blender: string | null;
  /** The engine and device pairs the worker renders with, as `cycles/cpu`, `eevee/gpu`. */
  backends: string[];
}

/** The client of one worker. */
export interface WorkerClient {
  /** `GET /health`; a 503 with `{ok: false}` is an answer, not an error. */
  health(options?: CallOptions): Promise<WorkerHealth>;
  /** `GET /capabilities`, as far as the component uses it. */
  capabilities(options?: CallOptions): Promise<WorkerCapabilities>;
  /**
   * `POST /jobs`.
   * @returns the new job's ID, checked against {@link WORKER_JOB_ID}.
   */
  createJob(request: WorkerJobRequest, options?: CallOptions): Promise<string>;
  /**
   * `PUT /jobs/{id}/files/{name}`: the first `size` bytes of a local file, streamed with an explicit length.
   * @throws LocalFileError when the file cannot be read as declared.
   */
  upload(id: string, name: string, path: string, size: number, signal?: AbortSignal): Promise<void>;
  /** `POST /jobs/{id}/start`. */
  start(id: string, options?: CallOptions): Promise<void>;
  /** `GET /jobs/{id}`, parsed defensively; an unknown state is a `protocol` error. */
  job(id: string, options?: CallOptions): Promise<WorkerJob>;
  /**
   * `GET /jobs/{id}/outputs/{name}` into a new file. The file is removed again when the download fails.
   * @param name - an output name matching {@link WORKER_OUTPUT_NAMES}.
   * @param toPath - a path that does not exist yet; it is created exclusively.
   * @param expectedSize - the size the worker listed; more or fewer bytes are a `protocol` error.
   * @throws LocalFileError when the file cannot be created or written.
   */
  download(
    id: string,
    name: string,
    toPath: string,
    expectedSize: number,
    signal?: AbortSignal,
  ): Promise<void>;
  /** `POST /jobs/{id}/cancel`. */
  cancel(id: string, options?: CallOptions): Promise<void>;
  /** `DELETE /jobs/{id}`; a job the worker does not know (404, 410) counts as removed. */
  remove(id: string, options?: CallOptions): Promise<void>;
}

/**
 * @param value - any value.
 * @returns whether it is an object that can be read by key.
 */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A character that must not reach a reader: controls (C0, DEL, C1), invisible formatting characters (zero-width
 * characters and joiners, direction marks, bidirectional embeddings and isolates, invisible operators, tags, the
 * byte-order mark), the line and paragraph separators, surrogates, and variation selectors.
 */
const HIDDEN = /^[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Variation_Selector}]$/u;

/**
 * Make outside text safe to show: well-formed UTF-16, no control or invisible characters ({@link HIDDEN}; a line break
 * and a tab become a space unless `lines` keeps them, a carriage return goes), and at most `max` characters.
 * @param text - the text.
 * @param max - the most characters to keep.
 * @param options - `lines` keeps line breaks and tabs (a log, a traceback); `tail` keeps the end instead of the start.
 * @returns the cleaned text.
 */
export function cleanText(
  text: string,
  max: number,
  options: { lines?: boolean; tail?: boolean } = {},
): string {
  let out = "";
  const source = text.toWellFormed();
  for (const char of source) {
    if (char === "\n" || char === "\t") {
      out += options.lines === true ? char : " ";
      continue;
    }
    if (HIDDEN.test(char)) continue;
    out += char;
  }
  if (out.length > max) out = options.tail === true ? out.slice(-max) : out.slice(0, max);
  // A cut can split a surrogate pair.
  return out.toWellFormed();
}

/**
 * @param ms - a duration.
 * @returns it for a message: milliseconds below one second, whole seconds below two minutes, whole minutes below two
 *   hours, else whole hours.
 */
export function duration(ms: number): string {
  if (ms < 1000) return `${String(ms)} ms`;
  if (ms < 120_000) return `${String(Math.round(ms / 1000))} s`;
  if (ms < 7_200_000) return `${String(Math.round(ms / 60_000))} min`;
  return `${String(Math.round(ms / 3_600_000))} h`;
}

/**
 * Check the configured address of the worker.
 * @param text - the setting (`baseURL`, from `CS_BLENDER_URL`).
 * @returns the address, or the problem in a sentence that does not repeat the value (it could hold a password).
 */
export function checkBaseURL(text: string): { url: URL } | { problem: string } {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return {
      problem:
        "`baseURL` of cs-blender (CS_BLENDER_URL) is not an absolute address such as http://render.example.test:8080.",
    };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return {
      problem: "`baseURL` of cs-blender (CS_BLENDER_URL) must be an http or https address.",
    };
  }
  if (url.username !== "" || url.password !== "") {
    return {
      problem:
        "`baseURL` of cs-blender (CS_BLENDER_URL) holds a user name or password; the render worker takes none.",
    };
  }
  if (url.search !== "" || url.hash !== "" || text.includes("?") || text.includes("#")) {
    return {
      problem:
        "`baseURL` of cs-blender (CS_BLENDER_URL) must not have a query (`?`) or a fragment (`#`).",
    };
  }
  if (url.hostname === "") {
    return { problem: "`baseURL` of cs-blender (CS_BLENDER_URL) has no host." };
  }
  return { url };
}

/**
 * Read a response's body up to a limit.
 * @param response - the response.
 * @param limit - the most bytes to read.
 * @returns the bytes read, and whether the body was longer.
 */
async function readCapped(
  response: Response,
  limit: number,
): Promise<{ bytes: Uint8Array; over: boolean }> {
  if (response.body === null) return { bytes: new Uint8Array(), over: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { bytes: Buffer.concat(chunks, size), over: false };
    const room = limit - size;
    if (value.byteLength > room) {
      chunks.push(value.subarray(0, room));
      await reader.cancel();
      return { bytes: Buffer.concat(chunks, limit), over: true };
    }
    chunks.push(value);
    size += value.byteLength;
  }
}

/**
 * @param error - what `fetch` threw.
 * @returns its cause, when it has one that is an error.
 */
function causeOf(error: unknown): (Error & { code?: unknown }) | null {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error ? cause : null;
}

/**
 * @param value - a field of an answer.
 * @returns it when it is a finite number, else null.
 */
function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * @param value - a field of an answer.
 * @param max - the most characters to keep.
 * @returns it cleaned and capped when it is a string, else null.
 */
function textOrNull(value: unknown, max: number): string | null {
  return typeof value === "string" ? cleanText(value, max) : null;
}

/**
 * @param value - a Blender version as an answer gives it: a string, or an object with `version`.
 * @returns the version when it looks like one, else null.
 */
function versionOf(value: unknown): string | null {
  const raw = isObject(value) ? value["version"] : value;
  return typeof raw === "string" && VERSION.test(raw) ? raw : null;
}

/**
 * @param state - a state an answer names.
 * @returns whether it is one of the protocol's job states.
 */
function isJobState(state: string): state is WorkerJobState {
  return JOB_STATES.has(state);
}

/**
 * @param raw - the body of `GET /jobs/{id}`.
 * @returns the job as the component reads it.
 * @throws WorkerError `protocol` for a body that is not an object or a state that is not one of the protocol's.
 */
export function parseJob(raw: unknown): WorkerJob {
  if (!isObject(raw)) {
    throw new WorkerError(
      "protocol",
      `The render worker answered a job read with something that is not a job.`,
    );
  }
  const state = raw["state"];
  if (typeof state !== "string" || !isJobState(state)) {
    throw new WorkerError(
      "protocol",
      `The render worker reported a job state this client does not know.`,
    );
  }
  const outputs: WorkerJob["outputs"] = [];
  const listed = raw["outputs"];
  if (Array.isArray(listed)) {
    for (const entry of listed) {
      if (outputs.length >= OUTPUTS_KEPT) break;
      if (!isObject(entry)) continue;
      const name = entry["name"];
      const size = entry["size"];
      if (typeof name !== "string" || name.length > OUTPUT_NAME_CHARS) continue;
      if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) continue;
      outputs.push({ name, size });
    }
  }
  const recovery = raw["recoveryState"];
  const log = raw["log"];
  const error = raw["error"];
  return {
    state,
    frame: finiteOrNull(raw["frame"]),
    frameStart: finiteOrNull(raw["frameStart"]),
    frameEnd: finiteOrNull(raw["frameEnd"]),
    outputs,
    startedAt: textOrNull(raw["startedAt"], TIME_CHARS),
    finishedAt: textOrNull(raw["finishedAt"], TIME_CHARS),
    error:
      typeof error === "string" && error.trim() !== ""
        ? cleanText(error, BLENDER_LIMITS.errorChars, { lines: true })
        : null,
    log:
      typeof log === "string" && log.trim() !== ""
        ? cleanText(log, BLENDER_LIMITS.logChars, { lines: true, tail: true })
        : null,
    recoveryState: typeof recovery === "string" && RECOVERY_STATE.test(recovery) ? recovery : null,
  };
}

/** The engines the component can ask for, by the worker's name. */
const ENGINE_NAMES: Readonly<Record<string, string>> = {
  CYCLES: "cycles",
  BLENDER_EEVEE: "eevee",
  BLENDER_EEVEE_NEXT: "eevee",
};
/** The devices the component can ask for, by the worker's name. */
const DEVICE_NAMES: Readonly<Record<string, string>> = { CPU: "cpu", GPU: "gpu" };

/**
 * @param engine - an engine name of the worker.
 * @param device - a device name of the worker.
 * @returns the pair as `cycles/cpu`, or null for an engine or device the component cannot ask for.
 */
function backendOf(engine: unknown, device: unknown): string | null {
  if (typeof engine !== "string" || typeof device !== "string") return null;
  const ours = Object.hasOwn(ENGINE_NAMES, engine.toUpperCase())
    ? ENGINE_NAMES[engine.toUpperCase()]
    : undefined;
  const where = Object.hasOwn(DEVICE_NAMES, device.toUpperCase())
    ? DEVICE_NAMES[device.toUpperCase()]
    : undefined;
  return ours === undefined || where === undefined ? null : `${ours}/${where}`;
}

/**
 * @param raw - the body of `GET /capabilities`.
 * @returns the Blender version and the render backends: from `renderBackends` when the worker lists them (as
 *   `ENGINE/DEVICE` strings or `{engine, device}` objects; one with `available: false` is left out), else every pair of
 *   `engines` and `devices`.
 */
export function parseCapabilities(raw: unknown): WorkerCapabilities {
  if (!isObject(raw)) return { blender: null, backends: [] };
  const found = new Set<string>();
  const listed = raw["renderBackends"];
  if (Array.isArray(listed)) {
    for (const entry of listed.slice(0, 64)) {
      if (typeof entry === "string") {
        const [engine, device] = entry.split("/");
        const pair = backendOf(engine, device);
        if (pair !== null) found.add(pair);
      } else if (isObject(entry) && entry["available"] !== false) {
        const pair = backendOf(entry["engine"], entry["device"]);
        if (pair !== null) found.add(pair);
      }
    }
  } else {
    const engines = Array.isArray(raw["engines"]) ? raw["engines"].slice(0, 16) : [];
    const devices = Array.isArray(raw["devices"]) ? raw["devices"].slice(0, 16) : [];
    for (const engine of engines) {
      for (const device of devices) {
        const pair = backendOf(engine, device);
        if (pair !== null) found.add(pair);
      }
    }
  }
  return { blender: versionOf(raw["blender"]), backends: [...found] };
}

/**
 * @param raw - the body of `GET /health`.
 * @returns the health as the component reads it.
 * @throws WorkerError `protocol` for a body that is not an object.
 */
function parseHealth(raw: unknown): WorkerHealth {
  if (!isObject(raw)) {
    throw new WorkerError(
      "protocol",
      `The render worker answered its health check with something unexpected.`,
    );
  }
  const queued = raw["queued"];
  return {
    ok: raw["ok"] === true,
    blender: versionOf(raw["blender"]),
    busy: raw["busy"] === true,
    queued: typeof queued === "number" && Number.isSafeInteger(queued) && queued >= 0 ? queued : 0,
  };
}

/**
 * @param name - an output name.
 * @returns whether the worker's protocol gives an output this name.
 */
export function isOutputName(name: string): boolean {
  return WORKER_OUTPUT_NAMES.video.test(name) || WORKER_OUTPUT_NAMES.frame.test(name);
}

/**
 * @param file - an open file.
 * @param bytes - bytes to append.
 */
async function writeAll(file: FileHandle, bytes: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const { bytesWritten } = await file.write(bytes, offset, bytes.byteLength - offset);
    if (bytesWritten <= 0) throw new Error("The write made no progress.");
    offset += bytesWritten;
  }
}

/**
 * @param id - a job ID.
 * @returns its path, after the ID matched {@link WORKER_JOB_ID}.
 * @throws WorkerError `protocol` for another shape.
 */
function jobPath(id: string): string {
  if (!WORKER_JOB_ID.test(id)) {
    throw new WorkerError("protocol", "A job ID of the render worker has an unexpected shape.");
  }
  return `/jobs/${id}`;
}

/**
 * @param status - an HTTP status.
 * @returns whether it is a success.
 */
function success(status: number): boolean {
  return status >= 200 && status <= 299;
}

/** @returns the error of a call the caller stopped. */
function stopped(): WorkerError {
  return new WorkerError("aborted", "The call to the render worker was stopped.");
}

/** A success that needs no reading. */
function none(): Promise<void> {
  return Promise.resolve();
}

/**
 * @param response - an answer that failed.
 * @returns the worker's `{error}` text of it, cleaned; null when it has none.
 */
async function errorDetail(response: Response): Promise<string | null> {
  const read = await readCapped(response, JSON_LIMIT_BYTES);
  if (read.over) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(read.bytes));
    const text = isObject(parsed) ? parsed["error"] : undefined;
    if (typeof text !== "string") return null;
    const cleaned = cleanText(text, BLENDER_LIMITS.errorChars);
    return cleaned.trim() === "" ? null : cleaned;
  } catch {
    return null;
  }
}

/**
 * @param response - an answer `ok` did not accept.
 * @param what - what the call did, for the message.
 * @returns its failure: `protocol` for a redirect, else `refused` with the worker's own error text.
 */
async function failureOf(response: Response, what: string): Promise<WorkerError> {
  const status = response.status;
  const detail = await errorDetail(response);
  if (status >= 300 && status <= 399) {
    return new WorkerError(
      "protocol",
      `The render worker answered ${what} with a redirect (${String(status)}), which is not followed.`,
      status,
      detail,
    );
  }
  return new WorkerError(
    "refused",
    `The render worker answered ${what} with ${String(status)}${detail === null ? "." : `: ${detail}`}`,
    status,
    detail,
  );
}

/**
 * Read a JSON answer of at most {@link JSON_LIMIT_BYTES}.
 * @param response - the answer.
 * @param what - what the call did, for the message.
 * @returns the parsed value.
 * @throws WorkerError `protocol` for a longer answer or one that is not JSON.
 */
async function readJson(response: Response, what: string): Promise<unknown> {
  const read = await readCapped(response, JSON_LIMIT_BYTES);
  if (read.over) {
    throw new WorkerError(
      "protocol",
      `The render worker answered ${what} with more than 1 MiB, which is not read.`,
      response.status,
    );
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(read.bytes));
    return parsed;
  } catch {
    throw new WorkerError(
      "protocol",
      `The render worker answered ${what} with something that is not JSON.`,
      response.status,
    );
  }
}

/**
 * Create the client of a worker.
 * @param baseURL - the worker's address, as {@link checkBaseURL} accepts it; a base path is kept.
 * @param deps - the HTTP client and, for tests, the timing and the timers.
 * @returns the client.
 * @throws TypeError for an address {@link checkBaseURL} refuses.
 */
export function createWorker(baseURL: string, deps: WorkerDeps): WorkerClient {
  const checked = checkBaseURL(baseURL);
  if ("problem" in checked) throw new TypeError(checked.problem);
  const base = checked.url;
  const basePath = base.pathname.replace(/\/+$/, "");
  const controlMs = deps.timing?.controlMs ?? BLENDER_TIMING.controlMs;
  const stallMs = deps.timing?.stallMs ?? BLENDER_TIMING.stallMs;
  const timers = deps.timers ?? REAL_TIMERS;

  /** @returns the address of a path under the base path; every part of `path` is already checked and encoded. */
  const address = (path: string): URL => new URL(`${base.origin}${basePath}${path}`);

  /** What a streamed upload body tells the call about its progress. */
  interface Progress {
    chunk(): void;
    end(): void;
    failed(): void;
  }

  /** A request's body. */
  interface Built {
    body: NonNullable<RequestInit["body"]>;
    length: number;
    streamed: boolean;
    close?: () => void;
  }

  /** One call, from sending to the end of reading its answer. */
  interface Send<T> {
    method: "GET" | "POST" | "PUT" | "DELETE";
    path: string;
    /** What the call does, for messages: "creating a job". */
    what: string;
    json?: unknown;
    file?: { path: string; size: number };
    signal?: AbortSignal | undefined;
    timeoutMs?: number | undefined;
    /** The answer streams a file: once its head came, the stall timer bounds each chunk. */
    streamedAnswer?: boolean;
    ok: (status: number) => boolean;
    /** Reads an answer `ok` accepted; `progress.chunk()` re-arms the stall timer of a streamed answer. */
    read: (response: Response, progress: { chunk(): void }) => Promise<T>;
  }

  const send = async <T>(request: Send<T>): Promise<T> => {
    const url = address(request.path);
    const limitMs = request.timeoutMs ?? controlMs;
    const callerStopped = (): boolean => request.signal?.aborted === true;
    if (callerStopped()) throw stopped();
    const budget = new AbortController();
    let timer: TimerHandle | undefined;
    let expired: "control" | "stall" | null = null;
    let localFailure = false;
    let answered = false;
    let settled = false;
    const clock: { for: "control" | "stall" } = { for: "control" };
    const arm = (ms: number, why: "control" | "stall"): void => {
      if (settled) return;
      clock.for = why;
      timers.clear(timer);
      timer = timers.set(() => {
        expired = why;
        budget.abort();
      }, ms);
    };
    const signal =
      request.signal === undefined
        ? budget.signal
        : AbortSignal.any([request.signal, budget.signal]);
    const timedOut = (): WorkerError =>
      new WorkerError(
        "timeout",
        expired === "stall"
          ? `The render worker moved no bytes for ${duration(stallMs)} while ${request.what}, so it was given up.`
          : `The render worker did not answer ${request.what} within ${duration(limitMs)}.`,
      );
    let built: Built | undefined;
    if (request.file !== undefined) {
      built = fileBody(request.file.path, request.file.size, {
        chunk: () => {
          if (!answered) arm(stallMs, "stall");
        },
        end: () => {
          if (!answered) arm(limitMs, "control");
        },
        failed: () => {
          localFailure = true;
        },
      });
    } else if (request.json !== undefined) {
      const bytes = Buffer.from(JSON.stringify(request.json), "utf8");
      built = { body: bytes, length: bytes.byteLength, streamed: false };
    }
    if (built?.streamed === true) arm(stallMs, "stall");
    else arm(limitMs, "control");
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (built !== undefined) {
        headers["content-length"] = String(built.length);
        headers["content-type"] =
          request.json === undefined ? "application/octet-stream" : "application/json";
      }
      let response: Response;
      try {
        response = await deps.fetch(url, {
          method: request.method,
          headers,
          ...(built === undefined ? {} : { body: built.body, duplex: "half" as const }),
          signal,
          redirect: "error",
          cache: "no-store",
        });
      } catch (error) {
        if (callerStopped()) throw stopped();
        if (budget.signal.aborted) throw timedOut();
        if (localFailure) {
          throw new LocalFileError(
            "An input file could not be read as it was when the upload began (it is gone, shorter, or a link).",
          );
        }
        const cause = causeOf(error);
        if (cause !== null && /redirect/i.test(cause.message)) {
          throw new WorkerError(
            "protocol",
            `The render worker answered ${request.what} with a redirect, which is not followed.`,
          );
        }
        const code =
          typeof cause?.code === "string" && NETWORK_CODE.test(cause.code) ? cause.code : null;
        throw new WorkerError(
          "unreachable",
          `The render worker could not be reached${code === null ? "" : ` (${code})`} while ${request.what}.`,
        );
      }
      answered = true;
      if (request.streamedAnswer === true) arm(stallMs, "stall");
      else if (clock.for === "stall") arm(limitMs, "control");
      try {
        if (!request.ok(response.status)) throw await failureOf(response, request.what);
        const value = await request.read(response, {
          chunk: () => {
            arm(stallMs, "stall");
          },
        });
        // A body that `read` left alone is let go, so that the connection is closed or free again.
        if (response.body !== null && !response.body.locked) await response.body.cancel();
        return value;
      } catch (error) {
        if (response.body !== null && !response.body.locked) {
          await response.body.cancel().catch(() => undefined);
        }
        if (error instanceof WorkerError || error instanceof LocalFileError) throw error;
        if (callerStopped()) throw stopped();
        if (budget.signal.aborted) throw timedOut();
        throw new WorkerError(
          "unreachable",
          `The answer of the render worker broke off while ${request.what}.`,
        );
      }
    } finally {
      settled = true;
      timers.clear(timer);
      built?.close?.();
    }
  };

  /**
   * The body of an upload: exactly the first `size` bytes of the file, read only as the HTTP client asks for them
   * (high-water mark 0), so each chunk handed out is a sign the upload is moving.
   */
  const fileBody = (path: string, size: number, progress: Progress): Built => {
    if (size === 0) return { body: new Uint8Array(), length: 0, streamed: false };
    let fd: number;
    try {
      fd = openSync(path, READ_NO_FOLLOW);
    } catch {
      throw new LocalFileError(
        "An input file could not be opened (it is gone, or a link), so it was not uploaded.",
      );
    }
    // The stream owns the descriptor from here and closes it when it ends or is destroyed.
    const stream = createReadStream(path, { fd, start: 0, end: size - 1 });
    const chunks = stream[Symbol.asyncIterator]();
    let handed = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          let next: IteratorResult<unknown>;
          try {
            next = await chunks.next();
          } catch (error) {
            progress.failed();
            controller.error(error);
            return;
          }
          const chunk: unknown = next.value;
          if (next.done === true || !(chunk instanceof Uint8Array)) {
            if (handed !== size) {
              progress.failed();
              controller.error(new Error("The file ended early."));
              return;
            }
            controller.close();
            return;
          }
          handed += chunk.byteLength;
          controller.enqueue(chunk);
          if (handed >= size) progress.end();
          else progress.chunk();
        },
        cancel() {
          stream.destroy();
        },
      },
      { highWaterMark: 0 },
    );
    return {
      body,
      length: size,
      streamed: true,
      close: () => {
        stream.destroy();
      },
    };
  };

  return {
    health: (options = {}) =>
      send({
        method: "GET",
        path: "/health",
        what: "its health check",
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        // A worker that is up but not ready answers 503 with `{ok: false}`.
        ok: (status) => success(status) || status === 503,
        read: async (response) => parseHealth(await readJson(response, "its health check")),
      }),
    capabilities: (options = {}) =>
      send({
        method: "GET",
        path: "/capabilities",
        what: "a capabilities read",
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        ok: success,
        read: async (response) =>
          parseCapabilities(await readJson(response, "a capabilities read")),
      }),
    createJob: (request, options = {}) =>
      send({
        method: "POST",
        path: "/jobs",
        what: "creating a job",
        json: request,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        ok: success,
        read: async (response) => {
          const raw = await readJson(response, "creating a job");
          const id = isObject(raw) ? raw["id"] : undefined;
          if (typeof id !== "string" || !WORKER_JOB_ID.test(id)) {
            throw new WorkerError(
              "protocol",
              `The render worker answered creating a job without a job ID of the expected shape.`,
              response.status,
            );
          }
          return id;
        },
      }),
    async upload(id, name, path, size, signal) {
      const job = jobPath(id);
      if (!UPLOAD_NAME.test(name) || name === "." || name === "..") {
        throw new WorkerError("protocol", "An upload name has an unexpected shape.");
      }
      if (!Number.isSafeInteger(size) || size < 0) {
        throw new LocalFileError("The size of an input file is not a byte count.");
      }
      await send({
        method: "PUT",
        path: `${job}/files/${encodeURIComponent(name)}`,
        what: `uploading ${name}`,
        file: { path, size },
        signal,
        ok: success,
        read: none,
      });
    },
    start: async (id, options = {}) => {
      await send({
        method: "POST",
        path: `${jobPath(id)}/start`,
        what: "starting the job",
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        ok: success,
        read: none,
      });
    },
    job: async (id, options = {}) =>
      await send({
        method: "GET",
        path: jobPath(id),
        what: "a job read",
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        ok: success,
        read: async (response) => parseJob(await readJson(response, "a job read")),
      }),
    async download(id, name, toPath, expectedSize, signal) {
      const job = jobPath(id);
      if (!isOutputName(name)) {
        throw new WorkerError(
          "protocol",
          "An output name of the render worker has an unexpected shape.",
        );
      }
      if (
        !Number.isSafeInteger(expectedSize) ||
        expectedSize <= 0 ||
        expectedSize > BLENDER_LIMITS.outputBytes
      ) {
        throw new WorkerError(
          "protocol",
          `The render worker listed ${name} with a size outside 1 byte to 2 GiB.`,
        );
      }
      let file: FileHandle;
      try {
        file = await open(toPath, WRITE_NEW, 0o600);
      } catch {
        throw new LocalFileError("An output file could not be created in the scratch directory.");
      }
      let finished = false;
      try {
        await send({
          method: "GET",
          path: `${job}/outputs/${encodeURIComponent(name)}`,
          what: `sending ${name}`,
          signal,
          streamedAnswer: true,
          ok: success,
          read: async (response, progress) => {
            const declared = response.headers.get("content-length");
            if (declared !== null && Number(declared) !== expectedSize) {
              throw new WorkerError(
                "protocol",
                `The render worker listed ${name} with ${String(expectedSize)} bytes but sends ${cleanText(declared, 20)}.`,
                response.status,
              );
            }
            if (response.body === null) {
              throw new WorkerError(
                "protocol",
                `The render worker sent ${name} without a body.`,
                response.status,
              );
            }
            const reader = response.body.getReader();
            let received = 0;
            let ended = false;
            try {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) {
                  ended = true;
                  break;
                }
                received += value.byteLength;
                if (received > expectedSize || received > BLENDER_LIMITS.outputBytes) {
                  throw new WorkerError(
                    "protocol",
                    `The render worker sent more of ${name} than the ${String(expectedSize)} bytes it listed.`,
                    response.status,
                  );
                }
                try {
                  await writeAll(file, value);
                } catch {
                  throw new LocalFileError(
                    "An output file could not be written in the scratch directory (the disk may be full).",
                  );
                }
                progress.chunk();
              }
            } finally {
              if (!ended) await reader.cancel().catch(() => undefined);
            }
            if (received < expectedSize) {
              throw new WorkerError(
                "protocol",
                `The render worker sent ${String(received)} bytes of ${name}, fewer than the ${String(expectedSize)} it listed.`,
                response.status,
              );
            }
          },
        });
        finished = true;
      } finally {
        await file.close().catch(() => undefined);
        if (!finished) await unlink(toPath).catch(() => undefined);
      }
    },
    cancel: async (id, options = {}) => {
      await send({
        method: "POST",
        path: `${jobPath(id)}/cancel`,
        what: "cancelling the job",
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        ok: success,
        read: none,
      });
    },
    remove: async (id, options = {}) => {
      await send({
        method: "DELETE",
        path: jobPath(id),
        what: "deleting the job",
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        // A job the worker does not know, or knows only as deleted, is gone already.
        ok: (status) => success(status) || status === 404 || status === 410,
        read: none,
      });
    },
  };
}
