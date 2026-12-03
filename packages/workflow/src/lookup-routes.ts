/**
 * The routes of the workflow component's lookups ({@link LOOKUP_ROUTES}), registered as dsh Connection Fetch routes
 * (only the signed-in owner reaches them; no agent tool reaches them). A view cannot call a read operation, so these
 * answer what the views need: the field candidates of a workflow, the runs a place remembers, the workflows saved on
 * it, and a workflow's readiness on a place. Each of those is a GET that changes nothing. The answers are the shapes of
 * `lookup-wire.ts`.
 *
 * One route writes: the user declares the family of a model file of a place (`declareFamily`, stage 7-4). The
 * declaration is the place's own (the catalog entry's `declareModelFamily`; the server registry keeps it), not a
 * project record, and no agent tool writes one: it is the user's word on what a file is.
 *
 * A bad query answers 400 and an unknown project or workflow 404, with the error body every `/api/cs` route answers
 * (`{ error, code }`, which the shell's `csShell.api` turns into an `ApiFailure`). A place that cannot be chosen or
 * read is an answer, not a refusal: the request itself worked. The design is `docs/archive/PLAN_4-4.md`.
 *
 * @module @cs/workflow/lookup-routes
 */
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import { familyById, isFamilyModelFolder } from "@cs/comfy/model-families";
import { listInputCandidates, type ObjectInfo } from "@cs/comfy/workflow";
import { ProjectError } from "@cs/project";
import type { AssetId, ProjectId, ProjectState, RecordId } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { z } from "zod";
import { readGraph, storableField, trimField } from "./files.ts";
import {
  LOOKUP_LIMITS,
  LOOKUP_ROUTES,
  type CandidatesAnswer,
  type DeclareFamilyBody,
  type LookupTarget,
  type ReadinessAnswer,
  type ServerRunsAnswer,
  type ServerSavedAnswer,
} from "./lookup-wire.ts";
import {
  LookupFailure,
  placeText,
  savedWorkflowItems,
  serverRunItems,
  unsupportedText,
  type Lookups,
} from "./lookups.ts";
import { inline } from "./server-text.ts";
import type { WorkflowItem, WorkflowSlice, WorkflowTarget } from "./types.ts";

/** What the routes ask of the host. */
export interface LookupRouteDeps {
  lookups: Lookups;
  /** A project's current state; throws ProjectError `unknown_project`. */
  stateOf(project: ProjectId): ProjectState;
  /** The bytes of an asset the store holds; throws ProjectError `unknown_asset`. */
  read(asset: AssetId): Uint8Array;
  /** The node catalog of a place, or undefined when it has none or it did not answer in time. */
  objectInfo(target: WorkflowTarget | null, signal?: AbortSignal): Promise<ObjectInfo | undefined>;
  /** Told about a failure answered with 500. */
  onInternalError(error: unknown): void;
}

/** The longest ID a query may give. */
const ID_CHARS = 200;
/** The longest model file name a declaration takes, in characters (code points); the server registry's limit. */
const FILE_CHARS = 1_000;
/** A control character (line breaks among them) or a Unicode line or paragraph separator. */
const BREAK = /[\p{Cc}\p{Zl}\p{Zp}]/u;
/** The longest refusal of a place put into an answer. */
const MESSAGE_CHARS = 500;

/** A refusal with its status and code. */
class RouteError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "RouteError";
  }
}

/** The HTTP status of each refused Project call a query can cause; any other code answers 409. */
const STATUS_OF: Partial<Record<ProjectError["code"], 400 | 404>> = {
  unknown_project: 404,
  unknown_asset: 404,
  invalid_params: 400,
};

/**
 * @param value - a JSON value.
 * @param status - the HTTP status.
 * @returns a JSON response that is not cached.
 */
function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * @param error - what a route threw.
 * @param onInternalError - told about an unexpected failure.
 * @returns the error response `{error, code}` of every `/api/cs` route.
 */
function failure(error: unknown, onInternalError: (error: unknown) => void): Response {
  if (error instanceof RouteError)
    return json({ error: error.message, code: error.code }, error.status);
  if (error instanceof ProjectError) {
    return json({ error: error.message, code: error.code }, STATUS_OF[error.code] ?? 409);
  }
  onInternalError(error);
  return json({ error: "The workflow route failed.", code: "internal_error" }, 500);
}

/**
 * @param query - the query.
 * @param name - a parameter.
 * @returns its value.
 * @throws RouteError 400 `invalid_params` when it is missing, empty or too long.
 */
function required(query: URLSearchParams, name: string): string {
  const value = query.get(name);
  if (value === null || value === "" || value.length > ID_CHARS) {
    throw new RouteError(400, `'${name}' must be given.`, "invalid_params");
  }
  return value;
}

/**
 * @param query - the query.
 * @returns the place `provider` and `target` name together; null when neither is given.
 * @throws RouteError 400 `invalid_params` when only one is given, or one is empty or too long.
 */
function targetOf(query: URLSearchParams): LookupTarget | null {
  const provider = query.get("provider");
  const target = query.get("target");
  if (provider === null && target === null) return null;
  if (provider === null || target === null) {
    throw new RouteError(400, "'provider' and 'target' go together.", "invalid_params");
  }
  return { provider: required(query, "provider"), target: required(query, "target") };
}

/**
 * @param query - the query.
 * @returns the `limit`, or the default when absent.
 * @throws RouteError 400 `invalid_params` for a value that is not a whole number in range.
 */
function limitOf(query: URLSearchParams): number {
  const raw = query.get("limit");
  if (raw === null) return LOOKUP_LIMITS.serverRuns;
  const value = /^\d{1,3}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(value) || value < 1 || value > LOOKUP_LIMITS.serverRunsMax) {
    throw new RouteError(
      400,
      `'limit' must be a whole number from 1 to ${String(LOOKUP_LIMITS.serverRunsMax)}.`,
      "invalid_params",
    );
  }
  return value;
}

/**
 * @param deps - the routes' host.
 * @param query - the query.
 * @returns the project's state.
 * @throws RouteError 400, or ProjectError `unknown_project` (404).
 */
function stateOfQuery(deps: LookupRouteDeps, query: URLSearchParams): ProjectState {
  return deps.stateOf(brandString<ProjectId>(required(query, "project")));
}

/**
 * @param state - a project's state.
 * @param query - the query.
 * @returns the workflow the query names.
 * @throws RouteError 400 without one, 404 `unknown_workflow` for one the project does not have.
 */
function workflowOfQuery(state: ProjectState, query: URLSearchParams): WorkflowItem {
  const id = required(query, "workflow");
  const items = state.components.workflow?.items ?? {};
  const item = Object.hasOwn(items, id) ? items[brandString<RecordId>(id)] : undefined;
  if (item === undefined) {
    throw new RouteError(404, "The project has no such workflow.", "unknown_workflow");
  }
  return item;
}

/** `GET` {@link LOOKUP_ROUTES.candidates}. */
async function candidates(deps: LookupRouteDeps, request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const state = stateOfQuery(deps, query);
  const item = workflowOfQuery(state, query);
  const graph = readGraph(deps.read(item.graph));
  const info = await deps.objectInfo(item.target, request.signal);
  const exposed = new Set(item.fields.map((field) => field.id));
  const answer: CandidatesAnswer = {
    catalog: info !== undefined,
    candidates: listInputCandidates(graph, info).flatMap((candidate) => {
      const field = trimField(candidate.param);
      if (!storableField(field)) return [];
      const title = graph[candidate.nodeId]?._meta?.title;
      return [
        {
          node: candidate.nodeId,
          input: candidate.input,
          class_type: candidate.classType,
          title: typeof title === "string" && title !== "" ? title : null,
          field,
          exposed: exposed.has(field.id),
        },
      ];
    }),
  };
  return json(answer);
}

/** `GET` {@link LOOKUP_ROUTES.serverRuns}. */
async function serverRuns(deps: LookupRouteDeps, request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const target = targetOf(query);
  const limit = limitOf(query);
  const state = stateOfQuery(deps, query);
  const choice = deps.lookups.choose(target);
  if (choice.entry === null) {
    const answer: ServerRunsAnswer = { supported: false, target: null, message: choice.message };
    return json(answer);
  }
  if (choice.entry.listRuns === undefined) {
    const answer: ServerRunsAnswer = {
      supported: false,
      target: choice.target,
      message: unsupportedText(choice.target, "listRuns"),
    };
    return json(answer);
  }
  let answer: ServerRunsAnswer;
  try {
    const runs = await deps.lookups.runs(choice.entry, limit, request.signal);
    const slice: WorkflowSlice = state.components.workflow ?? { items: {} };
    answer = {
      supported: true,
      ok: true,
      target: choice.target,
      runs: serverRunItems(runs.slice(0, limit), slice),
    };
  } catch (error) {
    if (!(error instanceof LookupFailure)) throw error;
    answer = { supported: true, ok: false, target: choice.target, message: error.message };
  }
  return json(answer);
}

/** `GET` {@link LOOKUP_ROUTES.serverSaved}. */
async function serverSaved(deps: LookupRouteDeps, request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const target = targetOf(query);
  stateOfQuery(deps, query);
  const choice = deps.lookups.choose(target);
  if (choice.entry === null) {
    const answer: ServerSavedAnswer = { supported: false, target: null, message: choice.message };
    return json(answer);
  }
  if (choice.entry.listSavedWorkflows === undefined) {
    const answer: ServerSavedAnswer = {
      supported: false,
      target: choice.target,
      message: unsupportedText(choice.target, "listSavedWorkflows"),
    };
    return json(answer);
  }
  let answer: ServerSavedAnswer;
  try {
    const saved = await deps.lookups.savedWorkflows(choice.entry, request.signal);
    answer = {
      supported: true,
      ok: true,
      target: choice.target,
      total: saved.length,
      workflows: savedWorkflowItems(saved.slice(0, LOOKUP_LIMITS.savedWorkflowsMax)),
    };
  } catch (error) {
    if (!(error instanceof LookupFailure)) throw error;
    answer = { supported: true, ok: false, target: choice.target, message: error.message };
  }
  return json(answer);
}

/** `GET` {@link LOOKUP_ROUTES.readiness}. */
async function readiness(deps: LookupRouteDeps, request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const target = targetOf(query);
  const state = stateOfQuery(deps, query);
  const item = workflowOfQuery(state, query);
  const choice = deps.lookups.choose(target, item.target);
  if (choice.entry === null) {
    const answer: ReadinessAnswer = { target: null, message: choice.message };
    return json(answer);
  }
  if (choice.entry.nodeCatalog === undefined) {
    const answer: ReadinessAnswer = {
      target: choice.target,
      ok: false,
      message: unsupportedText(choice.target, "nodeCatalog"),
    };
    return json(answer);
  }
  const graph = readGraph(deps.read(item.graph));
  let answer: ReadinessAnswer;
  try {
    const found = await deps.lookups.readiness(choice.entry, graph, request.signal);
    answer = { target: choice.target, ok: true, ...found };
  } catch (error) {
    if (!(error instanceof LookupFailure)) throw error;
    answer = { target: choice.target, ok: false, message: error.message };
  }
  return json(answer);
}

/** The body of {@link LOOKUP_ROUTES.declareFamily}; the rules are checked by the route. */
const declareBodySchema: z.ZodType<DeclareFamilyBody> = z.strictObject({
  project: z.string(),
  provider: z.string().optional(),
  target: z.string().optional(),
  folder: z.string(),
  file: z.string(),
  family: z.union([z.string(), z.null()]),
});

/**
 * @param request - the request.
 * @returns the declaration it carries, checked.
 * @throws RouteError 400 `invalid_params` for a body that is not one, or a bad folder, file name or family.
 */
async function declarationOf(request: Request): Promise<DeclareFamilyBody> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new RouteError(400, "The request body must be a JSON object.", "invalid_params");
  }
  const parsed = declareBodySchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where =
      issue === undefined || issue.path.length === 0 ? "" : ` at ${issue.path.join(".")}`;
    throw new RouteError(400, `The request body is not valid${where}.`, "invalid_params");
  }
  const body = parsed.data;
  const query = new URLSearchParams();
  query.set("project", body.project);
  if (body.provider !== undefined) query.set("provider", body.provider);
  if (body.target !== undefined) query.set("target", body.target);
  // The same checks as a query's: present, not empty, not too long, provider and target together.
  required(query, "project");
  targetOf(query);
  if (!isFamilyModelFolder(body.folder)) {
    throw new RouteError(
      400,
      "Only a file of checkpoints, diffusion_models or loras has a family.",
      "invalid_params",
    );
  }
  if (body.file === "" || Array.from(body.file).length > FILE_CHARS || BREAK.test(body.file)) {
    throw new RouteError(
      400,
      `The file name must be one line of 1 to ${String(FILE_CHARS)} characters.`,
      "invalid_params",
    );
  }
  if (body.family !== null && familyById(body.family) === undefined) {
    throw new RouteError(400, "There is no such model family.", "invalid_params");
  }
  return body;
}

/** `POST` {@link LOOKUP_ROUTES.declareFamily}. */
async function declareFamily(deps: LookupRouteDeps, request: Request): Promise<Response> {
  const body = await declarationOf(request);
  deps.stateOf(brandString<ProjectId>(body.project));
  const target =
    body.provider === undefined || body.target === undefined
      ? null
      : { provider: body.provider, target: body.target };
  const choice = deps.lookups.choose(target);
  if (choice.entry === null) throw new RouteError(409, choice.message, "not_declarable");
  const declare = choice.entry.declareModelFamily?.bind(choice.entry);
  if (declare === undefined) {
    throw new RouteError(
      409,
      `The place to run ${placeText(choice.target)} keeps no declared model families.`,
      "not_declarable",
    );
  }
  try {
    await declare(body.folder, body.file, body.family);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new RouteError(
      409,
      inline(`The model family could not be declared: ${message}`, MESSAGE_CHARS),
      "declare_failed",
    );
  }
  return json({ ok: true });
}

/**
 * @param deps - what the routes need.
 * @returns the Fetch routes of {@link LOOKUP_ROUTES}, for the Connection to register.
 */
export function lookupRoutes(deps: LookupRouteDeps): ConnectionFetchRoute[] {
  const guarded =
    (run: (request: Request) => Promise<Response>) =>
    async (request: Request): Promise<Response> => {
      try {
        return await run(request);
      } catch (error) {
        return failure(error, (internal) => {
          deps.onInternalError(internal);
        });
      }
    };
  return [
    {
      path: LOOKUP_ROUTES.candidates,
      methods: ["GET"],
      requestBody: "buffered",
      fetch: guarded((request) => candidates(deps, request)),
    },
    {
      path: LOOKUP_ROUTES.serverRuns,
      methods: ["GET"],
      requestBody: "buffered",
      fetch: guarded((request) => serverRuns(deps, request)),
    },
    {
      path: LOOKUP_ROUTES.serverSaved,
      methods: ["GET"],
      requestBody: "buffered",
      fetch: guarded((request) => serverSaved(deps, request)),
    },
    {
      path: LOOKUP_ROUTES.readiness,
      methods: ["GET"],
      requestBody: "buffered",
      fetch: guarded((request) => readiness(deps, request)),
    },
    {
      path: LOOKUP_ROUTES.declareFamily,
      methods: ["POST"],
      requestBody: "buffered",
      fetch: guarded((request) => declareFamily(deps, request)),
    },
  ];
}
