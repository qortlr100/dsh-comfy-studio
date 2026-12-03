/**
 * The server lookups of the workflow component (stage 4-4): choosing the place to run a lookup reads, calling the
 * lookups of that catalog `graph` entry under a wait, the in-memory cache of model file metadata, and what the
 * readiness check and the server-runs listing make of the answers. The design is `docs/archive/PLAN_4-4.md`.
 *
 * Every server call goes through the entry's lookups (`nodeCatalog`, `listModelFiles`, `modelFileMetadata`,
 * `listRuns`); this module never sees a backend or a key. The families the user declared are read through the entry
 * too (`declaredModelFamily`, which never reaches the server), and never kept here. What an entry gives out is already scrubbed of secrets. It is
 * still a server's text: names and messages are cut short and lose their line breaks ({@link inline}) before they
 * reach text the agent reads.
 *
 * @module @cs/workflow/lookups
 */
import { createHash } from "node:crypto";
import { isSavedWorkflowPath } from "@cs/comfy/protocol";
import type { CatalogEntry, Graph } from "@cs/catalog/types";
import { workflowReadiness } from "@cs/comfy/readiness";
import { MODEL_LOADER_FOLDERS, modelFoldersFor } from "@cs/comfy/model-loaders";
import { familyWarnings } from "@cs/comfy/family-checks";
import { MODEL_FAMILIES } from "@cs/comfy/model-families";
import { nodeClasses, parseObjectInfo, type ApiGraph, type ObjectInfo } from "@cs/comfy/workflow";
import { canonicalGraph } from "./files.ts";
import { modelFileFamilies, tellFamilies, warningLines } from "./families.ts";
import {
  LOOKUP_LIMITS,
  type FamilyChoice,
  type LookupTarget,
  type ModelFileUse,
  type ReadinessReport,
  type SavedWorkflowItem,
  type ServerRunItem,
} from "./lookup-wire.ts";
import { inline } from "./server-text.ts";
import { WORKFLOW_LIMITS, type WorkflowSlice } from "./types.ts";

/** A catalog entry of the `graph` primitive: one place to run. */
export type GraphEntry = CatalogEntry<"graph">;

/** The longest failure message of an entry put into an answer. */
const MESSAGE_CHARS = 500;
/** The most node classes a server run lists. */
const RUN_CLASSES = 30;
/** The longest saved workflow path put into an answer. */
const SAVED_PATH_CHARS = 300;
/** The most model file metadata answers kept in memory. */
const METADATA_ENTRIES = 1000;

/** The model folders a listing can name, each once, in the order of the loader table. */
export const MODEL_FOLDERS: readonly string[] = [
  ...new Set(Object.values(MODEL_LOADER_FOLDERS).flatMap((inputs) => Object.values(inputs))),
];

/**
 * @param key - a place.
 * @returns the place as `provider/target`, for messages.
 */
export function placeText(key: LookupTarget): string {
  return `${inline(key.provider, 100)}/${inline(key.target, 100)}`;
}

/**
 * @param error - a thrown value.
 * @returns its message on one line, cut short.
 */
function messageOf(error: unknown): string {
  return inline(error instanceof Error ? error.message : String(error), MESSAGE_CHARS);
}

/**
 * @param promise - a pending answer.
 * @param ms - how long to wait for it.
 * @param signal - a signal that ends the wait early.
 * @returns the answer.
 * @throws Error when the time passes or the signal aborts first.
 */
export function within<T>(
  promise: Promise<T>,
  ms: number,
  signal: AbortSignal | undefined,
): Promise<T> {
  const { promise: stop, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    reject(new Error(`no answer within ${String(Math.round(ms / 1000))} s`));
  }, ms);
  const onAbort = (): void => {
    reject(new Error("aborted"));
  };
  if (signal?.aborted === true) onAbort();
  signal?.addEventListener("abort", onAbort, { once: true });
  return Promise.race([promise, stop]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  });
}

/** A lookup that could not be answered: the place did not answer, or answered with a failure. */
export class LookupFailure extends Error {
  /**
   * @param key - the place.
   * @param what - what was read, such as "the node catalog".
   * @param error - why it failed.
   */
  constructor(key: LookupTarget, what: string, error: unknown) {
    super(`${what} of the place to run ${placeText(key)} could not be read: ${messageOf(error)}`);
    this.name = "LookupFailure";
  }
}

/** The place a lookup reads, or why there is none. */
export type PlaceChoice =
  | { entry: GraphEntry; target: LookupTarget }
  | { entry: null; reason: "none" | "several" | "unknown"; message: string };

/**
 * Choose the place a lookup reads, by the rule of `gen.run`: the place the call names, else the workflow's default
 * place, else the only place.
 * @param entries - the `graph` entries of the catalog, in registration order.
 * @param target - the place the call names; absent or null when it names none.
 * @param fallback - the default place of the workflow the call is about; null for none.
 * @returns the entry with its key, or why none was chosen, as a sentence the agent can act on.
 */
export function choosePlace(
  entries: readonly GraphEntry[],
  target: LookupTarget | null | undefined,
  fallback: LookupTarget | null = null,
): PlaceChoice {
  const key = target ?? fallback;
  if (key !== null) {
    const entry = entries.find(
      (candidate) => candidate.provider === key.provider && candidate.target === key.target,
    );
    if (entry !== undefined)
      return { entry, target: { provider: key.provider, target: key.target } };
    return {
      entry: null,
      reason: "unknown",
      message:
        target === null || target === undefined
          ? `The workflow's default place to run, ${placeText(key)}, is not registered. Call cs_gen_targets and pass a place as 'target'.`
          : `There is no place to run called ${placeText(key)}. Call cs_gen_targets to see the places and pass one as 'target'.`,
    };
  }
  const [only, ...rest] = entries;
  if (only === undefined) {
    return {
      entry: null,
      reason: "none",
      message: "There is no place to run: no ComfyUI server is registered.",
    };
  }
  if (rest.length > 0) {
    return {
      entry: null,
      reason: "several",
      message:
        "There is more than one place to run and none was chosen. Call cs_gen_targets and pass one as 'target'.",
    };
  }
  return { entry: only, target: { provider: only.provider, target: only.target } };
}

/** What each lookup is, for the sentence of a place that does not give it. */
const LOOKUP_NAMES = {
  nodeCatalog: "does not give its node catalog",
  listModelFiles: "does not list its model files",
  modelFileMetadata: "does not give model file metadata",
  listRuns: "keeps no run history that can be read",
  listSavedWorkflows: "has no saved workflow library that can be read",
  readSavedWorkflow: "has no saved workflow library that can be read",
} as const;

/**
 * @param key - a place.
 * @param lookup - the lookup it does not have.
 * @returns the sentence that says so.
 */
export function unsupportedText(key: LookupTarget, lookup: keyof typeof LOOKUP_NAMES): string {
  return `The place to run ${placeText(key)} ${LOOKUP_NAMES[lookup]}.`;
}

/** A metadata answer kept in memory. */
interface MetadataEntry {
  at: number;
  value: Promise<Record<string, string> | null>;
}

/**
 * The lookups of the places to run: each call goes to the entry under a wait, and a model file's metadata is kept in
 * memory for `LOOKUP_LIMITS.metadataTtlMs` (a failed read is not kept, so the next call asks again).
 */
export class Lookups {
  private readonly source: () => readonly GraphEntry[];
  private readonly now: () => number;
  private readonly metadataCache = new Map<string, MetadataEntry>();

  /**
   * @param source - the `graph` entries of the catalog now, in registration order; empty without a catalog.
   * @param now - the clock, for the metadata cache.
   */
  constructor(source: () => readonly GraphEntry[], now: () => number = Date.now) {
    this.source = source;
    this.now = now;
  }

  /** @returns the `graph` entries of the catalog now. */
  entries(): readonly GraphEntry[] {
    return this.source();
  }

  /**
   * @param target - the place a call names.
   * @param fallback - the default place of the workflow the call is about.
   * @returns the place, or why there is none; see {@link choosePlace}.
   */
  choose(
    target: LookupTarget | null | undefined,
    fallback: LookupTarget | null = null,
  ): PlaceChoice {
    return choosePlace(this.source(), target, fallback);
  }

  /**
   * @param entry - a place with a node catalog.
   * @param signal - ends the wait early.
   * @returns the place's node catalog.
   * @throws LookupFailure when the place does not answer within `WORKFLOW_LIMITS.nodeCatalogWaitMs` or fails.
   */
  async nodeCatalog(entry: GraphEntry, signal?: AbortSignal): Promise<ObjectInfo> {
    if (entry.nodeCatalog === undefined) {
      throw new LookupFailure(entry, "The node catalog", "not given");
    }
    try {
      const body = await within(
        Promise.resolve().then(() => entry.nodeCatalog?.() ?? {}),
        WORKFLOW_LIMITS.nodeCatalogWaitMs,
        signal,
      );
      return parseObjectInfo(body);
    } catch (error) {
      throw new LookupFailure(entry, "The node catalog", error);
    }
  }

  /**
   * @param entry - a place that lists its model files.
   * @param folder - a model folder.
   * @param signal - ends the wait early.
   * @returns the names of the files in the folder, as the place gives them (strings only).
   * @throws LookupFailure when the place does not answer in time or fails.
   */
  async modelFiles(entry: GraphEntry, folder: string, signal?: AbortSignal): Promise<string[]> {
    if (entry.listModelFiles === undefined) {
      throw new LookupFailure(entry, "The model files", "not listed");
    }
    try {
      const files: unknown = await within(
        Promise.resolve().then(() => entry.listModelFiles?.(folder) ?? []),
        WORKFLOW_LIMITS.nodeCatalogWaitMs,
        signal,
      );
      return Array.isArray(files)
        ? files.filter((file): file is string => typeof file === "string")
        : [];
    } catch (error) {
      throw new LookupFailure(entry, "The model files", error);
    }
  }

  /**
   * @param entry - a place that keeps a run history.
   * @param limit - the most runs to read.
   * @param signal - ends the wait early.
   * @returns the place's latest finished runs, the latest first.
   * @throws LookupFailure when the place does not answer in time or fails.
   */
  async runs(
    entry: GraphEntry,
    limit: number,
    signal?: AbortSignal,
  ): Promise<Array<{ run: string; queuedAt: string | null; graph: Graph }>> {
    if (entry.listRuns === undefined) throw new LookupFailure(entry, "The run history", "not kept");
    try {
      return await within(
        Promise.resolve().then(() => entry.listRuns?.(limit) ?? []),
        WORKFLOW_LIMITS.nodeCatalogWaitMs,
        signal,
      );
    } catch (error) {
      throw new LookupFailure(entry, "The run history", error);
    }
  }

  /**
   * @param entry - a place with a saved workflow library.
   * @param signal - ends the wait early.
   * @returns the saved workflows as the place lists them (latest change first), not yet cut or made one line.
   * @throws LookupFailure when the place does not answer in time or fails.
   */
  async savedWorkflows(
    entry: GraphEntry,
    signal?: AbortSignal,
  ): Promise<Array<{ path: string; modifiedAt: string | null; bytes: number | null }>> {
    if (entry.listSavedWorkflows === undefined) {
      throw new LookupFailure(entry, "The saved workflows", "not listed");
    }
    try {
      return await within(
        Promise.resolve().then(() => entry.listSavedWorkflows?.() ?? []),
        WORKFLOW_LIMITS.nodeCatalogWaitMs,
        signal,
      );
    } catch (error) {
      throw new LookupFailure(entry, "The saved workflows", error);
    }
  }

  /**
   * @param entry - a place with a saved workflow library.
   * @param path - a path `savedWorkflows` gave.
   * @param signal - ends the wait early.
   * @returns the saved document as the place keeps it; null when there is no file at the path.
   * @throws LookupFailure when the place does not answer in time or fails.
   */
  async savedWorkflow(entry: GraphEntry, path: string, signal?: AbortSignal): Promise<unknown> {
    if (entry.readSavedWorkflow === undefined) {
      throw new LookupFailure(entry, "The saved workflow", "not readable");
    }
    try {
      return await within(
        Promise.resolve().then(() => entry.readSavedWorkflow?.(path) ?? null),
        WORKFLOW_LIMITS.nodeCatalogWaitMs,
        signal,
      );
    } catch (error) {
      throw new LookupFailure(entry, "The saved workflow", error);
    }
  }

  /**
   * @param entry - a place.
   * @returns a reader of the place's model file metadata through the cache; null when the place gives none.
   */
  metadataReader(
    entry: GraphEntry | null,
  ): ((folder: string, file: string) => Promise<Record<string, string> | null>) | null {
    if (entry?.modelFileMetadata === undefined) return null;
    return (folder, file) => {
      const key = JSON.stringify([entry.provider, entry.target, folder, file]);
      const now = this.now();
      const hit = this.metadataCache.get(key);
      if (hit !== undefined && now - hit.at < LOOKUP_LIMITS.metadataTtlMs) return hit.value;
      const value = Promise.resolve().then(() => entry.modelFileMetadata?.(folder, file) ?? null);
      const kept: MetadataEntry = { at: now, value };
      this.metadataCache.delete(key);
      this.metadataCache.set(key, kept);
      value.catch(() => {
        if (this.metadataCache.get(key) === kept) this.metadataCache.delete(key);
      });
      // The map keeps insertion order: the first key is the oldest.
      while (this.metadataCache.size > METADATA_ENTRIES) {
        const oldest = this.metadataCache.keys().next().value;
        if (oldest === undefined) break;
        this.metadataCache.delete(oldest);
      }
      return value;
    };
  }

  /**
   * @param entry - a place.
   * @returns a reader of the families the user declared for the place's model files (not cached); null when the place
   *   keeps none.
   */
  declaredReader(
    entry: GraphEntry | null,
  ): ((folder: string, file: string) => Promise<string | null>) | null {
    if (entry?.declaredModelFamily === undefined) return null;
    return (folder, file) =>
      Promise.resolve().then(() => entry.declaredModelFamily?.(folder, file) ?? null);
  }

  /**
   * Tell the families of the model files of graphs, with the user's declarations and the metadata of the place when it
   * gives them; see {@link tellFamilies}. Never throws.
   * @param entry - the place; null for none (file names only).
   * @param graphs - the graphs.
   * @param signal - ends the reads early.
   */
  families(entry: GraphEntry | null, graphs: readonly ApiGraph[], signal?: AbortSignal) {
    return tellFamilies(graphs, this.metadataReader(entry), {
      maxFiles: LOOKUP_LIMITS.familyFiles,
      waitMs: LOOKUP_LIMITS.familyWaitMs,
      readDeclared: this.declaredReader(entry),
      ...(signal === undefined ? {} : { signal }),
    });
  }

  /**
   * Check whether a graph can run on a place: the node classes and model files it lacks, the families of the model
   * files, and the family warnings.
   * @param entry - a place with a node catalog.
   * @param graph - the graph.
   * @param signal - ends the waits early.
   * @returns the report.
   * @throws LookupFailure when the node catalog cannot be read.
   */
  async readiness(
    entry: GraphEntry,
    graph: ApiGraph,
    signal?: AbortSignal,
  ): Promise<ReadinessReport> {
    const listing = entry.listModelFiles === undefined ? [] : modelFoldersFor(nodeClasses(graph));
    const [catalog, library, families] = await Promise.all([
      this.nodeCatalog(entry, signal),
      Promise.all(
        listing.map(async (folder): Promise<[string, string[]] | null> => {
          try {
            return [folder, await this.modelFiles(entry, folder, signal)];
          } catch {
            // A folder that cannot be listed falls back to the choices of the node catalog.
            return null;
          }
        }),
      ),
      this.families(entry, [graph], signal),
    ]);
    const files = new Map(library.filter((pair) => pair !== null));
    const found = workflowReadiness(graph, catalog, files.size === 0 ? undefined : files);
    return {
      ready: found.ready,
      missing_nodes: found.missingNodes.map((name) => inline(name)),
      missing_models: found.missingModels.map(use),
      unverifiable: found.unverifiable.map(use),
      warnings: warningLines(familyWarnings(graph, families.resolver)),
      families: modelFileFamilies(families.itemsOf(graph)),
      ...declarability(entry),
    };
  }
}

/**
 * @param entry - a place.
 * @returns whether the user can declare the families of its model files, and the families to choose when so.
 */
export function declarability(
  entry: GraphEntry,
): Pick<ReadinessReport, "declarable" | "family_choices"> {
  const declarable = entry.declareModelFamily !== undefined;
  const choices: FamilyChoice[] = declarable
    ? MODEL_FAMILIES.map((family) => ({ id: family.id, name: family.name }))
    : [];
  return { declarable, family_choices: choices };
}

/**
 * @param ref - a model file a loader names.
 * @returns it as the wire gives it, the file name on one line.
 */
function use(ref: { nodeId: string; input: string; file: string }): ModelFileUse {
  return { node: ref.nodeId, input: ref.input, file: inline(ref.file) };
}

/**
 * @param graph - a graph.
 * @returns the ID its canonical blob has in the asset store (the SHA-256 hex digest of the canonical bytes), or null
 *   for a graph that cannot be stored.
 */
export function graphBlobId(graph: ApiGraph): string | null {
  try {
    return createHash("sha256").update(canonicalGraph(graph)).digest("hex");
  } catch {
    return null;
  }
}

/**
 * @param runs - the runs a place answered, the latest first.
 * @param slice - the project's workflows, to tell which run is already a template.
 * @returns the runs as a listing gives them: the node classes each once, sorted, cut; the template made from the same
 *   graph, if any.
 */
export function serverRunItems(
  runs: ReadonlyArray<{ run: string; queuedAt: string | null; graph: Graph }>,
  slice: WorkflowSlice,
): ServerRunItem[] {
  const byBlob = new Map<string, string>();
  const items = Object.values(slice.items).toSorted((a, b) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0,
  );
  for (const item of items) if (!byBlob.has(item.graph)) byBlob.set(item.graph, item.id);
  return runs.map((run) => {
    const graph: ApiGraph = run.graph;
    const blob = graphBlobId(graph);
    const classes = [...new Set(Object.values(graph).map((node) => inline(node.class_type, 100)))]
      .toSorted()
      .slice(0, RUN_CLASSES);
    return {
      run: inline(run.run),
      queued_at: run.queuedAt === null ? null : inline(run.queuedAt, 40),
      nodes: Object.keys(graph).length,
      classes,
      imported: blob === null ? null : (byBlob.get(blob) ?? null),
    };
  });
}

/**
 * @param saved - the saved workflows a place listed, the latest change first.
 * @returns them as a listing gives them, in the same order: the time on one line and cut, the size a finite
 *   non-negative number or null. A file whose path would not come back whole (it is not a path of the library, or it
 *   changes when it is put on one line and cut) is not listed: the path a listing gives is the one an import sends.
 */
export function savedWorkflowItems(
  saved: ReadonlyArray<{ path: string; modifiedAt: string | null; bytes: number | null }>,
): SavedWorkflowItem[] {
  const importable = saved.filter(
    (file) => isSavedWorkflowPath(file.path) && inline(file.path, SAVED_PATH_CHARS) === file.path,
  );
  return importable.map((file) => ({
    path: file.path,
    modified_at: file.modifiedAt === null ? null : inline(file.modifiedAt, 40),
    bytes:
      typeof file.bytes === "number" && Number.isFinite(file.bytes) && file.bytes >= 0
        ? file.bytes
        : null,
  }));
}
