/**
 * The HTTP routes of the registry ({@link SERVER_ROUTES}), registered as dsh Connection Fetch
 * routes (only the signed-in owner reaches them; no agent tool reaches them). Every route takes
 * and answers JSON. A refusal answers `{ error, code }` (the view API's error body, which the
 * shell's `csShell.api` turns into an `ApiFailure`) with the status of its `ServerErrorCode`
 * (`errors.ts`); an unexpected failure answers 500 `internal_error`.
 *
 * The connection test and the model listing reach the server: `systemStats()` and `listModels()`
 * of the server's backend, each under {@link RouteDeps.timeoutMs} whatever the client's own
 * timeout. The backend is built with a signal that aborts its HTTP calls when that wait runs out
 * or the request is aborted (the page went away), so a hung server holds neither the route nor a
 * call behind it. Their failure is an answer, not a refusal
 * (`ok: false`, HTTP 200): the request itself worked. What a server answers is reduced to the
 * contract's fields, and every text in an answer (a failure's sentence, a version, a device or
 * file name) passes the scrubber (`scrub.ts`) with every secret value of the call.
 *
 * In a folder that has families, a listing that worked also tells each file's family from the
 * user's declarations and the file name (`families.ts`; no metadata is read here), and the family
 * route stores or removes a declaration. Neither reaches the server.
 *
 * The design is `docs/archive/PLAN_4-1.md`.
 *
 * @module @cs/comfy-servers/routes
 */
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import { isFamilyModelFolder } from "@cs/comfy/model-families";
import { MODEL_LOADER_FOLDERS } from "@cs/comfy/model-loaders";
import type { z } from "zod";
import type { BackendFactory, ServerConnection } from "./backend.ts";
import { ServerError, STATUS_OF } from "./errors.ts";
import { familyChoices, listedFamilies, type ModelFamilyStore } from "./families.ts";
import type { ServerRegistry } from "./registry.ts";
import {
  deleteBodySchema,
  familyBodySchema,
  idQuerySchema,
  saveBodySchema,
  testBodySchema,
} from "./schemas.ts";
import { rawMessageOf, scrubMessage, scrubText, secretForms } from "./scrub.ts";
import { SERVER_ROUTES, type ModelsResult, type TestResult } from "./types.ts";

/** What the routes ask of the host. */
export interface RouteDeps {
  registry: Pick<ServerRegistry, "list" | "save" | "remove" | "connection" | "draftConnection">;
  /** The declared model families: read by the model listing, written by the family route. */
  families: Pick<ModelFamilyStore, "declarations" | "declare">;
  /** Builds a server's backend; `createBackend` in the plugin, a fake in the tests. */
  createBackend: BackendFactory;
  /** The longest a connection test or a model listing waits for the server, in milliseconds. */
  timeoutMs: number;
  /** Told about a failure answered with 500, as a scrubbed sentence. */
  onInternalError: (message: string) => void;
}

/** The model folders a listing can be asked for, in the order the loader table names them. */
export const MODEL_FOLDERS: readonly string[] = [
  ...new Set(Object.values(MODEL_LOADER_FOLDERS).flatMap((inputs) => Object.values(inputs))),
];

/** The most devices a test answers, and the longest device name or version. */
const MAX_DEVICES = 16;
const MAX_LABEL_CHARS = 200;
/** The most files a listing answers, and the longest file name kept. */
const MAX_FILES = 20_000;
const MAX_FILE_CHARS = 1_000;

/** A server that did not answer within the route's wait. */
class TimedOut extends Error {
  /** @param ms - the wait. */
  constructor(ms: number) {
    const wait = ms >= 1000 ? `${Math.round(ms / 1000)} seconds` : `${ms} ms`;
    super(`The server did not answer within ${wait}.`);
    this.name = "TimedOut";
  }
}

/**
 * Run a call to the server under a wait and the request's own abort. The call gets a signal that
 * aborts when the wait runs out, when the request is aborted (the page went away) and when the
 * call is answered, so nothing it started outlives the route; the answer does not wait for the
 * call to notice.
 * @param ms - the longest wait.
 * @param outer - the request's signal, if any.
 * @param work - the call, given the signal to pass to the backend.
 * @returns what the call gives. @throws TimedOut after `ms`, or an Error when the request is aborted.
 */
async function bounded<T>(
  ms: number,
  outer: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    const stop = (error: Error): void => {
      controller.abort(error);
      reject(error);
    };
    timer = setTimeout(() => {
      stop(new TimedOut(ms));
    }, ms);
    onAbort = () => {
      stop(new Error("The request was cancelled."));
    };
    if (outer?.aborted === true) onAbort();
    else outer?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([Promise.resolve().then(() => work(controller.signal)), stopped]);
  } finally {
    clearTimeout(timer);
    if (onAbort !== undefined) outer?.removeEventListener("abort", onAbort);
    controller.abort();
  }
}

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
 * @param value - a parsed request body, of any shape.
 * @returns the strings it carries as secrets (`draft.secrets.*`), for the scrubber.
 */
function sentSecrets(value: unknown): string[] {
  if (typeof value !== "object" || value === null || !("draft" in value)) return [];
  const draft: unknown = value.draft;
  if (typeof draft !== "object" || draft === null || !("secrets" in draft)) return [];
  const secrets: unknown = draft.secrets;
  if (typeof secrets !== "object" || secrets === null) return [];
  return Object.values(secrets).filter((item): item is string => typeof item === "string");
}

/** A request body with the secret strings it carried. */
interface Body<T> {
  data: T;
  secrets: string[];
}

/**
 * Read a JSON body and check its shape.
 * @param request - the request.
 * @param schema - the body's shape.
 * @returns the body and its secret strings. @throws ServerError `invalid_request`; the sentence
 *   is scrubbed of the strings the body carried as secrets.
 */
async function bodyOf<T>(request: Request, schema: z.ZodType<T>): Promise<Body<T>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new ServerError("invalid_request", "The request body must be a JSON object.");
  }
  const secrets = sentSecrets(raw);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where =
      issue === undefined || issue.path.length === 0 ? "" : ` at ${issue.path.join(".")}`;
    throw new ServerError(
      "invalid_request",
      scrubMessage(
        `The request body is not valid${where}: ${issue?.message ?? "unknown shape"}.`,
        secrets,
      ),
    );
  }
  return { data: parsed.data, secrets };
}

/**
 * @param connection - a connection.
 * @param sent - the secret strings the request carried.
 * @returns every secret value of the call.
 */
function secretsOf(connection: ServerConnection | undefined, sent: readonly string[]): string[] {
  return [...Object.values(connection?.secrets ?? {}), ...sent];
}

/**
 * Run the connection test of a connection.
 * @param deps - the backend factory and the wait.
 * @param connection - the server's fields and secrets.
 * @param secrets - every secret value of the call.
 * @param outer - the request's signal; aborting it stops the call.
 * @returns what the test found; a failure of the server is `ok: false`.
 * @throws ServerError a refusal from building the backend (`secret_missing`).
 */
export async function runTest(
  deps: Pick<RouteDeps, "createBackend" | "timeoutMs">,
  connection: ServerConnection,
  secrets: readonly string[],
  outer?: AbortSignal,
): Promise<TestResult> {
  try {
    const stats = await bounded(deps.timeoutMs, outer, (signal) =>
      deps.createBackend(connection, signal).systemStats(),
    );
    const forms = secretForms(secrets);
    const version =
      stats.comfyuiVersion === null ? "" : scrubText(stats.comfyuiVersion, forms, MAX_LABEL_CHARS);
    const devices = stats.devices
      .map((device) => scrubText(device.name, forms, MAX_LABEL_CHARS))
      .filter((name) => name !== "")
      .slice(0, MAX_DEVICES);
    return { ok: true, version: version === "" ? null : version, devices };
  } catch (error) {
    if (error instanceof ServerError) throw error;
    return { ok: false, message: scrubMessage(rawMessageOf(error), secrets) };
  }
}

/**
 * List the files of one model folder.
 * @param deps - the backend factory and the wait.
 * @param connection - the server's fields and secrets.
 * @param folder - one of {@link MODEL_FOLDERS}.
 * @param secrets - every secret value of the call.
 * @param outer - the request's signal; aborting it stops the call.
 * @returns the files, `supported: false` for a kind without a listing, or `ok: false`.
 * @throws ServerError a refusal from building the backend.
 */
export async function runModels(
  deps: Pick<RouteDeps, "createBackend" | "timeoutMs">,
  connection: ServerConnection,
  folder: string,
  secrets: readonly string[],
  outer?: AbortSignal,
): Promise<ModelsResult> {
  try {
    const names = await bounded(deps.timeoutMs, outer, (signal) => {
      const backend = deps.createBackend(connection, signal);
      const listModels = backend.listModels?.bind(backend);
      return listModels === undefined ? Promise.resolve(null) : listModels(folder);
    });
    if (names === null) return { supported: false };
    const forms = secretForms(secrets);
    const files: string[] = [];
    for (const name of names) {
      if (files.length >= MAX_FILES) break;
      if (typeof name !== "string" || name === "" || Array.from(name).length > MAX_FILE_CHARS)
        continue;
      const clean = scrubText(name, forms, MAX_FILE_CHARS);
      if (clean !== "") files.push(clean);
    }
    return { supported: true, ok: true, files };
  } catch (error) {
    if (error instanceof ServerError) throw error;
    return { supported: true, ok: false, message: scrubMessage(rawMessageOf(error), secrets) };
  }
}

/**
 * @param deps - the registry, the backend factory, the wait and the error report.
 * @returns the Fetch routes, for the Connection to register.
 */
export function serverRoutes(deps: RouteDeps): ConnectionFetchRoute[] {
  const { registry } = deps;
  const route = (
    path: string,
    methods: ConnectionFetchRoute["methods"],
    run: (request: Request, sent: string[]) => unknown,
  ): ConnectionFetchRoute => ({
    path,
    methods,
    requestBody: "buffered",
    fetch: async (request) => {
      // The secret strings of the body, once read, for the report of an unexpected failure.
      const sent: string[] = [];
      try {
        return json(await run(request, sent));
      } catch (error) {
        if (error instanceof ServerError)
          return json({ error: error.message, code: error.code }, STATUS_OF[error.code]);
        const name = error instanceof Error ? error.name : "Error";
        deps.onInternalError(`${name}: ${scrubMessage(rawMessageOf(error), sent)}`);
        return json({ error: "The ComfyUI server route failed.", code: "internal_error" }, 500);
      }
    },
  });
  return [
    route(SERVER_ROUTES.list, ["GET"], async () => ({ servers: await registry.list() })),
    route(SERVER_ROUTES.save, ["POST"], async (request, sent) => {
      const { data, secrets } = await bodyOf(request, saveBodySchema);
      sent.push(...secrets);
      return { server: await registry.save(data.id, data.draft) };
    }),
    route(SERVER_ROUTES.delete, ["POST"], async (request) => {
      const { data } = await bodyOf(request, deleteBodySchema);
      await registry.remove(data.id);
      return { ok: true };
    }),
    route(SERVER_ROUTES.test, ["POST"], async (request, sent) => {
      const { data, secrets } = await bodyOf(request, testBodySchema);
      sent.push(...secrets);
      let connection: ServerConnection;
      if (data.draft !== undefined)
        connection = await registry.draftConnection(data.draft, data.id);
      else if (data.id !== undefined) connection = await registry.connection(data.id);
      else throw new ServerError("invalid_request", "Send the id of a server, a draft, or both.");
      return runTest(deps, connection, secretsOf(connection, secrets), request.signal);
    }),
    route(SERVER_ROUTES.models, ["GET"], async (request) => {
      const query = new URL(request.url).searchParams;
      const id = idQuerySchema.safeParse(query.get("id") ?? "");
      if (!id.success)
        throw new ServerError("invalid_request", "The query parameter 'id' must be a server ID.");
      const folder = query.get("folder") ?? "";
      if (!MODEL_FOLDERS.includes(folder))
        throw new ServerError(
          "invalid_request",
          "The query parameter 'folder' must be one of the model folders the folders route lists.",
        );
      const connection = await registry.connection(id.data);
      const result = await runModels(
        deps,
        connection,
        folder,
        secretsOf(connection, []),
        request.signal,
      );
      if (!result.supported || !result.ok || !isFamilyModelFolder(folder)) return result;
      return {
        ...result,
        families: listedFamilies(result.files, deps.families.declarations(id.data, folder)),
        choices: familyChoices(),
      };
    }),
    route(SERVER_ROUTES.folders, ["GET"], () => ({ folders: MODEL_FOLDERS })),
    route(SERVER_ROUTES.family, ["POST"], async (request) => {
      const { data } = await bodyOf(request, familyBodySchema);
      await deps.families.declare(data.id, data.folder, data.file, data.family);
      return { ok: true };
    }),
  ];
}
