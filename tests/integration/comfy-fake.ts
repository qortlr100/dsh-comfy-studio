// A fake ComfyUI HTTP server for the tests of the server registry and its settings screen: it
// answers `/system_stats` and `/models/<folder>` on 127.0.0.1 and can be made to want a bearer
// key. Shared by `comfy-servers.test.ts` and `settings-view.test.ts`.

import { createServer, type IncomingHttpHeaders, type Server } from "node:http";

export const FAKE_VERSION = "0.3.99-cs-test";
export const FAKE_DEVICE = "cuda:0 CS Test GPU";
/** The files the fake lists, by model folder. */
export const FAKE_MODELS: Readonly<Record<string, readonly string[]>> = {
  loras: ["style/cs-test-a.safetensors", "cs-test-b.safetensors"],
  checkpoints: ["cs-test-base.safetensors"],
};

/** A fake ComfyUI server. */
export interface FakeComfy {
  readonly url: string;
  /** The bearer key the server wants; null takes every request. */
  key: string | null;
  /** The headers of every request it got. */
  readonly seen: IncomingHttpHeaders[];
  /** While true, `/system_stats` is not answered until `release()` (a slow server). */
  hold: boolean;
  /** Stop holding and answer every held request. */
  release(): void;
  close(): Promise<void>;
}

/**
 * @param server - a server that has not started listening.
 * @returns the port it listens on, on 127.0.0.1.
 */
export async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No port.");
  return address.port;
}

/**
 * Start the fake.
 * @returns the running fake.
 */
export async function startFakeComfy(): Promise<FakeComfy> {
  const seen: IncomingHttpHeaders[] = [];
  let key: string | null = null;
  let hold = false;
  const held: (() => void)[] = [];
  const release = (): void => {
    hold = false;
    for (const answer of held.splice(0)) answer();
  };
  const server = createServer((request, response) => {
    seen.push(request.headers);
    const send = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (key !== null && request.headers.authorization !== `Bearer ${key}`) {
      send(401, { error: "unauthorized" });
      return;
    }
    if (request.url === "/system_stats") {
      const answer = (): void => {
        send(200, {
          system: { os: "posix", python_version: "3.12.3", comfyui_version: FAKE_VERSION },
          devices: [{ name: FAKE_DEVICE, type: "cuda", vram_total: 1, vram_free: 1 }],
        });
      };
      if (hold) held.push(answer);
      else answer();
      return;
    }
    const folder = /^\/models\/([a-z_]+)$/.exec(request.url ?? "")?.[1];
    const files = folder === undefined ? undefined : FAKE_MODELS[folder];
    if (files !== undefined) {
      send(200, files);
      return;
    }
    send(404, { error: "not found" });
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/`,
    get key() {
      return key;
    },
    set key(value) {
      key = value;
    },
    seen,
    get hold() {
      return hold;
    },
    set hold(value) {
      hold = value;
    },
    release,
    close() {
      release();
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

/**
 * @returns an address nothing listens on: a port that was free a moment ago.
 */
export async function closedAddress(): Promise<string> {
  const server = createServer();
  const port = await listen(server);
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  return `http://127.0.0.1:${port}`;
}
