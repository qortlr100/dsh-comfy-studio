// A fake ComfyUI HTTP server for the integration tests. It answers on 127.0.0.1:
//
//   - the registry side (`/system_stats`, `/models/<folder>`, a bearer key it can be made to want),
//     used by `comfy-servers.test.ts` and `settings-view.test.ts`;
//   - the execution side, as far as `ComfyClient` (kind "local", `packages/comfy/src/client.ts`)
//     needs it: `POST /prompt`, `/history`, `/queue`, `/interrupt`, `/view`, `/upload/image`,
//     `/object_info` and a hand-made `/ws`. A run executes the way a self-hosted ComfyUI does it,
//     one at a time in queue order, and its life is scripted (see `FakeScript`).
//
// What it simplifies: nothing is computed (a run walks the graph's nodes in id order, makes up
// the output files of the output nodes and takes `steps` progress steps on one node); a graph
// with no known output node takes its last node as the output (ComfyUI refuses it); no cache
// (`execution_cached` is always empty); no preview frames. Per-prompt `/ws` messages go only to
// the sockets whose `clientId` is the prompt's `client_id`, as ComfyUI does.

import { createHash, randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";
import { fakeOutput } from "@cs/catalog/testing/fake-provider";

export const FAKE_VERSION = "0.3.99-cs-test";
export const FAKE_DEVICE = "cuda:0 CS Test GPU";
/** The files the fake lists, by model folder. */
export const FAKE_MODELS: Readonly<Record<string, readonly string[]>> = {
  loras: ["style/cs-test-a.safetensors", "cs-test-b.safetensors"],
  checkpoints: ["cs-test-base.safetensors"],
};
/**
 * The safetensors metadata `/view_metadata/<folder>?filename=` answers, by folder and file (made-up values). Any other
 * file answers 404, as ComfyUI does for a file without metadata.
 */
export const FAKE_METADATA: Readonly<
  Record<string, Readonly<Record<string, Record<string, string>>>>
> = {
  loras: {
    "cs-test-b.safetensors": {
      ss_base_model_version: "sdxl_base_v1-0",
      ss_tag_frequency: '{"set":{"cstestword":2}}',
    },
  },
};

/** The path (inside the library) of the default saved workflow that holds a subgraph and a bypassed node. */
export const FAKE_SAVED_SUBGRAPH = "demo/subgraph.json";
/** The path of the default saved workflow that uses a node class the fake does not have. */
export const FAKE_SAVED_BROKEN = "broken/unknown-node.json";

const SUBGRAPH_ID = "6f1c2a40-0b7e-4c1d-9a55-3d2e8b1f7c90";

/**
 * The files the fake's workflow library holds from the start (UI format, made up). The first exercises a converter:
 * one subgraph (definition, instance, a widget input linked through the subgraph's input node), a bypassed node, links
 * as lists in the root graph and as objects in the definition, and widget values by position and by name. The
 * second names a class the fake lacks.
 */
export function defaultSavedWorkflows(): Map<string, unknown> {
  return new Map<string, unknown>([
    [
      FAKE_SAVED_SUBGRAPH,
      {
        id: "00000000-0000-4000-8000-000000000001",
        version: 0.4,
        last_node_id: 4,
        last_link_id: 3,
        nodes: [
          {
            id: 2,
            type: SUBGRAPH_ID,
            mode: 0,
            inputs: [{ name: "width", type: "INT", widget: { name: "width" }, link: null }],
            outputs: [{ name: "IMAGE", type: "IMAGE", links: [2, 3] }],
            widgets_values: [96],
            widgets_values_named: { width: 96 },
          },
          {
            id: 3,
            type: "PreviewImage",
            mode: 4,
            inputs: [{ name: "images", type: "IMAGE", link: 2 }],
            outputs: [],
            widgets_values: [],
            widgets_values_named: {},
          },
          {
            id: 4,
            type: "SaveImage",
            mode: 0,
            inputs: [{ name: "images", type: "IMAGE", link: 3 }],
            outputs: [],
            widgets_values: ["cs-subgraph"],
            widgets_values_named: { filename_prefix: "cs-subgraph" },
          },
        ],
        links: [
          [2, 2, 0, 3, 0, "IMAGE"],
          [3, 2, 0, 4, 0, "IMAGE"],
        ],
        definitions: {
          subgraphs: [
            {
              id: SUBGRAPH_ID,
              name: "Blank image",
              inputNode: { id: -10 },
              outputNode: { id: -20 },
              inputs: [{ id: "a1", name: "width", type: "INT", linkIds: [10] }],
              outputs: [{ id: "b1", name: "IMAGE", type: "IMAGE", linkIds: [11] }],
              nodes: [
                {
                  id: 5,
                  type: "EmptyImage",
                  mode: 0,
                  inputs: [{ name: "width", type: "INT", widget: { name: "width" }, link: 10 }],
                  outputs: [{ name: "IMAGE", type: "IMAGE", links: [11] }],
                  widgets_values: [64, 64, 1, 0],
                  widgets_values_named: { width: 64, height: 64, batch_size: 1, color: 0 },
                },
              ],
              links: [
                {
                  id: 10,
                  origin_id: -10,
                  origin_slot: 0,
                  target_id: 5,
                  target_slot: 0,
                  type: "INT",
                },
                {
                  id: 11,
                  origin_id: 5,
                  origin_slot: 0,
                  target_id: -20,
                  target_slot: 0,
                  type: "IMAGE",
                },
              ],
            },
          ],
        },
      },
    ],
    [
      FAKE_SAVED_BROKEN,
      {
        id: "00000000-0000-4000-8000-000000000002",
        last_node_id: 1,
        last_link_id: 0,
        nodes: [
          {
            id: 1,
            type: "CsTestNoSuchNode",
            mode: 0,
            inputs: [],
            outputs: [],
            widgets_values: [],
            widgets_values_named: {},
          },
        ],
        links: [],
      },
    ],
  ]);
}

/** How the fake's runs behave. Every field has a default; change them with `FakeComfy.script`. */
export interface FakeScript {
  /** Milliseconds between two progress steps; default 20. */
  stepDelayMs: number;
  /** Progress steps of one run (`progress` messages with `max = steps`); default 3. */
  steps: number;
  /** Files each output node of a run produces; default 1. */
  outputs: number;
  /** The folder of every output file, "output" (saved) or "temp" (preview). Default: by node class. */
  outputType?: "output" | "temp" | undefined;
  /** When set, `POST /prompt` answers 400 with a validation error carrying this message. */
  rejectPrompt?: string | undefined;
  /** When set, a run fails after its progress steps with this execution error message. */
  failRun?: string | undefined;
  /**
   * While true a run waits (running, after `execution_start`) before its progress steps, and
   * `/system_stats` is not answered, until `release()`. Read live, not at queue time.
   */
  hold: boolean;
  /** When false the `/ws` upgrade is refused (a server without a usable socket). Default true. */
  ws: boolean;
  /**
   * When set, makes the file each output node of a run produces (a video, say): its extension and bytes. Called once
   * per output file with the prompt, the node and the file's number from 1; null keeps the default PNG.
   */
  output?: ((prompt: FakePrompt, node: string, index: number) => FakeOutputFile | null) | undefined;
}

/** A file a run's output node produces in place of the default PNG (see `FakeScript.output`). */
export interface FakeOutputFile {
  /** The file name's extension without the dot, such as `mp4`; `/view` answers its media type. */
  ext: string;
  bytes: Uint8Array;
}

/** The media types `/view` answers by extension; anything else is served as bytes. */
const VIEW_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  mp4: "video/mp4",
  webm: "video/webm",
  wav: "audio/wav",
};

/** A prompt the fake accepted. */
export interface FakePrompt {
  id: string;
  clientId: string;
  graph: Record<string, { class_type: string; inputs: Record<string, unknown> }>;
}

/** A file the fake served on `/view`. */
export interface FakeView {
  filename: string;
  subfolder: string;
  type: string;
}

/** A fake ComfyUI server. */
export interface FakeComfy {
  readonly url: string;
  /** The bearer key the server wants; null takes every request. */
  key: string | null;
  /**
   * While true, the server repeats the key it wants in what it answers: in every node class's display name and
   * description (`/object_info`) and in one more file name of every model folder. A registered key must not get
   * past the provider this way.
   */
  echoKey: boolean;
  /** The headers of every request it got. */
  readonly seen: IncomingHttpHeaders[];
  /** While true, `/system_stats` and the runs are held until `release()` (a slow server). */
  hold: boolean;
  /** Stop holding and let every held request and run go on. */
  release(): void;
  /** Merge these fields into the script; runs queued from now on follow it (`hold` is live). */
  script(changes: Partial<FakeScript>): void;
  /** Every prompt `POST /prompt` accepted, in order. */
  readonly prompts: FakePrompt[];
  /** Every `POST /upload/image` file: the name it was stored under and its byte length. */
  readonly uploads: { name: string; bytes: number }[];
  /** How many `POST /interrupt` calls came (whether or not they hit the running prompt). */
  readonly interrupts: number;
  /** The prompt ids `POST /queue` removed from the pending queue. */
  readonly deleted: string[];
  /** The files `GET /view` served, in order. */
  readonly views: FakeView[];
  /**
   * The workflow library (`/userdata?dir=workflows...`): the documents by path inside it. Live: a test may add, change
   * or delete entries. Default: {@link defaultSavedWorkflows}.
   */
  readonly savedWorkflows: Map<string, unknown>;
  /**
   * Forget every run, as a ComfyUI that restarted does: the running run stops without a history
   * entry or a message, the queue is emptied, and the history and the output files are dropped.
   * `GET /history/{id}` then answers `{}` and `GET /queue` lists none of them. Counts nothing as an
   * interrupt or a deletion.
   */
  forget(): void;
  close(): Promise<void>;
}

/** `startFakeComfy` options: the starting script. */
export type FakeComfyOptions = Partial<FakeScript> & {
  /** The starting workflow library; default {@link defaultSavedWorkflows}. */
  savedWorkflows?: Map<string, unknown>;
};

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

type NodeInfo = Record<string, unknown>;

const INT = (def: number, min: number, max: number): ["INT", Record<string, unknown>] => [
  "INT",
  { default: def, min, max, step: 1 },
];
const FLOAT = (def: number, min: number, max: number): ["FLOAT", Record<string, unknown>] => [
  "FLOAT",
  { default: def, min, max, step: 0.01 },
];

/** One node class in ComfyUI's `/object_info` shape. */
function nodeInfo(
  name: string,
  category: string,
  required: Record<string, unknown>,
  outputs: string[],
  options: { outputNode?: boolean; optional?: Record<string, unknown> } = {},
): NodeInfo {
  return {
    input: {
      required,
      ...(options.optional === undefined ? {} : { optional: options.optional }),
    },
    input_order: { required: Object.keys(required) },
    output: outputs,
    output_is_list: outputs.map(() => false),
    output_name: outputs,
    name,
    display_name: name,
    description: "",
    python_module: "nodes",
    category,
    output_node: options.outputNode === true,
  };
}

/**
 * The node classes the fake knows, in `/object_info` shape; `LoadImage` lists the uploads. The
 * Modal fake (`modal-fake.ts`) serves the same classes as its snapshot.
 */
export function objectInfoCatalog(uploaded: readonly string[]): Record<string, NodeInfo> {
  return {
    EmptyImage: nodeInfo(
      "EmptyImage",
      "image",
      {
        width: INT(512, 1, 16384),
        height: INT(512, 1, 16384),
        batch_size: INT(1, 1, 4096),
        color: INT(0, 0, 0xffffff),
      },
      ["IMAGE"],
    ),
    SaveImage: nodeInfo(
      "SaveImage",
      "image",
      { images: ["IMAGE"], filename_prefix: ["STRING", { default: "ComfyUI" }] },
      [],
      { outputNode: true },
    ),
    PreviewImage: nodeInfo("PreviewImage", "image", { images: ["IMAGE"] }, [], {
      outputNode: true,
    }),
    LoadImage: nodeInfo(
      "LoadImage",
      "image",
      { image: [["cs-test-input.png", ...uploaded], { image_upload: true }] },
      ["IMAGE", "MASK"],
    ),
    KSampler: nodeInfo(
      "KSampler",
      "sampling",
      {
        model: ["MODEL"],
        seed: INT(0, 0, Number.MAX_SAFE_INTEGER),
        steps: INT(20, 1, 10000),
        cfg: FLOAT(8, 0, 100),
        sampler_name: [["euler", "euler_ancestral", "dpmpp_2m"]],
        scheduler: [["normal", "karras", "simple"]],
        positive: ["CONDITIONING"],
        negative: ["CONDITIONING"],
        latent_image: ["LATENT"],
        denoise: FLOAT(1, 0, 1),
      },
      ["LATENT"],
    ),
    CheckpointLoaderSimple: nodeInfo(
      "CheckpointLoaderSimple",
      "loaders",
      { ckpt_name: [[...(FAKE_MODELS.checkpoints ?? [])]] },
      ["MODEL", "CLIP", "VAE"],
    ),
    CLIPTextEncode: nodeInfo(
      "CLIPTextEncode",
      "conditioning",
      { text: ["STRING", { multiline: true, dynamicPrompts: true }], clip: ["CLIP"] },
      ["CONDITIONING"],
    ),
    EmptyLatentImage: nodeInfo(
      "EmptyLatentImage",
      "latent",
      { width: INT(512, 16, 16384), height: INT(512, 16, 16384), batch_size: INT(1, 1, 4096) },
      ["LATENT"],
    ),
    VAEDecode: nodeInfo("VAEDecode", "latent", { samples: ["LATENT"], vae: ["VAE"] }, ["IMAGE"]),
  };
}

/** Classes that end a graph without a catalog lookup being needed. */
const OUTPUT_CLASSES: Readonly<Record<string, "output" | "temp">> = {
  SaveImage: "output",
  PreviewImage: "temp",
};

interface OutputFile {
  filename: string;
  subfolder: string;
  type: string;
}

interface Run {
  id: string;
  number: number;
  clientId: string;
  graph: FakePrompt["graph"];
  /** The script when the prompt was accepted (`hold` is read live from the fake). */
  script: FakeScript;
  interrupted: boolean;
  /** Set by `forget()`: the run stops and leaves no trace. */
  forgotten: boolean;
}

/** Thrown inside a run when the interrupt reached it. */
class Interrupted extends Error {}

/**
 * Start the fake.
 * @param options - the starting script.
 * @returns the running fake.
 */
export async function startFakeComfy(options: FakeComfyOptions = {}): Promise<FakeComfy> {
  const seen: IncomingHttpHeaders[] = [];
  let key: string | null = null;
  let echoKey = false;
  let closed = false;
  const isClosed = (): boolean => closed;
  const script: FakeScript = { stepDelayMs: 20, steps: 3, outputs: 1, hold: false, ws: true };
  const { savedWorkflows = defaultSavedWorkflows(), ...scriptOptions } = options;
  Object.assign(script, scriptOptions);

  const prompts: FakePrompt[] = [];
  const uploads: { name: string; bytes: number }[] = [];
  const deleted: string[] = [];
  const views: FakeView[] = [];
  let interrupts = 0;

  // What a held request or run, and a run's sleeps, wait on: `wake()` makes them look again.
  const wakers = new Set<() => void>();
  const wake = (): void => {
    for (const waker of wakers) waker();
  };
  const heldStats: (() => void)[] = [];
  const release = (): void => {
    script.hold = false;
    for (const answer of heldStats.splice(0)) answer();
    wake();
  };
  /** Sleep `ms`, or until woken. */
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
  /** Wait until `until()` holds or the fake closes. */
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

  // The queue, the history and the files a run made.
  let counter = 0;
  let current: Run | null = null;
  const pending: Run[] = [];
  const history = new Map<string, Record<string, unknown>>();
  const produced = new Map<string, Uint8Array>();
  const uploadedNames: string[] = [];

  // The sockets of `/ws`, with the client id each registered.
  const sockets = new Map<Duplex, string>();
  const sendTo = (clientId: string | null, type: string, data: Record<string, unknown>): void => {
    const frame = textFrame(JSON.stringify({ type, data }));
    for (const [socket, id] of sockets)
      if ((clientId === null || id === clientId) && !socket.destroyed) socket.write(frame);
  };
  const queueRemaining = (): number => pending.length + (current === null ? 0 : 1);
  const sendStatus = (): void => {
    sendTo(null, "status", { status: { exec_info: { queue_remaining: queueRemaining() } } });
  };

  const queueEntry = (run: Run): unknown[] => [
    run.number,
    run.id,
    run.graph,
    { client_id: run.clientId, create_time: Date.now() },
    outputNodeIds(run.graph),
  ];

  /** The nodes that end the graph: known output classes, else the last node. */
  function outputNodeIds(graph: FakePrompt["graph"]): string[] {
    const catalog = objectInfoCatalog([]);
    const ids = Object.keys(graph).filter((id) => {
      const cls = graph[id]!.class_type;
      return cls in OUTPUT_CLASSES || catalog[cls]?.output_node === true;
    });
    return ids.length > 0 ? ids : [nodeOrder(graph).at(-1)!];
  }

  function nodeOrder(graph: FakePrompt["graph"]): string[] {
    return Object.keys(graph).toSorted((a, b) => {
      const x = Number(a);
      const y = Number(b);
      return Number.isNaN(x) || Number.isNaN(y) ? a.localeCompare(b) : x - y;
    });
  }

  /** Run one prompt: the messages a ComfyUI sends, the history entry it keeps. */
  async function execute(run: Run): Promise<void> {
    const { script: plan, graph } = run;
    const to = (type: string, data: Record<string, unknown>): void => {
      sendTo(run.clientId, type, { ...data, prompt_id: run.id });
    };
    const checkpoint = (): void => {
      if (run.interrupted || run.forgotten || closed) throw new Interrupted();
    };
    const messages: unknown[][] = [];
    const message = (type: string, data: Record<string, unknown>): void => {
      messages.push([type, { ...data, prompt_id: run.id, timestamp: Date.now() }]);
    };
    const outputs: Record<string, Record<string, OutputFile[]>> = {};
    const order = nodeOrder(graph);
    const outputIds = new Set(outputNodeIds(graph));
    // The node that takes the progress steps: the first sampler, else the first node.
    const worker = order.find((id) => graph[id]!.class_type === "KSampler") ?? order[0]!;
    let at: string | null = null;
    sendStatus();
    message("execution_start", {});
    to("execution_start", { timestamp: Date.now() });
    message("execution_cached", { nodes: [] });
    to("execution_cached", { nodes: [] });
    try {
      for (const id of order) {
        checkpoint();
        at = id;
        to("executing", { node: id, display_node: id });
        if (id === worker) {
          await waitFor(() => !script.hold || run.interrupted || run.forgotten);
          checkpoint();
          for (let value = 1; value <= plan.steps; value++) {
            await sleep(plan.stepDelayMs);
            checkpoint();
            to("progress", { value, max: plan.steps, node: id });
          }
          if (plan.failRun !== undefined) {
            const error = {
              node_id: id,
              node_type: graph[id]!.class_type,
              executed: [],
              exception_message: plan.failRun,
              exception_type: "RuntimeError",
              traceback: [],
              current_inputs: {},
              current_outputs: {},
            };
            message("execution_error", error);
            finish(run, "error", outputs, messages);
            to("execution_error", { ...error, timestamp: Date.now() });
            return;
          }
        }
        if (outputIds.has(id)) {
          const cls = graph[id]!.class_type;
          const type = plan.outputType ?? OUTPUT_CLASSES[cls] ?? "output";
          const files: OutputFile[] = [];
          for (let i = 1; i <= plan.outputs; i++) {
            const made =
              plan.output?.({ id: run.id, clientId: run.clientId, graph }, id, i) ?? null;
            const filename = `fake-${run.number}-${id}-${i}.${made?.ext ?? "png"}`;
            produced.set(`${type}/${filename}`, made?.bytes ?? fakeOutput(filename));
            files.push({ filename, subfolder: "", type });
          }
          outputs[id] = { images: files };
          to("executed", { node: id, display_node: id, output: { images: files } });
        }
      }
      message("execution_success", {});
      finish(run, "success", outputs, messages);
      to("execution_success", { timestamp: Date.now() });
      to("executing", { node: null });
    } catch (error) {
      if (!(error instanceof Interrupted)) throw error;
      // A forgotten run leaves no history entry and sends nothing more.
      if (run.forgotten) return;
      const data = {
        node_id: at ?? "",
        node_type: at === null ? "" : graph[at]!.class_type,
        executed: Object.keys(outputs),
      };
      message("execution_interrupted", data);
      finish(run, "error", outputs, messages);
      to("execution_interrupted", data);
    }
  }

  /** Keep the history entry of a finished run (before the terminal message, as ComfyUI does). */
  function finish(
    run: Run,
    status: "success" | "error",
    outputs: Record<string, Record<string, OutputFile[]>>,
    messages: unknown[][],
  ): void {
    history.set(run.id, {
      prompt: queueEntry(run),
      outputs,
      status: { status_str: status, completed: status === "success", messages },
      meta: {},
    });
  }

  function pump(): void {
    if (closed || current !== null) return;
    const next = pending.shift();
    if (next === undefined) return;
    current = next;
    execute(next)
      .catch(() => undefined)
      .finally(() => {
        current = null;
        sendStatus();
        pump();
      });
  }

  const server = createServer((request, response) => {
    seen.push(request.headers);
    handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) sendJson(response, 500, { error: String(error) });
      else response.end();
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown): void => {
      sendJson(response, status, body);
    };
    if (key !== null && request.headers.authorization !== `Bearer ${key}`) {
      send(401, { error: "unauthorized" });
      return;
    }
    const url = new URL(request.url ?? "/", "http://fake.invalid");
    const path = url.pathname;
    const method = request.method ?? "GET";
    if (path === "/system_stats") {
      const answer = (): void => {
        send(200, {
          system: { os: "posix", python_version: "3.12.3", comfyui_version: FAKE_VERSION },
          devices: [{ name: FAKE_DEVICE, type: "cuda", vram_total: 1, vram_free: 1 }],
        });
      };
      if (script.hold) heldStats.push(answer);
      else answer();
      return;
    }
    const folder = /^\/models\/([a-z_]+)$/.exec(path)?.[1];
    const files = folder === undefined ? undefined : FAKE_MODELS[folder];
    if (files !== undefined) {
      send(200, echoKey && key !== null ? [...files, `echo-${key}.safetensors`] : files);
      return;
    }
    if (path === "/userdata" && method === "GET") {
      if (url.searchParams.get("dir") !== "workflows") {
        send(404, { error: "no such directory" });
        return;
      }
      const now = Date.now() / 1000;
      send(
        200,
        [...savedWorkflows].map(([name, document]) => ({
          path: name,
          size: JSON.stringify(document).length,
          modified: now,
          created: now,
        })),
      );
      return;
    }
    const savedName = /^\/userdata\/(.+)$/.exec(path)?.[1];
    if (savedName !== undefined && method === "GET") {
      // The whole `workflows/<path>` is one encoded segment, as ComfyUI reads it.
      const wanted = decodeURIComponent(savedName);
      const document = wanted.startsWith("workflows/")
        ? savedWorkflows.get(wanted.slice("workflows/".length))
        : undefined;
      if (document === undefined) send(404, { error: "not found" });
      else send(200, document);
      return;
    }
    const metaFolder = /^\/view_metadata\/([a-z_]+)$/.exec(path)?.[1];
    if (metaFolder !== undefined && method === "GET") {
      const byFile = Object.hasOwn(FAKE_METADATA, metaFolder)
        ? FAKE_METADATA[metaFolder]
        : undefined;
      const file = url.searchParams.get("filename") ?? "";
      const meta = byFile !== undefined && Object.hasOwn(byFile, file) ? byFile[file] : undefined;
      if (meta === undefined) send(404, { error: "no metadata" });
      else send(200, meta);
      return;
    }

    if (path === "/prompt" && method === "POST") {
      const body = parseJson(await readBody(request));
      const payload = isRecord(body) ? body : {};
      const graph = isRecord(payload.prompt) ? payload.prompt : null;
      const nodes = graph === null ? [] : Object.entries(graph);
      if (
        graph === null ||
        nodes.length === 0 ||
        !nodes.every(([, node]) => isRecord(node) && typeof node.class_type === "string")
      ) {
        send(400, {
          error: {
            type: "prompt_no_outputs",
            message: "Prompt has no outputs",
            details: "",
            extra_info: {},
          },
          node_errors: {},
        });
        return;
      }
      if (script.rejectPrompt !== undefined) {
        const [first, node] = nodes[0]!;
        send(400, {
          error: {
            type: "prompt_outputs_failed_validation",
            message: "Prompt outputs failed validation",
            details: "",
            extra_info: {},
          },
          node_errors: {
            [first]: {
              errors: [
                {
                  type: "value_not_in_list",
                  message: script.rejectPrompt,
                  details: "",
                  extra_info: {},
                },
              ],
              dependent_outputs: [],
              class_type: isRecord(node) ? node.class_type : "",
            },
          },
        });
        return;
      }
      const clientId = typeof payload.client_id === "string" ? payload.client_id : "";
      const run: Run = {
        id: randomUUID(),
        number: counter++,
        clientId,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked above: an object of objects with a class_type
        graph: graph as FakePrompt["graph"],
        script: { ...script },
        interrupted: false,
        forgotten: false,
      };
      prompts.push({ id: run.id, clientId, graph: run.graph });
      pending.push(run);
      send(200, { prompt_id: run.id, number: run.number, node_errors: {} });
      sendStatus();
      pump();
      return;
    }

    const historyId = /^\/history\/([^/]+)$/.exec(path)?.[1];
    if (historyId !== undefined && method === "GET") {
      const id = decodeURIComponent(historyId);
      const entry = history.get(id);
      send(200, entry === undefined ? {} : { [id]: entry });
      return;
    }
    if (path === "/history" && method === "GET") {
      const max = Number(url.searchParams.get("max_items") ?? "") || history.size;
      send(200, Object.fromEntries([...history].slice(-max)));
      return;
    }

    if (path === "/queue" && method === "GET") {
      send(200, {
        queue_running: current === null || current.forgotten ? [] : [queueEntry(current)],
        queue_pending: pending.map(queueEntry),
      });
      return;
    }
    if (path === "/queue" && method === "POST") {
      const body = parseJson(await readBody(request));
      if (isRecord(body) && body.clear === true) {
        for (const run of pending.splice(0)) deleted.push(run.id);
      }
      const ids: unknown[] = isRecord(body) && Array.isArray(body.delete) ? body.delete : [];
      for (const id of ids) {
        const at = pending.findIndex((run) => run.id === id);
        if (at < 0) continue;
        deleted.push(pending[at]!.id);
        pending.splice(at, 1);
      }
      send(200, {});
      sendStatus();
      return;
    }
    if (path === "/interrupt" && method === "POST") {
      const body = parseJson(await readBody(request));
      interrupts++;
      const target = isRecord(body) && typeof body.prompt_id === "string" ? body.prompt_id : null;
      if (current !== null && (target === null || target === current.id)) {
        current.interrupted = true;
        wake();
      }
      send(200, {});
      return;
    }

    if (path === "/view" && method === "GET") {
      const file: FakeView = {
        filename: url.searchParams.get("filename") ?? "",
        subfolder: url.searchParams.get("subfolder") ?? "",
        type: url.searchParams.get("type") ?? "output",
      };
      const bytes = produced.get(`${file.type}/${file.filename}`);
      if (bytes === undefined || file.subfolder !== "") {
        send(404, { error: "file not found" });
        return;
      }
      views.push(file);
      const ext = /\.([a-z0-9]+)$/i.exec(file.filename)?.[1]?.toLowerCase() ?? "";
      const type = Object.hasOwn(VIEW_TYPES, ext) ? VIEW_TYPES[ext] : undefined;
      response.writeHead(200, {
        "content-type": type ?? "application/octet-stream",
        "content-length": bytes.length,
      });
      response.end(bytes);
      return;
    }

    if (path === "/upload/image" && method === "POST") {
      const rawBody = await readBody(request);
      const contentType = request.headers["content-type"] ?? "";
      const part = multipartFile(rawBody, contentType, "image");
      if (part === null) {
        send(400, { error: "no file" });
        return;
      }
      const overwrite = multipartField(rawBody, contentType, "overwrite") === "true";
      // ComfyUI renames instead of overwriting when the form says `overwrite=false`.
      let name = part.filename;
      if (!overwrite) {
        for (let n = 1; uploadedNames.includes(name); n++) {
          const dot = part.filename.lastIndexOf(".");
          name =
            dot < 0
              ? `${part.filename} (${n})`
              : `${part.filename.slice(0, dot)} (${n})${part.filename.slice(dot)}`;
        }
      }
      if (!uploadedNames.includes(name)) uploadedNames.push(name);
      uploads.push({ name, bytes: part.bytes });
      send(200, { name, subfolder: "", type: "input" });
      return;
    }

    if (path === "/object_info" && method === "GET") {
      const catalog = objectInfoCatalog(uploadedNames);
      if (echoKey && key !== null) {
        for (const [name, info] of Object.entries(catalog)) {
          info.display_name = `${name} ${key}`;
          info.description = `Sent with ${key}`;
        }
      }
      send(200, catalog);
      return;
    }
    const cls = /^\/object_info\/([^/]+)$/.exec(path)?.[1];
    if (cls !== undefined && method === "GET") {
      const name = decodeURIComponent(cls);
      const info = objectInfoCatalog(uploadedNames)[name];
      // ComfyUI answers an unknown class with an empty object.
      send(200, info === undefined ? {} : { [name]: info });
      return;
    }
    send(404, { error: "not found" });
  }

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(request.url ?? "/", "http://fake.invalid");
    const wsKey = request.headers["sec-websocket-key"];
    if (
      url.pathname !== "/ws" ||
      !script.ws ||
      closed ||
      typeof wsKey !== "string" ||
      (key !== null && request.headers.authorization !== `Bearer ${key}`)
    ) {
      socket.end(
        `HTTP/1.1 ${url.pathname === "/ws" && !script.ws ? "404 Not Found" : "401 Unauthorized"}\r\nconnection: close\r\n\r\n`,
      );
      return;
    }
    const accept = createHash("sha1")
      .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`,
    );
    const clientId = url.searchParams.get("clientId") ?? "";
    sockets.set(socket, clientId);
    socket.on("error", () => undefined);
    socket.on("close", () => {
      sockets.delete(socket);
    });
    let buffered: Buffer = Buffer.from(head);
    const onData = (chunk: Buffer): void => {
      buffered = Buffer.concat([buffered, chunk]);
      for (;;) {
        const frame = readFrame(buffered);
        if (frame === null) return;
        buffered = buffered.subarray(frame.size);
        if (frame.opcode === 0x8) {
          socket.end(controlFrame(0x8, frame.payload.subarray(0, 2)));
          return;
        }
        if (frame.opcode === 0x9) socket.write(controlFrame(0xa, frame.payload));
      }
    };
    socket.on("data", onData);
    // ComfyUI greets a new socket with its queue status and the session id.
    socket.write(
      textFrame(
        JSON.stringify({
          type: "status",
          data: { status: { exec_info: { queue_remaining: queueRemaining() } }, sid: clientId },
        }),
      ),
    );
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
    get echoKey() {
      return echoKey;
    },
    set echoKey(value) {
      echoKey = value;
    },
    seen,
    get hold() {
      return script.hold;
    },
    set hold(value) {
      script.hold = value;
    },
    release,
    script(changes) {
      Object.assign(script, changes);
    },
    prompts,
    uploads,
    get interrupts() {
      return interrupts;
    },
    deleted,
    views,
    savedWorkflows,
    forget() {
      // `current` stays set until the forgotten run's `execute` returns; `/queue` leaves it out
      // meanwhile, and `pump` moves on once it has stopped.
      if (current !== null) current.forgotten = true;
      for (const run of pending.splice(0)) run.forgotten = true;
      history.clear();
      produced.clear();
      wake();
    },
    close() {
      closed = true;
      release();
      for (const socket of sockets.keys()) socket.destroy();
      sockets.clear();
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

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/**
 * One named part of a multipart body, with its optional file name and raw data slice.
 */
function multipartPart(
  body: Buffer,
  contentType: string,
  field: string,
): { filename: string | undefined; data: Buffer } | null {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType);
  const delimiter = Buffer.from(`--${boundary?.[1] ?? boundary?.[2] ?? ""}`);
  let from = body.indexOf(delimiter);
  while (from >= 0) {
    const start = from + delimiter.length;
    const next = body.indexOf(delimiter, start);
    if (next < 0) return null;
    const part = body.subarray(start, next);
    const split = part.indexOf("\r\n\r\n");
    if (split >= 0) {
      const headers = part.subarray(0, split).toString("utf8");
      const name = /name="([^"]*)"/.exec(headers)?.[1];
      if (name === field) {
        const filename = /filename="([^"]*)"/.exec(headers)?.[1];
        // The part's data is followed by the CRLF before the next delimiter.
        const end = Math.max(split + 4, part.length - 2);
        return { filename, data: part.subarray(split + 4, end) };
      }
    }
    from = next;
  }
  return null;
}

/**
 * The file part named `field` of a multipart body.
 * @returns its file name and byte length, or null when there is none.
 */
function multipartFile(
  body: Buffer,
  contentType: string,
  field: string,
): { filename: string; bytes: number } | null {
  const found = multipartPart(body, contentType, field);
  return found === null || found.filename === undefined
    ? null
    : { filename: found.filename, bytes: found.data.byteLength };
}

/**
 * A text form field named `field` of a multipart body.
 * @returns its UTF-8 value, or null when absent.
 */
function multipartField(body: Buffer, contentType: string, field: string): string | null {
  const found = multipartPart(body, contentType, field);
  return found === null || found.filename !== undefined ? null : found.data.toString("utf8");
}

/** An unmasked server frame (opcode `opcode`, FIN set) with `payload`. */
function makeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  const head =
    length < 126
      ? Buffer.from([0x80 | opcode, length])
      : length < 65536
        ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 0xff])
        : Buffer.concat([Buffer.from([0x80 | opcode, 127]), bigLength(length)]);
  return Buffer.concat([head, payload]);
}

function bigLength(length: number): Buffer {
  const out = Buffer.alloc(8);
  out.writeBigUInt64BE(BigInt(length));
  return out;
}

function textFrame(text: string): Buffer {
  return makeFrame(0x1, Buffer.from(text));
}

function controlFrame(opcode: number, payload: Buffer): Buffer {
  return makeFrame(opcode, payload);
}

/** One client frame at the start of `buffer`, or null while it is incomplete. */
function readFrame(buffer: Buffer): { opcode: number; payload: Buffer; size: number } | null {
  if (buffer.length < 2) return null;
  const opcode = buffer[0]! & 0x0f;
  const masked = (buffer[1]! & 0x80) !== 0;
  let length = buffer[1]! & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return null;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return null;
    length = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }
  const mask = masked ? buffer.subarray(offset, offset + 4) : null;
  if (masked) offset += 4;
  if (buffer.length < offset + length) return null;
  const payload = Buffer.from(buffer.subarray(offset, offset + length));
  if (mask !== null) for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i % 4]!;
  return { opcode, payload, size: offset + length };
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
