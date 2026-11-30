// What the ComfyUI provider tests share (comfy-provider.test.ts, first-goal.test.ts): the timing
// patch that makes a run quick, the routes of the signed-in page (servers, projects, workflows,
// generation records, the event stream) and the graphs the tests run on the fake ComfyUI server.

import { expect } from "vitest";
import type { Page } from "playwright-core";
import { SERVER_ROUTES } from "../../packages/comfy-servers/src/types.ts";
import { patchFile } from "./chat-rig.ts";

/** How long a run on the fake may take until it is over, in the tests' polls. */
export const RUN_TIMEOUT_MS = 20_000;

/** The server name the tests register. */
export const SERVER_NAME = "Desk GPU";

/**
 * A `--patch` file that lowers the provider's timings, so that a run notices the end of the fake's run (and a stop)
 * within a few tens of milliseconds. `cancelWaitMs` stays short too: a stop that finds the run still going waits that
 * long for the server's end state.
 * @param overrides - timings that replace these defaults.
 * @returns the patch file's path (removed by `removeTempFiles`).
 */
export function timingPatch(overrides: Record<string, number> = {}): string {
  return patchFile(
    [
      {
        id: "cs-comfy-provider",
        config: {
          pollFirstMs: 40,
          pollMaxMs: 80,
          pollRampMs: 1000,
          pollRetryMs: 100,
          cancelWaitMs: 4000,
          ...overrides,
        },
      },
    ],
    "timing.patch.yml",
  );
}

/** A text-to-image graph: a sampler takes the steps, a save node ends it. */
export const SAMPLER_GRAPH = {
  "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "cs-test-base.safetensors" } },
  "5": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 } },
  "6": { class_type: "CLIPTextEncode", inputs: { text: "a red fox", clip: ["4", 1] } },
  "7": { class_type: "CLIPTextEncode", inputs: { text: "blurry", clip: ["4", 1] } },
  "3": {
    class_type: "KSampler",
    inputs: {
      seed: 7,
      steps: 20,
      cfg: 7,
      sampler_name: "euler",
      scheduler: "normal",
      denoise: 1,
      model: ["4", 0],
      positive: ["6", 0],
      negative: ["7", 0],
      latent_image: ["5", 0],
    },
  },
  "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
  "9": { class_type: "SaveImage", inputs: { filename_prefix: "fox", images: ["8", 0] } },
};

/** A graph with an image input: the picture goes through to a save node. */
export const MEDIA_GRAPH = {
  "1": { class_type: "LoadImage", inputs: { image: "cs-test-input.png" } },
  "2": { class_type: "SaveImage", inputs: { filename_prefix: "echo", images: ["1", 0] } },
};

/** The two-node graph of the real-server test: no model, nothing left in the server's output folder. */
export const EMPTY_GRAPH = {
  "1": { class_type: "EmptyImage", inputs: { width: 64, height: 64, batch_size: 1, color: 0 } },
  "2": { class_type: "PreviewImage", inputs: { images: ["1", 0] } },
};

export interface Answer<T> {
  status: number;
  body: T;
}

/** GET a JSON route through the page. */
export function getJson<T>(page: Page, path: string): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}, { cache: "no-store" }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
}

/** POST JSON through the page. */
export function postJson<T>(page: Page, path: string, body: unknown): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: ${JSON.stringify(JSON.stringify(body))},
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
}

/** POST bytes through the page. */
export function postBytes<T>(page: Page, path: string, base64: string): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}, {
      method: "POST",
      body: Uint8Array.from(atob(${JSON.stringify(base64)}), (c) => c.charCodeAt(0)),
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
}

/** One server of the registry, as the routes list it. */
export interface WireServer {
  id: string;
  name: string;
  kind: string;
}

/**
 * Register a `local` server through the registry's route.
 * @param page - a signed-in page.
 * @param url - the fake's address.
 * @param name - the server's name.
 * @returns the saved server.
 */
export async function registerServer(
  page: Page,
  url: string,
  name: string = SERVER_NAME,
): Promise<WireServer> {
  const saved = await postJson<{ server: WireServer }>(page, SERVER_ROUTES.save, {
    draft: { name, kind: "local", base_url: url },
  });
  expect(saved.status).toBe(200);
  return saved.body.server;
}

/** One entry of `GET /api/cs/catalog`. */
export interface WireEntry {
  primitive: string;
  provider: string;
  target: string;
  description: string;
  facts: Record<string, unknown> | null;
  problem: string | null;
}

/** The catalog as the page reads it. */
export async function catalogOf(page: Page): Promise<WireEntry[]> {
  return (await getJson<WireEntry[]>(page, "/api/cs/catalog")).body;
}

/** A project made through the view API. */
export async function makeProject(page: Page, title: string): Promise<string> {
  const made = await postJson<{ id: string }>(page, "/api/cs/projects", { title });
  expect(made.status).toBe(200);
  return made.body.id;
}

/**
 * Make a workflow from a graph file, the way the workflow view does it.
 * @param page - a signed-in page.
 * @param project - the project's ID.
 * @param graph - the graph in ComfyUI's API format.
 * @param name - the file's name.
 * @returns the workflow's ID.
 */
export async function importWorkflow(
  page: Page,
  project: string,
  graph: unknown,
  name: string,
): Promise<string> {
  const staged = await postBytes<{ asset: string }>(
    page,
    `/api/cs/asset/stage?project=${project}&name=${encodeURIComponent(name)}.json&mime=${encodeURIComponent("application/json")}`,
    Buffer.from(JSON.stringify(graph)).toString("base64"),
  );
  expect(staged.status).toBe(200);
  const created = await postJson<{ id: string }>(page, "/api/cs/operation", {
    project,
    operation: "workflow.create",
    params: {},
    inputs: [{ role: "file", ref: staged.body.asset }],
    surface: "view",
  });
  expect(created.status).toBe(200);
  return created.body.id;
}

/** A record as the state lists it (the parts the tests read). */
export interface WireRecord {
  id: string;
  operation: string | null;
  status: string;
  actor: string;
  outputs: string[];
  error?: { code: string; message: string };
  report?: {
    runs?: Array<{
      run: string | null;
      outputs: string[];
      error?: { code: string; message: string };
    }>;
  };
}

/** What the tests read of `GET /api/cs/state`. */
export interface WireState {
  progress: Record<
    string,
    {
      label: string | null;
      step: { value: number; max: number } | null;
      part: { index: number; count: number } | null;
    }
  >;
  components: {
    proj: { records: WireRecord[]; proposals: Record<string, { id: string; status: string }> };
    asset: { items: Record<string, { origin: string; review: string }> };
    workflow: { items: Record<string, { id: string; graph: string; name: string }> };
    gen: { settings: { agent_run: boolean } };
  };
  /** The facts of every asset the state mentions; the media type lives here, not on the library item. */
  assets: Array<{ id: string; mime: string; name: string }>;
}

export function stateOf(page: Page, project: string): Promise<WireState> {
  return getJson<WireState>(page, `/api/cs/state?project=${project}`).then((answer) => answer.body);
}

/** The project's generation records, in order. */
export async function batchesOf(page: Page, project: string): Promise<WireRecord[]> {
  const state = await stateOf(page, project);
  return state.components.proj.records.filter((record) => record.operation === "gen.run");
}

/**
 * Start a `gen.run` as the user.
 * @param page - a signed-in page.
 * @param project - the project's ID.
 * @param params - the call's params.
 * @param inputs - the call's inputs.
 * @returns the answer: the pending record, or the refusal.
 */
export function startRun(
  page: Page,
  project: string,
  params: Record<string, unknown>,
  inputs: Array<{ role: string; ref: unknown }> = [],
): Promise<Answer<WireRecord & { error?: unknown; code?: string; message?: string }>> {
  return postJson(page, "/api/cs/operation", {
    project,
    operation: "gen.run",
    params,
    inputs,
    surface: "view",
  });
}

/** Wait until a record has ended and return it. */
export async function waitEnded(page: Page, project: string, record: string): Promise<WireRecord> {
  let found: WireRecord | undefined;
  await expect
    .poll(
      async () => {
        found = (await stateOf(page, project)).components.proj.records.find(
          (entry) => entry.id === record,
        );
        return found?.status;
      },
      { timeout: RUN_TIMEOUT_MS },
    )
    .toMatch(/^(done|failed|cancelled)$/);
  if (found === undefined) throw new Error("The record is not in the state.");
  return found;
}

/** One event of the stream, as the collector kept it. */
export interface StreamEvent {
  kind: string;
  data: Record<string, unknown> | null;
}

/**
 * Open the project's event stream in the page; the page keeps every event in `window.__csEvents`. The test reads
 * them with {@link eventsOf}. Call it once per page.
 */
export async function collectEvents(page: Page, project: string): Promise<void> {
  await page.evaluate(
    `new Promise((resolve) => {
      const events = [];
      window.__csEvents = events;
      const source = new EventSource("/cs/events?project=${project}");
      window.__csSource = source;
      for (const kind of ["ready", "record", "update", "line", "catalog", "progress"]) {
        source.addEventListener(kind, (event) => {
          let data = null;
          try { data = event.data ? JSON.parse(event.data) : null; } catch {}
          events.push({ kind, data });
          if (kind === "ready") resolve(undefined);
        });
      }
    })`,
  );
}

/** Every event the collector has seen so far. */
export function eventsOf(page: Page): Promise<StreamEvent[]> {
  return page.evaluate<StreamEvent[]>(`window.__csEvents.slice()`);
}

/** The bytes of an asset, read through the page. */
export async function assetBytes(page: Page, asset: string): Promise<Buffer> {
  const base64 = await page.evaluate<string>(
    `fetch("/api/cs/asset?id=${asset}").then(async (response) => {
      const bytes = new Uint8Array(await response.arrayBuffer());
      let text = "";
      for (const byte of bytes) text += String.fromCharCode(byte);
      return btoa(text);
    })`,
  );
  return Buffer.from(base64, "base64");
}
