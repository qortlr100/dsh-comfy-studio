/**
 * The `graph` catalog entry of one registered ComfyUI server: its description and facts, the check of a draft against
 * the node catalog the entry already holds, the server lookups its backend has, and the run and its resumption after a
 * restart (`run.ts`). Each call opens the server anew (`csComfyServers.open`), so that a changed key reaches the next
 * call; the entry itself holds no secret. The design is `docs/PLAN_4-2.md` "만드는 것 1".
 *
 * Every entry also reads and writes the model families the user declared for the server's files, through the registry
 * (`csComfyServers.declaredFamily`, `declareFamily`); neither reaches the server (`docs/archive/PLAN_7-4.md` "계약 ①").
 *
 * @module @cs/comfy-provider/entry
 */
import type { CatalogEntry, GraphDraft, GraphFacts } from "@cs/catalog";
import {
  HISTORY_SERVER_KINDS,
  MODEL_META_SERVER_KINDS,
  SAVED_WORKFLOW_SERVER_KINDS,
} from "@cs/comfy/backend";
import { formatProblems, validateGraph } from "@cs/comfy/graph-patch";
import { CATALOG_TTL_MS, nodeCatalogFor } from "@cs/comfy/node-catalog";
import type { ObjectInfo } from "@cs/comfy/workflow";
import type { OpenedServer, ServerRecord } from "@cs/comfy-servers";
import { DEFAULT_TIMINGS, resumeGraph, runGraph, type RunServer, type RunTimings } from "./run.ts";
import { cut, failure, scrubAnswer, stopReason } from "./text.ts";

/** The provider name of every entry's key. */
export const PROVIDER = "comfy";

/** How long the facts of a server are kept, in milliseconds. */
export const FACTS_TTL_MS = 15_000;

/** One value of the facts' `system`. */
type JsonValue = GraphFacts["system"][string];

/** What an entry needs from its plugin. */
export interface EntryDeps {
  /** Opens the server: `csComfyServers.open`. */
  open: (id: string) => Promise<OpenedServer>;
  /** The user's declared model families: `csComfyServers.declaredFamily` and `declareFamily`. */
  families: {
    declared: (id: string, folder: string, file: string) => Promise<string | null>;
    declare: (id: string, folder: string, file: string, family: string | null) => Promise<void>;
  };
  /** Reports what does not fail a call (a lost output, a failed background fetch); the text is already scrubbed. */
  log: (message: string) => void;
  /** How a run waits; {@link DEFAULT_TIMINGS} by default. */
  timings?: RunTimings;
  /** The clock; `Date.now` by default. */
  now?: () => number;
}

/** A `graph` entry of one server, with what its plugin needs to keep it current. */
export interface ComfyEntry extends CatalogEntry<"graph"> {
  /** Forget the facts and the node catalog the entry holds, after the server's record or secrets changed. */
  invalidate(): void;
}

/**
 * @param server - the server's record.
 * @returns the entry's description, one English sentence for the agent.
 */
export function describeServer(server: Pick<ServerRecord, "name" | "kind">): string {
  return `The ${server.kind} ComfyUI server ${JSON.stringify(server.name)}: runs a ComfyUI graph in API format on it.`;
}

/**
 * Make the entry of one server.
 * @param server - the server's record as it was when the entry was made; a change of its name, kind or address
 *   makes a new entry.
 * @param deps - how the entry opens the server, logs and waits.
 * @returns the entry.
 */
export function comfyEntry(server: ServerRecord, deps: EntryDeps): ComfyEntry {
  const id = server.id;
  const now = deps.now ?? Date.now;
  const timings = deps.timings ?? DEFAULT_TIMINGS;
  let facts: { at: number; value: Promise<GraphFacts> } | null = null;
  /** The node catalog the entry holds, and when it was read. */
  let held: { at: number; catalog: ObjectInfo } | null = null;
  let fetching: Promise<ObjectInfo> | null = null;
  /** The last catalog the shared cache gave and its scrubbed form, so that an unchanged catalog is scrubbed once. */
  let scrubbed: { raw: ObjectInfo; clean: ObjectInfo } | null = null;
  /** Bumped by `invalidate`, so that a fetch that started before does not fill the entry. */
  let generation = 0;

  /**
   * Read the server's node catalog through the shared cache and hold it.
   * @returns the catalog. @throws Error, scrubbed, when the server cannot be reached.
   */
  const fetchCatalog = (): Promise<ObjectInfo> => {
    if (fetching !== null) return fetching;
    const started = generation;
    const read = (async () => {
      const opened = await deps.open(id);
      try {
        const raw = await nodeCatalogFor(
          { id, updatedAt: new Date(opened.server.updated_at) },
          opened.backend,
        );
        // What the server answered is scrubbed before anything reads it: `validate`, the lookups, the views.
        const catalog = scrubbed?.raw === raw ? scrubbed.clean : scrubAnswer(raw, opened.scrub);
        if (started === generation) {
          scrubbed = { raw, clean: catalog };
          held = { at: now(), catalog };
        }
        return catalog;
      } catch (error) {
        throw failure(error, opened.scrub, "The node catalog could not be read:");
      }
    })();
    fetching = read;
    const clear = (): void => {
      if (fetching === read) fetching = null;
    };
    read.then(clear, clear);
    return read;
  };

  /** @returns the catalog the entry holds while it is fresh; null otherwise. */
  const heldCatalog = (): ObjectInfo | null =>
    held !== null && now() - held.at < CATALOG_TTL_MS ? held.catalog : null;

  /** @returns the server's backend and scrubber for one run; the key stays in the registry. */
  const openRun = async (): Promise<RunServer> => {
    const { backend, scrub } = await deps.open(id);
    return { backend, scrub };
  };

  /**
   * Run a lookup on the server's backend, with its answer and its failure scrubbed: a server may repeat the key it
   * was sent in what it answers, and the answer goes to the agent, the browser and records.
   * @param lookup - what to ask the opened server.
   * @returns the answer, without the server's secrets.
   */
  const ask = async <T>(lookup: (opened: OpenedServer) => Promise<T>): Promise<T> => {
    const opened = await deps.open(id).catch((error: unknown) => {
      throw failure(error, (text) => text, "The ComfyUI server could not be opened:");
    });
    let answer: T;
    try {
      answer = await lookup(opened);
    } catch (error) {
      throw failure(error, opened.scrub);
    }
    return scrubAnswer(answer, opened.scrub);
  };

  const entry: ComfyEntry = {
    primitive: "graph",
    provider: PROVIDER,
    target: id,
    description: describeServer(server),
    invalidate() {
      generation += 1;
      facts = null;
      held = null;
      // A changed key changes what is scrubbed.
      scrubbed = null;
      fetching = null;
    },
    facts() {
      if (facts !== null && now() - facts.at < FACTS_TTL_MS) return facts.value;
      const value = ask(async ({ server: view, backend, scrub }) => {
        const stats = await backend.systemStats();
        const text = (answer: string | null): string | null =>
          answer === null ? null : cut(scrub(answer), 200);
        const system: Record<string, JsonValue> = {
          version: text(stats.comfyuiVersion),
          python: text(stats.pythonVersion),
          os: text(stats.os),
          devices: stats.devices.map((device) => ({
            name: text(device.name),
            type: text(device.type),
            vram_total: device.vramTotal,
            vram_free: device.vramFree,
          })),
        };
        if (stats.note !== undefined) system["note"] = text(stats.note);
        return { label: view.name, kind: view.kind, system };
      });
      const cached = { at: now(), value };
      facts = cached;
      // An unreachable server is asked again by the next call.
      value.catch(() => {
        if (facts === cached) facts = null;
      });
      return value;
    },
    validate(draft: GraphDraft, signal?: AbortSignal) {
      if (signal?.aborted === true) return Promise.reject(stopReason(signal));
      const problems = draft.media
        .filter((place) => !Object.hasOwn(draft.graph, place.node))
        .map((place) => `The graph has no node ${cut(place.node, 80)} for a media input.`);
      const catalog = heldCatalog();
      if (catalog === null) {
        // Never wait on the server here: read the catalog for the next call, and leave the rest to `run`.
        fetchCatalog().catch((error: unknown) => {
          deps.log(error instanceof Error ? error.message : "The node catalog could not be read.");
        });
        return Promise.resolve(problems);
      }
      const placeholders = new Set(draft.media.map((place) => placeKey(place.node, place.input)));
      for (const problem of validateGraph(draft.graph, catalog)) {
        if (problem.severity !== "error") continue;
        if (
          problem.input !== undefined &&
          placeholders.has(placeKey(problem.nodeId, problem.input))
        )
          continue;
        problems.push(cut(formatProblems([problem])));
      }
      return Promise.resolve(problems);
    },
    run(request, options) {
      return runGraph(openRun, request, options, { timings, log: deps.log, now });
    },
    // A resumed run has no progress socket: ComfyUI sends a run's progress only to the client that queued it.
    resume(run, options) {
      return resumeGraph(openRun, run, options, { timings, log: deps.log, now });
    },
    nodeCatalog: async () => jsonRecord(await fetchCatalog()),
    declaredModelFamily: (folder, file) => deps.families.declared(id, folder, file),
    declareModelFamily: (folder, file, family) => deps.families.declare(id, folder, file, family),
  };
  if (MODEL_META_SERVER_KINDS.includes(server.kind)) {
    entry.listModelFiles = (folder) =>
      ask(async ({ backend }) => {
        if (backend.listModels === undefined)
          throw new Error("The server cannot list model files.");
        return await backend.listModels(folder);
      });
    entry.modelFileMetadata = (folder, file) =>
      ask(async ({ backend }) => {
        if (backend.modelMetadata === undefined) {
          throw new Error("The server cannot read model file metadata.");
        }
        return await backend.modelMetadata(folder, file);
      });
  }
  if (HISTORY_SERVER_KINDS.includes(server.kind)) {
    entry.listRuns = (limit) =>
      ask(async ({ backend }) => {
        if (backend.listHistory === undefined) throw new Error("The server keeps no run history.");
        const runs = await backend.listHistory(limit);
        return runs.map((run) => ({
          run: run.promptId,
          queuedAt: run.queuedAt?.toISOString() ?? null,
          graph: run.graph,
        }));
      });
  }
  if (SAVED_WORKFLOW_SERVER_KINDS.includes(server.kind)) {
    entry.listSavedWorkflows = () =>
      ask(async ({ backend }) => {
        if (backend.listSavedWorkflows === undefined)
          throw new Error("The server keeps no saved workflows.");
        const found = await backend.listSavedWorkflows();
        return found.map((one) => ({
          path: one.path,
          modifiedAt: one.modifiedAt?.toISOString() ?? null,
          bytes: one.bytes ?? null,
        }));
      });
    entry.readSavedWorkflow = (path) =>
      ask(async ({ backend }) => {
        if (backend.readSavedWorkflow === undefined)
          throw new Error("The server keeps no saved workflows.");
        const document = await backend.readSavedWorkflow(path);
        return document === null ? null : jsonOf(document);
      });
  }
  return entry;
}

/**
 * @param node - a node ID.
 * @param input - an input name.
 * @returns a key that tells two places apart whatever characters they hold.
 */
function placeKey(node: string, input: string): string {
  return JSON.stringify([node, input]);
}

/**
 * A copy of a parsed JSON body with the type of one: values that JSON cannot hold become null.
 * @param value - a value parsed from JSON.
 * @returns the copy.
 */
function jsonOf(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(jsonOf);
  if (typeof value === "object") return jsonRecord(value);
  return null;
}

/**
 * @param value - an object parsed from JSON.
 * @returns a copy with the type of a JSON object; keys whose value is undefined are left out.
 */
function jsonRecord(value: object): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) out[key] = jsonOf(item);
  }
  return out;
}
