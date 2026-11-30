/**
 * The model families of the files a graph loads (stage 4-4): which base models and LoRAs a graph names, which family
 * each belongs to, and a family resolver (`FamilyResolver`) for the family warnings of `@cs/comfy/family-checks`. The
 * rules and every family value are the library's (`@cs/comfy/model-families`); this module only gathers the files and
 * their metadata. The design is `docs/archive/PLAN_4-4.md`.
 *
 * A file's family is told in the order the library fixes: what the user declared (no storage for that exists yet, so
 * that step is always empty), then the file's metadata when the place to run gives it, then the file name. Reading
 * metadata never blocks: at most `maxFiles` files are asked, all within one wait, and a file whose metadata does not
 * come is told by its name.
 *
 * @module @cs/workflow/families
 */
import type { GraphProblem } from "@cs/comfy/graph-patch";
import {
  detectFamily,
  familyById,
  familyProfile,
  isFamilyModelFolder,
  type FamilyDetection,
  type FamilyResolver,
} from "@cs/comfy/model-families";
import { MODEL_LOADER_FOLDERS } from "@cs/comfy/model-loaders";
import { parseModelMetadata } from "@cs/comfy/protocol";
import type { GraphModelFamily } from "@cs/comfy/types";
import type { ApiGraph } from "@cs/comfy/workflow";
import type { ModelFileFamily } from "./lookup-wire.ts";
import { inline } from "./server-text.ts";

/** A model file a graph loads, with the folder its loader reads it from. */
export interface FamilyFileUse {
  nodeId: string;
  input: string;
  folder: string;
  file: string;
}

/**
 * @param a - a node ID.
 * @param b - another.
 * @returns their order: numbers by value, then text.
 */
function compareIds(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * @param graph - a graph.
 * @returns every literal file name a loader input of the graph names in a folder that has families (base models and
 *   LoRAs), in node ID order. Other model files (VAEs, text encoders) have no family.
 */
export function familyFileUses(graph: ApiGraph): FamilyFileUse[] {
  const out: FamilyFileUse[] = [];
  for (const nodeId of Object.keys(graph).toSorted(compareIds)) {
    const node = graph[nodeId];
    if (node === undefined) continue;
    const folders = Object.hasOwn(MODEL_LOADER_FOLDERS, node.class_type)
      ? MODEL_LOADER_FOLDERS[node.class_type]
      : undefined;
    if (folders === undefined) continue;
    for (const [input, folder] of Object.entries(folders)) {
      const value = Object.hasOwn(node.inputs, input) ? node.inputs[input] : undefined;
      if (typeof value !== "string" || value.trim() === "" || !isFamilyModelFolder(folder))
        continue;
      out.push({ nodeId, input, folder, file: value });
    }
  }
  return out;
}

/** What is known of one model file. */
interface FileFamily extends FamilyDetection {
  triggerWords: string[];
}

/** What telling the families of graphs found. */
export interface FamilyFindings {
  /** The rules of a model file's family, for `familyWarnings`; undefined for a file of no known family. */
  resolver: FamilyResolver;
  /** The model files of a graph with their families, in node ID order. */
  itemsOf(graph: ApiGraph): GraphModelFamily[];
  /** `none`: no metadata was asked for; `all`: every file asked answered in time; `some`: not every one did. */
  metadata: "none" | "all" | "some";
}

/** How {@link tellFamilies} reads metadata. */
export interface TellOptions {
  /** The most distinct files whose metadata is asked for. */
  maxFiles: number;
  /** The longest all reads together may take, in milliseconds. */
  waitMs: number;
  /** Ends the wait early. */
  signal?: AbortSignal;
}

/**
 * @param folder - a model folder.
 * @param file - a file in it.
 * @returns the key that tells two files apart.
 */
function fileKey(folder: string, file: string): string {
  return JSON.stringify([folder, file]);
}

/**
 * Wait for the reads, the time limit or the signal, whichever comes first.
 * @param reads - the reads.
 * @param options - the limit and the signal.
 */
async function settle(reads: readonly Promise<unknown>[], options: TellOptions): Promise<void> {
  if (reads.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, options.waitMs);
    onAbort = () => {
      resolve();
    };
    if (options.signal?.aborted === true) resolve();
    else options.signal?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    await Promise.race([Promise.allSettled(reads), late]);
  } finally {
    clearTimeout(timer);
    if (onAbort !== undefined) options.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Tell the family of every base model and LoRA some graphs load. Never throws: a read that fails or does not answer
 * in time leaves that file to its name.
 * @param graphs - the graphs.
 * @param readMetadata - reads a model file's safetensors metadata from the place to run; null when the place gives
 *   none, and then every file is told by its name.
 * @param options - how many files to ask about and how long to wait.
 * @returns the findings.
 */
export async function tellFamilies(
  graphs: readonly ApiGraph[],
  readMetadata: ((folder: string, file: string) => Promise<Record<string, string> | null>) | null,
  options: TellOptions,
): Promise<FamilyFindings> {
  const distinct = new Map<string, { folder: string; file: string }>();
  for (const graph of graphs) {
    for (const use of familyFileUses(graph)) {
      const key = fileKey(use.folder, use.file);
      if (!distinct.has(key)) distinct.set(key, { folder: use.folder, file: use.file });
    }
  }
  const answers = new Map<string, Record<string, string> | null>();
  const asked = readMetadata === null ? [] : [...distinct].slice(0, Math.max(0, options.maxFiles));
  const reads = asked.map(([key, { folder, file }]) =>
    Promise.resolve()
      .then(() => readMetadata?.(folder, file) ?? null)
      .then(
        (raw) => answers.set(key, raw),
        () => undefined,
      ),
  );
  await settle(reads, options);

  const known = new Map<string, FileFamily>();
  /** @returns what is known of a file: from its metadata when that came, else from its name. */
  const familyOf = (folder: string, file: string): FileFamily => {
    const key = fileKey(folder, file);
    const hit = known.get(key);
    if (hit !== undefined) return hit;
    const raw = answers.get(key);
    const parsed = parseModelMetadata(raw === undefined ? null : raw);
    const detected = detectFamily({ file, metadata: parsed.metadata });
    const found: FileFamily = {
      ...detected,
      triggerWords: folder === "loras" ? parsed.triggerWords : [],
    };
    known.set(key, found);
    return found;
  };
  for (const { folder, file } of distinct.values()) familyOf(folder, file);

  return {
    resolver: (folder, file) => familyProfile(familyOf(folder, file).familyId, file),
    itemsOf: (graph) =>
      familyFileUses(graph).map((use) => {
        const found = familyOf(use.folder, use.file);
        return {
          nodeId: use.nodeId,
          input: use.input,
          folder: use.folder,
          file: use.file,
          familyId: found.familyId,
          evidence: found.evidence,
          triggerWords: found.triggerWords,
        };
      }),
    metadata:
      readMetadata === null || asked.length === 0
        ? "none"
        : answers.size === asked.length && asked.length === distinct.size
          ? "all"
          : "some",
  };
}

/**
 * @param items - the model files of a graph with their families.
 * @returns the files as the wire lists them (`ModelFileFamily`): the file name on one line, cut short.
 */
export function modelFileFamilies(items: readonly GraphModelFamily[]): ModelFileFamily[] {
  return items.map((item) => ({
    node: item.nodeId,
    input: item.input,
    file: inline(item.file),
    family: item.familyId,
    family_name: familyById(item.familyId)?.name ?? null,
    evidence: item.evidence,
  }));
}

/**
 * @param problems - family warnings.
 * @returns one line per warning: `node <id>.<input>: <the library's sentence>`.
 */
export function warningLines(problems: readonly GraphProblem[]): string[] {
  return problems.map((problem) => {
    const where =
      problem.nodeId === ""
        ? ""
        : `node ${inline(problem.nodeId)}${problem.input === undefined ? "" : `.${problem.input}`}: `;
    return `${where}${problem.message}`;
  });
}
