/**
 * A fake SearXNG for the tests: a real HTTP server on a free local port.
 *
 * @module @cs/web-search/testing/server
 */
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { onTestFinished } from "vitest";

/** What the fake server does with a request. */
export type Handler = (request: IncomingMessage, response: ServerResponse) => void;

/** A running fake server. */
export interface FakeServer {
  /** The server's address without a trailing slash, such as `http://127.0.0.1:41234`. */
  readonly origin: string;
  /** The request targets (path and query) it received, in order. */
  readonly targets: string[];
  /** The `accept` headers it received, in order. */
  readonly accepts: (string | undefined)[];
}

/**
 * Start a fake server that is closed when the test finishes.
 * @param handler - what it answers.
 * @returns the server.
 */
export async function startServer(handler: Handler): Promise<FakeServer> {
  const targets: string[] = [];
  const accepts: (string | undefined)[] = [];
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer((request, response) => {
    targets.push(request.url ?? "");
    accepts.push(request.headers.accept);
    handler(request, response);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address: string | AddressInfo | null = server.address();
  if (address === null || typeof address === "string") throw new Error("The server has no port.");
  return { origin: `http://127.0.0.1:${String(address.port)}`, targets, accepts };
}

/**
 * @returns the address of a local port that was free a moment ago and has no server: a connection to it is refused.
 */
export async function unusedOrigin(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address: string | AddressInfo | null = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string") throw new Error("The server has no port.");
  return `http://127.0.0.1:${String(address.port)}`;
}

/**
 * @param body - the JSON to answer with.
 * @param status - the HTTP status.
 * @returns a handler that answers every request with it.
 */
export function json(body: unknown, status = 200): Handler {
  return (_request, response) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
}
