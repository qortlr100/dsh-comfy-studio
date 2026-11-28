/**
 * A fake OpenAI-compatible transcription endpoint for tests: a real HTTP server on a free local port that records the
 * headers and the multipart fields of each request and answers as the test says, or never answers.
 *
 * @module @cs/media/testing/transcribe-server
 */
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** The file part of a received request. */
export interface ReceivedFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}

/** One request the server received. */
export interface ReceivedRequest {
  method: string;
  /** The path with its query string. */
  path: string;
  headers: IncomingHttpHeaders;
  /** The text fields of the multipart body. */
  fields: Record<string, string>;
  /** The file field of the multipart body, or null when there was none. */
  file: ReceivedFile | null;
}

/**
 * How the server answers: a status, extra headers and a body (an object is sent as JSON), or `hang` to never answer.
 */
export type ServerAnswer =
  { status?: number; headers?: Record<string, string>; body: string | object } | "hang";

/** The running server. */
export interface TranscribeServer {
  /** `http://127.0.0.1:<port>/v1`. */
  baseURL: string;
  /** The requests so far, oldest first. */
  requests: ReceivedRequest[];
  /** How the next requests are answered; a JSON `{"text": ""}` by default. */
  answer: (request: ReceivedRequest) => ServerAnswer;
  /** @returns the next request that arrives, or the latest one when one has arrived and none was awaited yet. */
  received(): Promise<ReceivedRequest>;
  /** Stop listening and drop every open connection, also those of unanswered requests. */
  close(): Promise<void>;
}

/**
 * @param headers - the request's headers.
 * @param body - the request's body.
 * @returns its multipart fields; none when the body is not `multipart/form-data`.
 */
async function partsOf(
  headers: IncomingHttpHeaders,
  body: Buffer,
): Promise<Pick<ReceivedRequest, "fields" | "file">> {
  const fields: Record<string, string> = {};
  let file: ReceivedFile | null = null;
  const type = headers["content-type"] ?? "";
  if (!type.startsWith("multipart/form-data")) return { fields, file };
  const form = await new Response(new Uint8Array(body), {
    headers: { "content-type": type },
  }).formData();
  for (const [name, value] of form.entries()) {
    if (typeof value === "string") fields[name] = value;
    else
      file = {
        name: value.name,
        type: value.type,
        bytes: new Uint8Array(await value.arrayBuffer()),
      };
  }
  return { fields, file };
}

/**
 * @param response - the response to write.
 * @param answer - what to answer.
 */
function send(response: ServerResponse, answer: Exclude<ServerAnswer, "hang">): void {
  const text = typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body);
  response.writeHead(answer.status ?? 200, {
    "content-type": typeof answer.body === "string" ? "text/plain" : "application/json",
    ...answer.headers,
  });
  response.end(text);
}

/**
 * Start the server on a free port of 127.0.0.1.
 * @returns the running server.
 */
export async function startTranscribeServer(): Promise<TranscribeServer> {
  const waiting: ((request: ReceivedRequest) => void)[] = [];
  let unclaimed: ReceivedRequest | null = null;
  const handle: TranscribeServer = {
    baseURL: "",
    requests: [],
    answer: () => ({ body: { text: "" } }),
    received() {
      if (unclaimed !== null) {
        const request = unclaimed;
        unclaimed = null;
        return Promise.resolve(request);
      }
      return new Promise((resolve) => {
        waiting.push(resolve);
      });
    },
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      void (async () => {
        const parts = await partsOf(request.headers, Buffer.concat(chunks));
        const received: ReceivedRequest = {
          method: request.method ?? "",
          path: request.url ?? "",
          headers: request.headers,
          ...parts,
        };
        handle.requests.push(received);
        const waiter = waiting.shift();
        if (waiter === undefined) unclaimed = received;
        else waiter(received);
        const answer = handle.answer(received);
        if (answer !== "hang") send(response, answer);
      })();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The server has no port.");
  const { port }: AddressInfo = address;
  handle.baseURL = `http://127.0.0.1:${String(port)}/v1`;
  return handle;
}
