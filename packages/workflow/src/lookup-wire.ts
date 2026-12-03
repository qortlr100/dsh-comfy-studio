/**
 * The wire of the workflow component's lookups (stages 4-4 and 4-5): the operation names, the routes a view reads, and
 * the shapes they answer. A lookup reads a place to run (a `graph` entry of the catalog: a registered ComfyUI server)
 * for a workflow: its node catalog, its model files, the runs it remembers, the workflows saved on it.
 *
 * This file is the client face `@cs/workflow/lookup-wire`: it imports no host module, so a browser half can read it.
 * The design is `docs/archive/PLAN_4-4.md` and `docs/archive/PLAN_4-5.md`.
 *
 * @module @cs/workflow/lookup-wire
 */
import type { WorkflowParam } from "@cs/comfy/workflow";

/** The operation names of the lookups. All but `importRun` and `importSaved` are reads that write no record. */
export const LOOKUP_OPERATIONS = {
  nodeSearch: "workflow.node_search",
  node: "workflow.node",
  readiness: "workflow.readiness",
  modelFiles: "workflow.model_files",
  modelFamily: "workflow.model_family",
  serverRuns: "workflow.server_runs",
  /** Makes a template from a run the server remembers. A proposal when the agent calls it. */
  importRun: "workflow.import_run",
  /** Lists the workflows saved on the server (the ComfyUI frontend's own library). */
  serverSaved: "workflow.server_saved",
  /**
   * Makes a template from a workflow saved on the server: the saved document (UI format) is converted to a graph that
   * runs. A proposal when the agent calls it.
   */
  importSaved: "workflow.import_saved",
} as const;

/**
 * The routes a view calls (the signed-in owner only). The reads are GETs: a bad query answers 400 and an unknown
 * project or workflow 404, both with the body every `/api/cs` route answers (`{ error, code }`), and a place that
 * cannot be chosen or read is an answer (200), not a refusal. `declareFamily` is the one POST.
 */
export const LOOKUP_ROUTES = {
  /** `?project=<id>&workflow=<id>` → {@link CandidatesAnswer}. */
  candidates: "/api/cs/workflow/candidates",
  /** `?project=<id>[&provider=<p>&target=<t>][&limit=<n>]` → {@link ServerRunsAnswer}. */
  serverRuns: "/api/cs/workflow/server-runs",
  /** `?project=<id>&workflow=<id>[&provider=<p>&target=<t>]` → {@link ReadinessAnswer}. */
  readiness: "/api/cs/workflow/readiness",
  /** `?project=<id>[&provider=<p>&target=<t>]` → {@link ServerSavedAnswer}. */
  serverSaved: "/api/cs/workflow/server-saved",
  /**
   * `POST` {@link DeclareFamilyBody} → `{ ok: true }`: the user declares the family of one model file of a place to run
   * (`family: null` removes the declaration). The place is the one `provider` and `target` name, else the only one.
   * Refusals answer `{ error, code }`: 400 `invalid_params` for a bad body, folder, file name or family; 404
   * `unknown_project`; 409 `not_declarable` when no place can be chosen or the place keeps no declarations; 409
   * `declare_failed` when the place refuses the declaration (the message says why: a limit, a removed server).
   */
  declareFamily: "/api/cs/workflow/model-family",
} as const;

/** The limits of the lookups. */
export const LOOKUP_LIMITS = {
  /** Node classes one search answers: the default and the most. */
  nodeMatches: 20,
  nodeMatchesMax: 50,
  /** Model files one listing answers: the default and the most. */
  modelFiles: 50,
  modelFilesMax: 200,
  /** Server runs one listing answers: the default and the most. */
  serverRuns: 10,
  serverRunsMax: 50,
  /** Saved workflows one listing answers: the default of the agent's tool, and the most (which is what a view gets). */
  savedWorkflows: 30,
  savedWorkflowsMax: 200,
  /** The most model files of one workflow whose metadata is read to tell their families. */
  familyFiles: 12,
  /** The longest all metadata reads of one question may take, in milliseconds. */
  familyWaitMs: 5_000,
  /** How long a model file's metadata is kept in memory, in milliseconds. */
  metadataTtlMs: 5 * 60_000,
} as const;

/** A place to run, as a catalog key without its primitive. */
export interface LookupTarget {
  provider: string;
  target: string;
}

/** A model file a graph loads: the node, the input that names it, and the file. */
export interface ModelFileUse {
  node: string;
  input: string;
  file: string;
}

/** One literal input of a workflow's graph that could be an exposed field. */
export interface FieldCandidate {
  /** The node's id in the graph. */
  node: string;
  /** The input's name. */
  input: string;
  class_type: string;
  /** The node's `_meta.title`; null when it has none. */
  title: string | null;
  /** The exposed field this input would become, in the shape `workflow.update` takes for one field. */
  field: WorkflowParam;
  /** True when the template already exposes this input. */
  exposed: boolean;
}

/** The answer of {@link LOOKUP_ROUTES.candidates}. */
export interface CandidatesAnswer {
  /** Whether a node catalog of the workflow's place was read; without one the kinds are inferred from the values. */
  catalog: boolean;
  candidates: FieldCandidate[];
}

/** One run a server remembers. */
export interface ServerRunItem {
  run: string;
  /** ISO time the run was queued; null when the server does not say. */
  queued_at: string | null;
  /** The number of nodes of the run's graph. */
  nodes: number;
  /** The node classes of the graph, each once, sorted; at most 30. */
  classes: string[];
  /** The id of a template of this project made from the same graph; null when there is none. */
  imported: string | null;
}

/** The answer of {@link LOOKUP_ROUTES.serverRuns}. */
export type ServerRunsAnswer =
  /** No place to run, several and none chosen (`target` null), or a place that keeps no run history. */
  | { supported: false; target: LookupTarget | null; message: string }
  /** The place could not be read. The message is already scrubbed of secrets. */
  | { supported: true; ok: false; target: LookupTarget; message: string }
  | { supported: true; ok: true; target: LookupTarget; runs: ServerRunItem[] };

/** One workflow saved on a server (a file of the ComfyUI frontend's own library). */
export interface SavedWorkflowItem {
  /** The file's path inside the library, with `/` between folders; what `workflow.import_saved` takes. */
  path: string;
  /** ISO time the file last changed; null when the server does not say. */
  modified_at: string | null;
  /** The file's size in bytes; null when the server does not say. */
  bytes: number | null;
}

/** The answer of {@link LOOKUP_ROUTES.serverSaved}. */
export type ServerSavedAnswer =
  /** No place to run, several and none chosen (`target` null), or a place without a workflow library to read. */
  | { supported: false; target: LookupTarget | null; message: string }
  /** The place could not be read. The message is already scrubbed of secrets. */
  | { supported: true; ok: false; target: LookupTarget; message: string }
  /** `total` is how many the server has; `workflows` holds the latest changed of them. */
  | {
      supported: true;
      ok: true;
      target: LookupTarget;
      total: number;
      workflows: SavedWorkflowItem[];
    };

/** How a model file's family was told. */
export type FamilyEvidence = "declared" | "metadata" | "filename" | "unknown" | "conflict";

/** A model file of a graph with the family it belongs to. */
export interface ModelFileFamily extends ModelFileUse {
  /** The model folder the loader reads the file from (`checkpoints`, `diffusion_models`, `loras`). */
  folder: string;
  /**
   * True when `file` is the file's real name. A name with a line break or a very long one is cut for display, and a
   * declaration made from a cut name would never match, so a view offers to declare only intact files.
   */
  intact: boolean;
  /** The family's id (`@cs/comfy/model-families`); null when it is not known. */
  family: string | null;
  /** The family's name for people; null when it is not known. */
  family_name: string | null;
  evidence: FamilyEvidence;
}

/** What a readiness check found. */
export interface ReadinessReport {
  /** True when no node and no model file is missing. Warnings and unverifiable files do not make it false. */
  ready: boolean;
  /** Node classes the graph uses and the place does not have. */
  missing_nodes: string[];
  /** Model files the graph loads and the place does not have. */
  missing_models: ModelFileUse[];
  /** Model files the place gave no list to check against. */
  unverifiable: ModelFileUse[];
  /** Family warnings: values that do not suit the family of a model the graph loads. They never block a run. */
  warnings: string[];
  families: ModelFileFamily[];
  /** True when the place keeps the user's declared families, so a view can offer to declare one. */
  declarable: boolean;
  /** Every family the user can declare, in the library's order, when `declarable`; empty otherwise. */
  family_choices: FamilyChoice[];
}

/** A model family the user can declare. */
export interface FamilyChoice {
  /** The family's ID (`@cs/comfy/model-families`). */
  id: string;
  /** Its name for people. */
  name: string;
}

/** The body of {@link LOOKUP_ROUTES.declareFamily}. */
export interface DeclareFamilyBody {
  project: string;
  /** The place to run; both or neither. Neither means the only place. */
  provider?: string;
  target?: string;
  /** `checkpoints`, `diffusion_models` or `loras`. */
  folder: string;
  /** The file name as the readiness answer gives it. */
  file: string;
  /** A family ID of {@link ReadinessReport.family_choices}; null removes the declaration. */
  family: string | null;
}

/** The answer of {@link LOOKUP_ROUTES.readiness}. */
export type ReadinessAnswer =
  /** No place to run, or several and none chosen. */
  | { target: null; message: string }
  /** The place could not be read. The message is already scrubbed of secrets. */
  | { target: LookupTarget; ok: false; message: string }
  | ({ target: LookupTarget; ok: true } & ReadinessReport);

/** The params of `workflow.import_run`, as a view sends them through the operation route. */
export interface ImportRunParams {
  /** The place the run is read from; omitted when there is only one. */
  target?: LookupTarget;
  /** The run id a server-runs listing gave. */
  run: string;
  name?: string;
  description?: string;
}

/** The params of `workflow.import_saved`, as a view sends them through the operation route. */
export interface ImportSavedParams {
  /** The place the saved workflow is read from; omitted when there is only one. */
  target?: LookupTarget;
  /** The path a server-saved listing gave. */
  path: string;
  name?: string;
  description?: string;
}
