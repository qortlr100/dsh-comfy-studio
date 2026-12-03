/**
 * The model families of the files a graph loads (stage 4-4): which base models and LoRAs a graph names, which family
 * each belongs to, and a family resolver (`FamilyResolver`) for the family warnings of `@cs/comfy/family-checks`. The
 * rules and every family value are the library's (`@cs/comfy/model-families`); this module only gathers the files and
 * their metadata. The design is `docs/archive/PLAN_4-4.md`.
 *
 * A file's family is told in the order the library fixes: what the user declared for the file on the place to run
 * (`GraphLookups.declaredModelFamily`, stored by the server registry; stage 7-4), then the file's metadata when the
 * place gives it, then the file name. The declarations of every file are read first, and a declared file's metadata
 * is not asked for. Reading never blocks: the declarations and then at most `maxFiles` metadata reads share one wait,
 * a declaration that fails or does not come counts as none, and a file whose metadata does not come is told by its
 * name.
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
  /**
   * `none`: no metadata was asked for although a file is not declared; `all`: every file that is not declared was asked
   * and answered in time (also when every file is declared); `some`: not every one was or did.
   */
  metadata: "none" | "all" | "some";
}

/** How {@link tellFamilies} reads declarations and metadata. */
export interface TellOptions {
  /** The most distinct files whose metadata is asked for. */
  maxFiles: number;
  /** The longest all reads together (declarations and metadata) may take, in milliseconds. */
  waitMs: number;
  /**
   * Reads the family the user declared for a model file of the place to run; absent or null when the place keeps no
   * declarations, and then no file is declared. Not cached: a declaration the user just made counts at once.
   */
  readDeclared?: ((folder: string, file: string) => Promise<string | null>) | null;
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
 * Tell the family of every base model and LoRA some graphs load. Never throws: a declaration read that fails or does
 * not answer in time counts as none, and a metadata read that fails or does not answer in time leaves that file to its
 * name.
 * @param graphs - the graphs.
 * @param readMetadata - reads a model file's safetensors metadata from the place to run; null when the place gives
 *   none, and then every file that is not declared is told by its name.
 * @param options - how many files to ask about, how long to wait, and the reader of the user's declarations.
 * @returns the findings.
 */
export async function tellFamilies(
  graphs: readonly ApiGraph[],
  readMetadata: ((folder: string, file: string) => Promise<Record<string, string> | null>) | null,
  options: TellOptions,
): Promise<FamilyFindings> {
  const started = Date.now();
  const distinct = new Map<string, { folder: string; file: string }>();
  for (const graph of graphs) {
    for (const use of familyFileUses(graph)) {
      const key = fileKey(use.folder, use.file);
      if (!distinct.has(key)) distinct.set(key, { folder: use.folder, file: use.file });
    }
  }

  const declared = new Map<string, string>();
  const readDeclared = options.readDeclared ?? null;
  if (readDeclared !== null) {
    const reads = [...distinct].map(([key, { folder, file }]) =>
      Promise.resolve()
        .then(() => readDeclared(folder, file))
        .then(
          (family) =>
            typeof family === "string" && familyById(family) !== undefined
              ? declared.set(key, family)
              : undefined,
          () => undefined,
        ),
    );
    await settle(reads, options);
  }
  // A declaration that comes after the wait is not used: the map is read once, here.
  const declaredNow = new Map(declared);

  const undeclared = [...distinct].filter(([key]) => !declaredNow.has(key));
  const answers = new Map<string, Record<string, string> | null>();
  const asked = readMetadata === null ? [] : undeclared.slice(0, Math.max(0, options.maxFiles));
  const reads = asked.map(([key, { folder, file }]) =>
    Promise.resolve()
      .then(() => readMetadata?.(folder, file) ?? null)
      .then(
        (raw) => answers.set(key, raw),
        () => undefined,
      ),
  );
  await settle(reads, { ...options, waitMs: Math.max(0, options.waitMs - (Date.now() - started)) });
  const answered = new Map(answers);

  const known = new Map<string, FileFamily>();
  /** @returns what is known of a file: its declaration, else its metadata when that came, else its name. */
  const familyOf = (folder: string, file: string): FileFamily => {
    const key = fileKey(folder, file);
    const hit = known.get(key);
    if (hit !== undefined) return hit;
    const raw = answered.get(key);
    const parsed = parseModelMetadata(raw === undefined ? null : raw);
    const detected = detectFamily({
      file,
      metadata: parsed.metadata,
      declared: declaredNow.get(key) ?? null,
    });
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
      distinct.size > 0 && undeclared.length === 0
        ? "all"
        : readMetadata === null || asked.length === 0
          ? "none"
          : answered.size === asked.length && asked.length === undeclared.length
            ? "all"
            : "some",
  };
}

/**
 * @param items - the model files of a graph with their families.
 * @returns the files as the wire lists them (`ModelFileFamily`): the file name on one line, cut short.
 */
export function modelFileFamilies(items: readonly GraphModelFamily[]): ModelFileFamily[] {
  return items.map((item) => {
    const file = inline(item.file);
    return {
      node: item.nodeId,
      input: item.input,
      folder: item.folder,
      file,
      intact: file === item.file,
      family: item.familyId,
      family_name: familyById(item.familyId)?.name ?? null,
      evidence: item.evidence,
    };
  });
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
