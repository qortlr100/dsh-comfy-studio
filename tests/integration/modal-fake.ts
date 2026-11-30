// A fake Modal gateway for the integration tests (stage 4-3, docs/archive/PLAN_4-3.md). It answers on
// 127.0.0.1, under a GPU profile path, the way `ModalClient` (`packages/comfy/src/modal/client.ts`)
// talks to the gateway, as far as that client, the RunPod job parsers it shares
// (`packages/comfy/src/runpod/protocol.ts`) and their unit tests show the wire format; no real
// gateway was consulted (미확인):
//
//   - the proxy token in `Modal-Key` and `Modal-Secret` headers (401 otherwise);
//   - `GET /health` (never wakes a GPU), `GET /object_info` (the worker's snapshot, with an ETag
//     and 304), `GET /inputs`, `PUT /inputs/<name>`, `GET /files/input/<name>`;
//   - `POST /run {input:{workflow}}` → `{id}` (a `fc-…` call id); the gateway does not validate
//     the graph, the worker does;
//   - `GET /status/{id}` in RunPod's job shapes: `IN_QUEUE` through the cold start, `IN_PROGRESS`
//     with `{node, value, max}`, `COMPLETED` with `{images: [{node_id, filename, type: "volume",
//     data: <volume path>}]}`, `FAILED` with `error`, `CANCELLED`; 404 for a call it does not know;
//   - `POST /cancel/{id}` → the status after it;
//   - `GET` and `DELETE /files/output/<volume path>`, `DELETE /jobs/{id}`.
//
// A run takes `coldStartMs` queued, then `steps` progress steps on the sampler (or the first node),
// then writes one file per output node to the volume. Nothing is computed.

import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { fakeOutput } from "@cs/catalog/testing/fake-provider";
import { FAKE_DEVICE, FAKE_VERSION, listen, objectInfoCatalog } from "./comfy-fake.ts";

/** The GPU profile path of the fake's address. */
export const MODAL_PROFILE = "gpu-a";

/** How the fake's runs behave. Every field has a default; change them with `FakeModal.script`. */
export interface ModalScript {
  /** Milliseconds a run waits `IN_QUEUE`, as for a GPU cold start; default 60. */
  coldStartMs: number;
  /** Milliseconds between two progress steps; default 20. */
  stepDelayMs: number;
  /** Progress steps of one run; default 3. */
  steps: number;
  /** While true a run waits `IN_PROGRESS` before its steps, until `release()`. Read live. */
  hold: boolean;
  /** When set, a run ends `FAILED` with this error after its steps, as a worker whose ComfyUI refused the graph. */
  failRun?: string | undefined;
  /** When set, `POST /run` answers 400 with this `detail`: the gateway refused the request. */
  rejectRun?: string | undefined;
  /** When false the volume has no snapshot yet: `/object_info` answers 404. Default true. */
  snapshot: boolean;
}

/** A call the gateway took. */
export interface ModalCall {
  id: string;
  workflow: Record<string, { class_type: string; inputs: Record<string, unknown> }>;
}

/** A fake Modal gateway. */
export interface FakeModal {
  /** What the user registers: the gateway with the profile path. */
  readonly url: string;
  /** The proxy token as the user stores it, `<id>:<secret>`. */
  readonly token: string;
  readonly tokenId: string;
  readonly tokenSecret: string;
  script(changes: Partial<ModalScript>): void;
  /** Stop holding and let every held run go on. */
  release(): void;
  /** Every call `POST /run` took, in order. */
  readonly calls: ModalCall[];
  /** The call ids `POST /cancel` was asked about, in order. */
  readonly cancels: string[];
  /** Every `PUT /inputs/<name>`: the name and the byte length. */
  readonly uploads: { name: string; bytes: number }[];
  /** The volume paths `GET /files/output` served, in order. */
  readonly views: string[];
  /** The volume paths `DELETE /files/output` removed, in order. */
  readonly deletedFiles: string[];
  /** The call ids `DELETE /jobs` removed, in order. */
  readonly deletedJobs: string[];
  /** Every request, as `METHOD /path` under the profile (no query), in order. */
  readonly requests: string[];
  /** The headers of every request. */
  readonly seen: IncomingHttpHeaders[];
  /** How many requests were refused for a missing or wrong token. */
  readonly unauthorized: number;
  close(): Promise<void>;
}

/** Where a call stands. */
type Status = "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED" | "FAILED" | "CANCELLED";

interface Job {
  call: ModalCall;
  status: Status;
  progress: { node: string; value: number; max: number } | null;
  error: string | null;
  images: { node_id: string; filename: string; subfolder: string; type: string; data: string }[];
}

const OUTPUT_CLASSES = new Set(["SaveImage", "PreviewImage"]);
const SNAPSHOT_ETAG = '"cs-snapshot-1"';

/**
 * Start the fake.
 * @param options - the starting script.
 * @returns the running fake.
 */
export async function startFakeModal(options: Partial<ModalScript> = {}): Promise<FakeModal> {
  const tokenId = "ak-cs-fake-modal-id";
  const tokenSecret = "as-cs-fake-modal-secret-0001";
  const script: ModalScript = {
    coldStartMs: 60,
    stepDelayMs: 20,
    steps: 3,
    hold: false,
    snapshot: true,
    ...options,
  };
  const calls: ModalCall[] = [];
  const cancels: string[] = [];
  const uploads: { name: string; bytes: number }[] = [];
  const views: string[] = [];
  const deletedFiles: string[] = [];
  const deletedJobs: string[] = [];
  const requests: string[] = [];
  const seen: IncomingHttpHeaders[] = [];
  let unauthorized = 0;
  let closed = false;
  const isClosed = (): boolean => closed;
  const jobs = new Map<string, Job>();
  const volume = new Map<string, Uint8Array>();
  const inputs = new Map<string, Uint8Array>();

  const wakers = new Set<() => void>();
  const wake = (): void => {
    for (const waker of wakers) waker();
  };
  const sleep = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        wakers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      wakers.add(done);
    });
  const waitFor = async (until: () => boolean): Promise<void> => {
    while (!until() && !isClosed()) {
      await new Promise<void>((resolve) => {
        const done = (): void => {
          wakers.delete(done);
          resolve();
        };
        wakers.add(done);
      });
    }
  };

  /** The worker's life of one call; it stops as soon as the call is cancelled. */
  async function execute(job: Job, plan: ModalScript): Promise<void> {
    const graph = job.call.workflow;
    const order = Object.keys(graph).toSorted((a, b) => Number(a) - Number(b));
    const worker = order.find((id) => graph[id]?.class_type === "KSampler") ?? order[0] ?? "1";
    const stopped = (): boolean => job.status === "CANCELLED" || closed;
    await sleep(plan.coldStartMs);
    if (stopped()) return;
    job.status = "IN_PROGRESS";
    job.progress = { node: worker, value: 0, max: plan.steps };
    await waitFor(() => !script.hold || stopped());
    for (let value = 1; value <= plan.steps; value++) {
      if (stopped()) return;
      await sleep(plan.stepDelayMs);
      if (stopped()) return;
      job.progress = { node: worker, value, max: plan.steps };
    }
    if (plan.failRun !== undefined) {
      job.status = "FAILED";
      job.error = plan.failRun;
      return;
    }
    const outputs = order.filter((id) => OUTPUT_CLASSES.has(graph[id]?.class_type ?? ""));
    for (const id of outputs.length > 0 ? outputs : [order.at(-1) ?? "1"]) {
      const filename = `fake-modal-${calls.indexOf(job.call)}-${id}-1.png`;
      const data = `${job.call.id}/${filename}`;
      volume.set(data, fakeOutput(filename));
      job.images.push({ node_id: id, filename, subfolder: "", type: "volume", data });
    }
    job.status = "COMPLETED";
  }

  /** The `/status` answer of a call. */
  function statusOf(job: Job): Record<string, unknown> {
    const base = { id: job.call.id, status: job.status };
    switch (job.status) {
      case "IN_PROGRESS":
        return job.progress === null ? base : { ...base, output: job.progress };
      case "COMPLETED":
        return { ...base, output: { images: job.images } };
      case "FAILED":
        return { ...base, error: job.error };
      default:
        return base;
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://fake.invalid");
    const method = request.method ?? "GET";
    const prefix = `/${MODAL_PROFILE}`;
    const path = url.pathname.startsWith(`${prefix}/`) ? url.pathname.slice(prefix.length) : null;
    requests.push(`${method} ${path ?? url.pathname}`);
    seen.push(request.headers);
    if (
      request.headers["modal-key"] !== tokenId ||
      request.headers["modal-secret"] !== tokenSecret
    ) {
      unauthorized++;
      sendJson(response, 401, { detail: "missing or invalid proxy credentials" });
      return;
    }
    if (path === null) {
      sendJson(response, 404, { detail: "unknown profile" });
      return;
    }

    if (path === "/health" && method === "GET") {
      sendJson(response, 200, {
        gpu: "CS-FAKE-GPU",
        highvram: true,
        snapshot: script.snapshot,
        worker: { image: "cs-test-image", comfyui_version: FAKE_VERSION, devices: [FAKE_DEVICE] },
      });
      return;
    }
    if (path === "/object_info" && method === "GET") {
      if (!script.snapshot) {
        sendJson(response, 404, { detail: "no snapshot" });
        return;
      }
      if (request.headers["if-none-match"] === SNAPSHOT_ETAG) {
        response.writeHead(304, { etag: SNAPSHOT_ETAG });
        response.end();
        return;
      }
      // The snapshot is what the worker saw when it started: the uploads come from `/inputs`.
      response.writeHead(200, { "content-type": "application/json", etag: SNAPSHOT_ETAG });
      response.end(JSON.stringify(objectInfoCatalog([])));
      return;
    }
    if (path === "/inputs" && method === "GET") {
      sendJson(response, 200, { files: ["cs-test-input.png", ...inputs.keys()] });
      return;
    }
    const input = /^\/inputs\/([^/]+)$/.exec(path)?.[1];
    if (input !== undefined && method === "PUT") {
      const name = decodeURIComponent(input);
      const bytes = await readBody(request);
      inputs.set(name, bytes);
      uploads.push({ name, bytes: bytes.length });
      sendJson(response, 200, { name });
      return;
    }
    const inputFile = /^\/files\/input\/([^/]+)$/.exec(path)?.[1];
    if (inputFile !== undefined && method === "GET") {
      const bytes = inputs.get(decodeURIComponent(inputFile));
      if (bytes === undefined) sendJson(response, 404, { detail: "no such file" });
      else sendBytes(response, bytes);
      return;
    }

    if (path === "/run" && method === "POST") {
      const body: unknown = parseJson(await readBody(request));
      const workflow = isRecord(body) && isRecord(body.input) ? body.input.workflow : null;
      if (script.rejectRun !== undefined) {
        sendJson(response, 400, { detail: script.rejectRun });
        return;
      }
      if (!isRecord(workflow)) {
        sendJson(response, 400, { detail: "input.workflow is required" });
        return;
      }
      const call: ModalCall = {
        id: `fc-${randomUUID().replaceAll("-", "").slice(0, 24)}`,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an API graph as the client sends it; the fake only reads class_type
        workflow: workflow as ModalCall["workflow"],
      };
      calls.push(call);
      const job: Job = { call, status: "IN_QUEUE", progress: null, error: null, images: [] };
      jobs.set(call.id, job);
      void execute(job, { ...script });
      sendJson(response, 200, { id: call.id });
      return;
    }
    const status = /^\/status\/([^/]+)$/.exec(path)?.[1];
    if (status !== undefined && method === "GET") {
      const job = jobs.get(decodeURIComponent(status));
      if (job === undefined) sendJson(response, 404, { detail: "call not found" });
      else sendJson(response, 200, statusOf(job));
      return;
    }
    const cancel = /^\/cancel\/([^/]+)$/.exec(path)?.[1];
    if (cancel !== undefined && method === "POST") {
      const id = decodeURIComponent(cancel);
      cancels.push(id);
      const job = jobs.get(id);
      if (job === undefined) {
        sendJson(response, 404, { detail: "call not found" });
        return;
      }
      if (job.status === "IN_QUEUE" || job.status === "IN_PROGRESS") {
        job.status = "CANCELLED";
        wake();
      }
      sendJson(response, 200, statusOf(job));
      return;
    }
    const output = /^\/files\/output\/(.+)$/.exec(path)?.[1];
    if (output !== undefined && (method === "GET" || method === "DELETE")) {
      const key = output.split("/").map(decodeURIComponent).join("/");
      const bytes = volume.get(key);
      if (bytes === undefined) {
        sendJson(response, 404, { detail: "no such file" });
        return;
      }
      if (method === "DELETE") {
        volume.delete(key);
        deletedFiles.push(key);
        sendJson(response, 200, { deleted: key });
      } else {
        views.push(key);
        sendBytes(response, bytes);
      }
      return;
    }
    const jobPath = /^\/jobs\/([^/]+)$/.exec(path)?.[1];
    if (jobPath !== undefined && method === "DELETE") {
      const id = decodeURIComponent(jobPath);
      deletedJobs.push(id);
      jobs.delete(id);
      sendJson(response, 200, { deleted: id });
      return;
    }
    sendJson(response, 404, { detail: "not found" });
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) sendJson(response, 500, { detail: String(error) });
      else response.end();
    });
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/${MODAL_PROFILE}`,
    token: `${tokenId}:${tokenSecret}`,
    tokenId,
    tokenSecret,
    script(changes) {
      Object.assign(script, changes);
      wake();
    },
    release() {
      script.hold = false;
      wake();
    },
    calls,
    cancels,
    uploads,
    views,
    deletedFiles,
    deletedJobs,
    requests,
    seen,
    get unauthorized() {
      return unauthorized;
    },
    close() {
      closed = true;
      wake();
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: Buffer): unknown {
  try {
    return JSON.parse(text.toString("utf8"));
  } catch {
    return null;
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

/** A volume file, as the gateway streams it: no media type of its own. */
function sendBytes(response: ServerResponse, bytes: Uint8Array): void {
  response.writeHead(200, {
    "content-type": "application/octet-stream",
    "content-length": bytes.length,
  });
  response.end(bytes);
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}
