/**
 * A fake Blender render worker for tests: a real `node:http` server on 127.0.0.1 and a free port that speaks the
 * worker's protocol (`docs/archive/PLAN_2-7.md` "작업 서버의 규약") closely enough to catch a client's mistakes: the job states and
 * their transitions, 409 for a call in the wrong state, 400 for an undeclared file, 411 for an upload without
 * `Content-Length`, the outputs list and one download per file, cancel, delete (then 404). Switches let a test fail a
 * job, hold it queued or running, advance its frame, answer chosen calls with an error status, hang or drop them, stall
 * a download, lie about an output's size, list hostile output names and restart the worker. Every request is logged.
 *
 * Every answer closes its connection (`Connection: close`), so a test can wait for {@link FakeWorker.openConnections}
 * to reach zero and see that the client let every connection go.
 *
 * @module @cs/blender/testing/fake-worker
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";

/** A job as the fake keeps it. */
export interface FakeJob {
  id: string;
  state: "created" | "queued" | "running" | "done" | "failed" | "cancelled";
  script: string | null;
  settings: Record<string, unknown>;
  /** The declared file names. */
  files: string[];
  uploaded: Map<string, Buffer>;
  frame: number | null;
  frameStart: number;
  frameEnd: number;
  outputs: Array<{ name: string; bytes: Buffer }>;
  error: string | null;
  log: string | null;
  recoveryState: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Whether `POST /cancel` was called for it. */
  cancelCalled: boolean;
}

/** One request the fake received. */
export interface FakeRequest {
  method: string;
  /** The path below the base path. */
  path: string;
  contentLength: string | null;
  transferEncoding: string | null;
  /** The bytes of the body the fake read; 0 when it did not read one. */
  bodyBytes: number;
}

/** What a chosen call does instead of its normal answer. */
export type FakeAction =
  | { status: number; body?: unknown; raw?: string; headers?: Record<string, string> }
  | "hang"
  | "drop"
  | "stall";

/** A fault: calls whose method and path match get `action`, `times` times (always when absent). */
export interface FakeFault {
  method?: string;
  path: RegExp;
  action: FakeAction;
  times?: number;
}

/** What a started job does. */
export type FakeMode =
  | { kind: "finish" }
  | { kind: "hold-queued" }
  | { kind: "hold-running" }
  | { kind: "fail"; error: string; log?: string };

/** Options of the fake. */
export interface FakeWorkerOptions {
  /** A base path the protocol lives under, such as `/blender`. */
  basePath?: string;
  /** The Blender version it reports. */
  blender?: string;
}

/** The fake worker. */
export class FakeWorker {
  /** The address to configure, with the base path. */
  readonly url: string;
  /** Every request, in arrival order. */
  readonly requests: FakeRequest[] = [];
  /** The jobs, including the ended ones; a deleted job leaves the map. */
  readonly jobs = new Map<string, FakeJob>();
  /** The IDs of the deleted jobs. */
  readonly deleted: string[] = [];
  /** Faults, checked in order. */
  faults: FakeFault[] = [];
  /** What a started job does; `finish` by default. */
  mode: FakeMode = { kind: "finish" };
  /** The outputs a finished job gets; by default from its settings (one `output.mp4`, or one png per frame). */
  makeOutputs: ((job: FakeJob) => Array<{ name: string; bytes: Buffer }>) | null = null;
  /** Listed sizes that differ from the bytes sent, by output name. */
  readonly lies = new Map<string, number>();
  /** Entries added to every outputs list; they cannot be downloaded. */
  extraOutputs: Array<{ name: string; size: number }> = [];
  /** Downloads are sent without `Content-Length` (chunked). */
  chunkedDownloads = false;
  /** `/capabilities` lists `renderBackends` instead of `engines` and `devices`. */
  listBackends: Array<string | { engine: string; device: string; available?: boolean }> | null =
    null;
  /** `/health` answers 503 with `{ok: false}`. */
  unhealthy = false;
  /** The range a job that asks for none gets, as a `.blend` file's own range would be. */
  fileRange = { start: 1, end: 48 };
  /** Job reads leave out the range (`null`) until the job is done. */
  rangeOnlyWhenDone = false;

  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private readonly basePath: string;
  private readonly blender: string;
  /** Responses left open by a `hang` or `stall`, ended when the fake closes. */
  private readonly held = new Set<ServerResponse>();

  private constructor(server: Server, port: number, options: FakeWorkerOptions) {
    this.server = server;
    this.basePath = (options.basePath ?? "").replace(/\/+$/, "");
    this.blender = options.blender ?? "5.3.0";
    this.url = `http://127.0.0.1:${String(port)}${this.basePath}`;
    server.on("connection", (socket: Socket) => {
      this.sockets.add(socket);
      socket.on("close", () => {
        this.sockets.delete(socket);
      });
    });
  }

  /**
   * Start a fake on a free port.
   * @param options - a base path and the reported Blender version.
   * @returns the running fake.
   */
  static async start(options: FakeWorkerOptions = {}): Promise<FakeWorker> {
    let fake: FakeWorker | null = null;
    const server = createServer((request, response) => {
      if (fake === null) {
        response.statusCode = 503;
        response.end();
        return;
      }
      fake.handle(request, response).catch(() => {
        response.destroy();
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    fake = new FakeWorker(server, address.port, options);
    return fake;
  }

  /** @returns the connections that are open now. */
  openConnections(): number {
    return this.sockets.size;
  }

  /** @returns the requests with this method whose path matches. */
  calls(method: string, path: RegExp = /.*/): FakeRequest[] {
    return this.requests.filter((entry) => entry.method === method && path.test(entry.path));
  }

  /** @returns the only job; throws when there is not exactly one. */
  only(): FakeJob {
    const all = [...this.jobs.values()];
    const [job, ...rest] = all;
    if (job === undefined || rest.length > 0) throw new Error(`${String(all.length)} jobs`);
    return job;
  }

  /** Let held jobs go on: a queued one runs, a running one finishes (or fails, by the mode then). */
  release(id?: string): void {
    for (const job of this.jobs.values()) {
      if (id !== undefined && job.id !== id) continue;
      if (job.state === "queued") this.run(job, true);
      else if (job.state === "running") this.finish(job);
    }
  }

  /** Set a running job's frame. */
  advance(id: string, frame: number): void {
    const job = this.jobs.get(id);
    if (job !== undefined) job.frame = frame;
  }

  /** End a queued or running job as cancelled, as another client would. */
  cancelOnWorker(id: string): void {
    const job = this.jobs.get(id);
    if (job !== undefined && (job.state === "queued" || job.state === "running")) {
      job.state = "cancelled";
      job.finishedAt = new Date().toISOString();
    }
  }

  /** A restart: every queued or running job becomes failed and interrupted. */
  restart(): void {
    for (const job of this.jobs.values()) {
      if (job.state !== "queued" && job.state !== "running") continue;
      job.state = "failed";
      job.recoveryState = "interrupted";
      job.error = "The worker restarted while the job was active; explicit retry required.";
      job.finishedAt = new Date().toISOString();
    }
  }

  /**
   * Read on (and drop) the bodies of the requests a `hang` holds. A held upload is not read, so its socket does not
   * see the client close it; after this it does, and a test can wait for the connection to close.
   */
  resumeHeld(): void {
    for (const response of this.held) response.req.resume();
  }

  /** Stop the server and every connection. */
  async close(): Promise<void> {
    for (const response of this.held) response.destroy();
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
  }

  /** A queued job runs, and ends at once unless the mode holds it running (and `release` did not let it go). */
  private run(job: FakeJob, released = false): void {
    job.state = "running";
    job.startedAt = new Date().toISOString();
    job.frame = job.frameStart;
    if (this.mode.kind === "hold-running" && !released) return;
    this.finish(job);
  }

  /** A running job ends by the mode: failed, or done with its outputs. */
  private finish(job: FakeJob): void {
    job.finishedAt = new Date(Date.parse(job.startedAt ?? job.createdAt) + 1500).toISOString();
    if (this.mode.kind === "fail") {
      job.state = "failed";
      job.error = this.mode.error;
      job.log = this.mode.log ?? null;
      return;
    }
    job.state = "done";
    job.frame = job.frameEnd;
    job.outputs = this.makeOutputs?.(job) ?? defaultOutputs(job);
  }

  /** The job as `GET /jobs/{id}` shows it. */
  private view(job: FakeJob): Record<string, unknown> {
    return {
      id: job.id,
      createdAt: job.createdAt,
      task: "render",
      settings: job.settings,
      stage: job.state,
      state: job.state,
      output: job.settings["output"] ?? "mp4",
      outputs: this.listing(job),
      frame: job.frame,
      ...(this.rangeOnlyWhenDone && job.state !== "done"
        ? { frameStart: null, frameEnd: null }
        : { frameStart: job.frameStart, frameEnd: job.frameEnd }),
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      error: job.error,
      log: job.log,
      ...(job.recoveryState === null ? {} : { recoveryState: job.recoveryState }),
    };
  }

  private listing(job: FakeJob): Array<{ name: string; size: number }> {
    return [
      ...job.outputs.map((output) => ({
        name: output.name,
        size: this.lies.get(output.name) ?? output.bytes.byteLength,
      })),
      ...(job.state === "done" ? this.extraOutputs : []),
    ];
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader("connection", "close");
    const method = request.method ?? "GET";
    const full = new URL(request.url ?? "/", "http://fake").pathname;
    const entry: FakeRequest = {
      method,
      path: full.startsWith(this.basePath) ? full.slice(this.basePath.length) : full,
      contentLength: request.headers["content-length"] ?? null,
      transferEncoding: request.headers["transfer-encoding"] ?? null,
      bodyBytes: 0,
    };
    this.requests.push(entry);
    if (!full.startsWith(`${this.basePath}/`)) {
      send(response, 404, { error: "not found" });
      return;
    }
    const path = entry.path;
    const fault = this.faultFor(method, path);
    if (fault !== null) {
      if (fault === "hang") {
        this.held.add(response);
        return;
      }
      if (fault === "drop") {
        request.socket.destroy();
        return;
      }
      if (fault !== "stall") {
        for (const [name, value] of Object.entries(fault.headers ?? {}))
          response.setHeader(name, value);
        if (fault.raw !== undefined) {
          response.statusCode = fault.status;
          response.end(fault.raw);
        } else {
          send(response, fault.status, fault.body ?? { error: `fault ${String(fault.status)}` });
        }
        return;
      }
    }

    if (method === "GET" && path === "/health") {
      const busy = [...this.jobs.values()].some((job) => job.state === "running");
      const queued = [...this.jobs.values()].filter((job) => job.state === "queued").length;
      send(response, this.unhealthy ? 503 : 200, {
        ok: !this.unhealthy,
        blender: this.blender,
        busy,
        queued,
      });
      return;
    }
    if (method === "GET" && path === "/capabilities") {
      send(response, 200, {
        apiVersion: 2,
        blender: this.blender,
        ...(this.listBackends === null
          ? { engines: ["CYCLES", "BLENDER_EEVEE"], devices: ["CPU", "GPU"] }
          : { renderBackends: this.listBackends }),
        outputs: ["mp4", "png", "exr", "exr_multilayer"],
        limits: { maxLongSide: 3840, maxShortSide: 2160, maxSamples: 4096, maxFrames: 10000 },
      });
      return;
    }
    if (method === "POST" && path === "/jobs") {
      await this.create(request, response, entry);
      return;
    }
    const match = /^\/jobs\/([^/]+)(?:\/(files|outputs|start|cancel)(?:\/([^/]+))?)?$/.exec(path);
    if (match === null) {
      send(response, 404, { error: "not found" });
      return;
    }
    const [, id = "", part, rawName] = match;
    const name = rawName === undefined ? undefined : decodeURIComponent(rawName);
    const job = this.jobs.get(id);
    if (job === undefined) {
      const gone = this.deleted.includes(id);
      if (gone && method === "POST" && part === "cancel") {
        send(response, 410, { error: "job was deleted" });
      } else {
        send(response, 404, { error: "unknown job" });
      }
      return;
    }
    if (method === "GET" && part === undefined) {
      send(response, 200, this.view(job));
      return;
    }
    if (method === "DELETE" && part === undefined) {
      this.jobs.delete(id);
      this.deleted.push(id);
      response.statusCode = 204;
      response.end();
      return;
    }
    if (method === "PUT" && part === "files" && name !== undefined) {
      await this.upload(job, name, request, response, entry);
      return;
    }
    if (method === "POST" && part === "start") {
      if (job.state !== "created") {
        send(response, 409, { error: "job was already started" });
        return;
      }
      const missing = job.files.filter((file) => !job.uploaded.has(file));
      if (missing.length > 0) {
        send(response, 409, { error: `files not uploaded: ${missing.join(", ")}` });
        return;
      }
      job.state = "queued";
      send(response, 202, { id: job.id, state: "queued" });
      setImmediate(() => {
        if (job.state !== "queued" || this.mode.kind === "hold-queued") return;
        this.run(job);
      });
      return;
    }
    if (method === "POST" && part === "cancel") {
      job.cancelCalled = true;
      if (job.state === "done" || job.state === "failed" || job.state === "cancelled") {
        send(response, 409, { error: "job already finished" });
        return;
      }
      job.state = "cancelled";
      job.finishedAt = new Date().toISOString();
      send(response, 200, this.view(job));
      return;
    }
    if (method === "GET" && part === "outputs" && name === undefined) {
      send(response, 200, { output: job.settings["output"] ?? "mp4", outputs: this.listing(job) });
      return;
    }
    if (method === "GET" && part === "outputs" && name !== undefined) {
      if (job.state !== "done") {
        send(response, 409, { error: "job is not done" });
        return;
      }
      const output = job.outputs.find((candidate) => candidate.name === name);
      if (output === undefined) {
        send(response, 404, { error: "unknown output" });
        return;
      }
      response.statusCode = 200;
      response.setHeader("content-type", name.endsWith(".mp4") ? "video/mp4" : "image/png");
      if (fault === "stall") {
        // Half the bytes, then nothing.
        response.setHeader("content-length", String(output.bytes.byteLength));
        response.write(
          output.bytes.subarray(0, Math.max(1, Math.floor(output.bytes.byteLength / 2))),
        );
        this.held.add(response);
        return;
      }
      if (this.chunkedDownloads) {
        // A write before the end: Node then sends the body chunked, without a length.
        response.write(output.bytes);
        response.end();
        return;
      }
      response.setHeader("content-length", String(output.bytes.byteLength));
      response.end(output.bytes);
      return;
    }
    send(response, 405, { error: "method not allowed" });
  }

  /** The action of the first matching fault, counting it down. */
  private faultFor(method: string, path: string): FakeAction | null {
    for (const fault of this.faults) {
      if (fault.method !== undefined && fault.method !== method) continue;
      if (!fault.path.test(path)) continue;
      if (fault.times !== undefined) {
        if (fault.times <= 0) continue;
        fault.times -= 1;
      }
      return fault.action;
    }
    return null;
  }

  private async create(
    request: IncomingMessage,
    response: ServerResponse,
    entry: FakeRequest,
  ): Promise<void> {
    if (request.headers["content-length"] === undefined) {
      send(response, 411, { error: "Content-Length is required" });
      return;
    }
    const body = await readBody(request, 512 * 1024);
    entry.bodyBytes = body?.byteLength ?? 0;
    if (body === null) {
      send(response, 413, { error: "request body is too large" });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString("utf8"));
    } catch {
      send(response, 400, { error: "body is not JSON" });
      return;
    }
    if (!isRecord(parsed) || !isRecord(parsed["settings"]) || !Array.isArray(parsed["files"])) {
      send(response, 400, { error: "settings and files are required" });
      return;
    }
    const files: string[] = [];
    for (const file of parsed["files"]) {
      if (
        typeof file !== "string" ||
        !/^[A-Za-z0-9._-]{1,120}$/.test(file) ||
        files.includes(file)
      ) {
        send(response, 400, { error: "invalid file name" });
        return;
      }
      files.push(file);
    }
    const script = parsed["script"];
    if (script !== undefined && typeof script !== "string") {
      send(response, 400, { error: "script must be a string" });
      return;
    }
    if (typeof script === "string" && Buffer.byteLength(script) > 200 * 1024) {
      send(response, 413, { error: "script is too large" });
      return;
    }
    const settings = parsed["settings"];
    const start = settings["frameStart"];
    const end = settings["frameEnd"];
    const id = randomBytes(16).toString("hex");
    this.jobs.set(id, {
      id,
      state: "created",
      script: typeof script === "string" ? script : null,
      settings,
      files,
      uploaded: new Map(),
      frame: null,
      frameStart: typeof start === "number" ? start : this.fileRange.start,
      frameEnd: typeof end === "number" ? end : this.fileRange.end,
      outputs: [],
      error: null,
      log: null,
      recoveryState: null,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      cancelCalled: false,
    });
    send(response, 201, { id });
  }

  private async upload(
    job: FakeJob,
    name: string,
    request: IncomingMessage,
    response: ServerResponse,
    entry: FakeRequest,
  ): Promise<void> {
    if (job.state !== "created") {
      send(response, 409, { error: "files can be uploaded only before the job starts" });
      return;
    }
    if (!job.files.includes(name)) {
      send(response, 400, { error: "file was not declared" });
      return;
    }
    if (
      request.headers["content-length"] === undefined ||
      request.headers["transfer-encoding"] !== undefined
    ) {
      send(response, 411, { error: "Content-Length is required" });
      return;
    }
    const body = await readBody(request, 64 * 1024 * 1024);
    if (body === null) {
      send(response, 413, { error: "file is too large" });
      return;
    }
    entry.bodyBytes = body.byteLength;
    job.uploaded.set(name, body);
    response.statusCode = 204;
    response.end();
  }
}

/**
 * @param job - a job that finished.
 * @returns one `output.mp4` for an mp4 job, else one `frame_<nnnn>.png` per frame of its range.
 */
function defaultOutputs(job: FakeJob): Array<{ name: string; bytes: Buffer }> {
  if (job.settings["output"] !== "png") {
    return [{ name: "output.mp4", bytes: Buffer.from(`fake mp4 of job ${job.id}`) }];
  }
  const outputs: Array<{ name: string; bytes: Buffer }> = [];
  for (let frame = job.frameStart; frame <= job.frameEnd; frame += 1) {
    outputs.push({
      name: `frame_${String(frame).padStart(4, "0")}.png`,
      bytes: Buffer.from(`fake png frame ${String(frame)}`),
    });
  }
  return outputs;
}

/**
 * @param value - any value.
 * @returns whether it is a plain object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param response - an answer.
 * @param status - its status.
 * @param body - its JSON body.
 */
function send(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.setHeader("content-length", String(Buffer.byteLength(text)));
  response.end(text);
}

/**
 * @param request - a request.
 * @param limit - the most bytes to take.
 * @returns its body, or null when it is longer than `limit`.
 */
async function readBody(request: IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    if (!Buffer.isBuffer(chunk)) continue;
    size += chunk.byteLength;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
