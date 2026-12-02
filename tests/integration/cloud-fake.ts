// A fake Comfy Cloud for the integration tests (stage 4-3, docs/archive/PLAN_4-3.md). It answers on
// 127.0.0.1 the way `ComfyClient` with kind "cloud" (`packages/comfy/src/client.ts`) talks to Comfy
// Cloud, as far as that client and its unit tests (`client.test.ts`) show the wire format; the real
// service was not consulted (미확인):
//
//   - every route under `/api`, the key in an `X-API-Key` header (401 otherwise);
//   - `POST /api/prompt` with the key in `extra_data.api_key_comfy_org` too;
//   - `GET /api/job/{id}/status` → `{ status }` (`pending`, `in_progress`, `success`, `error` with
//     `error_message`, `cancelled`), and 404 for a job it does not know;
//   - `GET /api/history_v2/{id}` → `{ history: [{ prompt_id, outputs }] }`;
//   - `GET /api/view` → 302 to a signed address on another origin (the storage), which wants no key;
//   - `/api/queue`, `/api/interrupt`, `/api/upload/image`, `/api/object_info`, `/api/system_stats`
//     as a self-hosted ComfyUI answers them, and the model library (`/api/features`, `/api/assets`);
//   - the progress socket at `/ws?clientId=…&token=<key>` (no `/api`, the key in the query).
//
// The runs themselves are the fake ComfyUI's (`comfy-fake.ts`, its `engine`): this server checks
// the key and translates the routes, and tunnels the socket to the engine's `/ws`.

import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { listen, startFakeComfy, type FakeComfy, type FakeComfyOptions } from "./comfy-fake.ts";

/** The model the fake's account library holds; the loaders' choices get it merged in. */
export const CLOUD_LIBRARY_MODEL = "cs-cloud-library.safetensors";

/** A fake Comfy Cloud. */
export interface FakeCloud {
  /** What the user registers (the client adds `/api`). */
  readonly url: string;
  /** The API key it wants. */
  readonly key: string;
  /** The fake ComfyUI that runs the prompts: its script, prompts, uploads, interrupts, deletions and views. */
  readonly engine: FakeComfy;
  /** Every request, as `METHOD /path` (no query), in order. */
  readonly requests: string[];
  /** The headers of every request to the API. */
  readonly seen: IncomingHttpHeaders[];
  /** How many requests were refused for a missing or wrong key. */
  readonly unauthorized: number;
  /** How many prompts carried the key in `extra_data.api_key_comfy_org`. */
  readonly promptKeys: number;
  /** How many sockets were opened with the key as `token`. */
  readonly socketTokens: number;
  /** Every request to the storage origin, and whether it carried an `X-API-Key`. */
  readonly storage: { keyed: boolean }[];
  close(): Promise<void>;
}

/**
 * Start the fake.
 * @param key - the API key it wants.
 * @param options - the engine's starting script.
 * @returns the running fake.
 */
export async function startFakeCloud(
  key: string,
  options: FakeComfyOptions = {},
): Promise<FakeCloud> {
  const engine = await startFakeComfy(options);
  const enginePort = Number(new URL(engine.url).port);
  const requests: string[] = [];
  const seen: IncomingHttpHeaders[] = [];
  const storage: { keyed: boolean }[] = [];
  let unauthorized = 0;
  let promptKeys = 0;
  let socketTokens = 0;
  const tunnels = new Set<Duplex>();
  /** The signed addresses `/api/view` handed out: token → the engine's `/view` query. */
  const signed = new Map<string, string>();

  /** Ask the engine and answer with what it said. */
  async function forward(
    response: ServerResponse,
    method: string,
    path: string,
    body?: Buffer,
    contentType?: string,
  ): Promise<void> {
    const answer = await fetch(new URL(path, engine.url), {
      method,
      headers: contentType === undefined ? {} : { "content-type": contentType },
      ...(body === undefined || body.length === 0 ? {} : { body }),
    });
    const bytes = Buffer.from(await answer.arrayBuffer());
    response.writeHead(answer.status, {
      "content-type": answer.headers.get("content-type") ?? "application/json",
    });
    response.end(bytes);
  }

  /** The engine's history entry of a prompt, or null. */
  async function historyOf(id: string): Promise<Record<string, unknown> | null> {
    const answer = await fetch(new URL(`/history/${encodeURIComponent(id)}`, engine.url));
    const body: unknown = await answer.json();
    const entry = isRecord(body) ? body[id] : undefined;
    return isRecord(entry) ? entry : null;
  }

  /** Where a job stands, as Comfy Cloud's status route says it; null for a job it does not know. */
  async function jobStatus(id: string): Promise<Record<string, unknown> | null> {
    // Read `/queue` before `/history` (matching `ComfyClient.hasTrace`): the engine moves a
    // finished run from the queue into history synchronously under Node's event loop, so
    // reading history first could miss a run that finishes between the two HTTP reads.
    const queue: unknown = await (await fetch(new URL("/queue", engine.url))).json();
    const entry = await historyOf(id);
    if (entry !== null) {
      const status = isRecord(entry.status) ? entry.status : {};
      if (status.status_str === "success") return { status: "success" };
      const messages: unknown[] = Array.isArray(status.messages) ? status.messages : [];
      const named = (type: string): Record<string, unknown> | null => {
        for (const message of messages) {
          if (Array.isArray(message) && message[0] === type && isRecord(message[1])) {
            return message[1];
          }
        }
        return null;
      };
      if (named("execution_interrupted") !== null) return { status: "cancelled" };
      const error = named("execution_error");
      return {
        status: "error",
        error_message: typeof error?.exception_message === "string" ? error.exception_message : "",
      };
    }
    const holds = (field: string): boolean =>
      isRecord(queue) &&
      Array.isArray(queue[field]) &&
      queue[field].some((item: unknown) => Array.isArray(item) && item[1] === id);
    if (holds("queue_running")) return { status: "in_progress" };
    if (holds("queue_pending")) return { status: "pending" };
    // A job taken off the queue keeps its record, as a cancelled one.
    if (engine.deleted.includes(id)) return { status: "cancelled" };
    return null;
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://fake.invalid");
    const path = url.pathname;
    const method = request.method ?? "GET";
    requests.push(`${method} ${path}`);
    seen.push(request.headers);
    if (request.headers["x-api-key"] !== key) {
      unauthorized++;
      sendJson(response, 401, { message: "Unauthorized" });
      return;
    }
    if (!path.startsWith("/api/")) {
      sendJson(response, 404, { message: "not found" });
      return;
    }
    const route = path.slice("/api".length);
    const contentType = request.headers["content-type"];

    if (route === "/prompt" && method === "POST") {
      const body: unknown = parseJson(await readBody(request));
      const payload = isRecord(body) ? body : {};
      const extra = isRecord(payload.extra_data) ? payload.extra_data : {};
      if (extra.api_key_comfy_org === key) promptKeys++;
      // The engine gets what a self-hosted ComfyUI would: no key.
      const forwarded = Buffer.from(
        JSON.stringify({ prompt: payload.prompt, client_id: payload.client_id }),
      );
      await forward(response, "POST", "/prompt", forwarded, "application/json");
      return;
    }
    const job = /^\/job\/([^/]+)\/status$/.exec(route)?.[1];
    if (job !== undefined && method === "GET") {
      const status = await jobStatus(decodeURIComponent(job));
      if (status === null) sendJson(response, 404, { message: "job not found" });
      else sendJson(response, 200, status);
      return;
    }
    const history = /^\/history_v2\/([^/]+)$/.exec(route)?.[1];
    if (history !== undefined && method === "GET") {
      const id = decodeURIComponent(history);
      const entry = await historyOf(id);
      if (entry === null) sendJson(response, 404, { message: "job not found" });
      else sendJson(response, 200, { history: [{ prompt_id: id, outputs: entry.outputs }] });
      return;
    }
    if (route === "/view" && method === "GET") {
      const token = randomUUID();
      signed.set(token, url.search);
      response.writeHead(302, { location: `${storageUrl}signed/${token}` });
      response.end("moved");
      return;
    }
    if (route === "/features" && method === "GET") {
      sendJson(response, 200, { supports_model_type_tags: true });
      return;
    }
    if (route === "/assets" && method === "GET") {
      sendJson(response, 200, {
        assets: [
          {
            name: CLOUD_LIBRARY_MODEL,
            tags: ["models", "model_type:checkpoints"],
            loader_path: CLOUD_LIBRARY_MODEL,
          },
        ],
        has_more: false,
      });
      return;
    }
    if (
      (route === "/system_stats" && method === "GET") ||
      (route === "/object_info" && method === "GET") ||
      route === "/queue" ||
      (route === "/interrupt" && method === "POST") ||
      (route === "/upload/image" && method === "POST")
    ) {
      const body = method === "GET" ? undefined : await readBody(request);
      await forward(response, method, route, body, contentType);
      return;
    }
    sendJson(response, 404, { message: "not found" });
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) sendJson(response, 500, { message: String(error) });
      else response.end();
    });
  });

  // The progress socket: the key as `token`, then a tunnel to the engine's `/ws`.
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(request.url ?? "/", "http://fake.invalid");
    requests.push(`UPGRADE ${url.pathname}`);
    const wsKey = request.headers["sec-websocket-key"];
    if (url.pathname !== "/ws" || typeof wsKey !== "string") {
      socket.end("HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n");
      return;
    }
    if (url.searchParams.get("token") !== key) {
      unauthorized++;
      socket.end("HTTP/1.1 401 Unauthorized\r\nconnection: close\r\n\r\n");
      return;
    }
    socketTokens++;
    const clientId = url.searchParams.get("clientId") ?? "";
    const upstream: Socket = connect(enginePort, "127.0.0.1");
    upstream.write(
      [
        `GET /ws?clientId=${encodeURIComponent(clientId)} HTTP/1.1`,
        `host: 127.0.0.1:${enginePort}`,
        "upgrade: websocket",
        "connection: Upgrade",
        `sec-websocket-key: ${wsKey}`,
        "sec-websocket-version: 13",
        "",
        "",
      ].join("\r\n"),
    );
    if (head.length > 0) upstream.write(head);
    tunnels.add(socket);
    upstream.pipe(socket);
    socket.pipe(upstream);
    const end = (): void => {
      tunnels.delete(socket);
      upstream.destroy();
      socket.destroy();
    };
    upstream.on("error", end);
    upstream.on("close", end);
    socket.on("error", end);
    socket.on("close", end);
  });

  // The storage the signed addresses point to: another origin, no key wanted.
  const store = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://fake.invalid");
    storage.push({ keyed: request.headers["x-api-key"] !== undefined });
    const token = /^\/signed\/([^/]+)$/.exec(url.pathname)?.[1];
    const query = token === undefined ? undefined : signed.get(token);
    if (query === undefined) {
      sendJson(response, 404, { message: "no such object" });
      return;
    }
    forward(response, "GET", `/view${query}`).catch(() => {
      if (!response.headersSent) sendJson(response, 500, { message: "storage failed" });
      else response.end();
    });
  });

  const port = await listen(server);
  const storagePort = await listen(store);
  const storageUrl = `http://127.0.0.1:${storagePort}/`;
  return {
    url: `http://127.0.0.1:${port}`,
    key,
    engine,
    requests,
    seen,
    get unauthorized() {
      return unauthorized;
    },
    get promptKeys() {
      return promptKeys;
    },
    get socketTokens() {
      return socketTokens;
    },
    storage,
    async close() {
      for (const socket of tunnels) socket.destroy();
      tunnels.clear();
      await Promise.all(
        [server, store].map(
          (one) =>
            new Promise<void>((resolve) => {
              one.close(() => resolve());
              one.closeAllConnections();
            }),
        ),
      );
      await engine.close();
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

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}
