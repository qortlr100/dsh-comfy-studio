/**
 * The HTTP routes of the preset plugin ({@link PRESET_ROUTES}), registered as dsh Connection Fetch routes (only the
 * owner reaches them). Every route takes and answers JSON; every change is made as the user. A refusal answers
 * {@link PresetErrorBody} with a status by its code: 400 `invalid_params`, 404 `unknown_*`, 409 `name_taken` and
 * `busy`, 403 `agent_not_allowed`. Lists carry no content.
 *
 * Answers: `GET list` → `PresetListAnswer` (the presets and the model families the editor offers); `GET one` → `Preset`; `POST one` (create), `update`, `restore` → `Preset`;
 * `delete` → `{deleted: id}`; `GET versions` → `PresetVersionInfo[]` newest first, or with `seq` one `PresetVersion`;
 * `GET proposals` → `PresetProposal[]` newest first; `decide` → `PresetDecideAnswer`; `templates` → `PresetTemplatesAnswer`
 * (the presets it created and the names it created and skipped).
 *
 * @module @cs/preset/routes
 */
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import type { z } from "zod";
import {
  createBodySchema,
  decideBodySchema,
  idBodySchema,
  restoreBodySchema,
  statusSchema,
  updateBodySchema,
} from "./schemas.ts";
import { familyChoices } from "./context.ts";
import { PresetError, presetInfo, versionInfo, type PresetStore } from "./store.ts";
import {
  PRESET_ROUTES,
  type PresetDecideAnswer,
  type PresetErrorBody,
  type PresetErrorCode,
  type PresetListAnswer,
  type PresetTemplatesAnswer,
} from "./types.ts";

/** What the routes ask of the host. */
export interface RouteDeps {
  store: Pick<
    PresetStore,
    | "list"
    | "require"
    | "create"
    | "update"
    | "remove"
    | "versions"
    | "version"
    | "restore"
    | "proposals"
    | "decide"
    | "ensureTemplates"
  >;
  /** Told about a failure answered with 500. */
  onInternalError: (error: unknown) => void;
}

/** The HTTP status of each refusal. */
const STATUS_OF: Record<PresetErrorCode, number> = {
  invalid_params: 400,
  unknown_preset: 404,
  unknown_version: 404,
  unknown_proposal: 404,
  name_taken: 409,
  busy: 409,
  agent_not_allowed: 403,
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
 * @returns the error answer.
 */
function failure(error: unknown, onInternalError: (error: unknown) => void): Response {
  if (error instanceof PresetError) {
    const body: PresetErrorBody = { code: error.code, message: error.message };
    return json(body, STATUS_OF[error.code]);
  }
  onInternalError(error);
  return json({ code: "internal_error", message: "The preset route failed." }, 500);
}

/**
 * Read a JSON body and check its shape.
 * @param request - the request.
 * @param schema - the body's shape.
 * @returns the body. @throws PresetError `invalid_params` for a body that is missing, not JSON, or of another shape.
 */
async function bodyOf<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new PresetError("invalid_params", "The request body must be a JSON object.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where =
      issue === undefined || issue.path.length === 0 ? "" : ` at ${issue.path.join(".")}`;
    throw new PresetError(
      "invalid_params",
      `The request body is not valid${where}: ${issue?.message ?? "unknown shape"}.`,
    );
  }
  return parsed.data;
}

/**
 * @param request - a request.
 * @param name - a query parameter.
 * @returns its value. @throws PresetError `invalid_params` when it is missing or empty.
 */
function required(request: Request, name: string): string {
  const value = new URL(request.url).searchParams.get(name);
  if (value === null || value === "")
    throw new PresetError("invalid_params", `The query parameter '${name}' is required.`);
  return value;
}

/**
 * @param deps - the store and the error report.
 * @returns the Fetch routes, for the Connection to register.
 */
export function presetRoutes(deps: RouteDeps): ConnectionFetchRoute[] {
  const { store } = deps;
  const guarded =
    (run: (request: Request) => unknown) =>
    async (request: Request): Promise<Response> => {
      try {
        return json(await run(request));
      } catch (error) {
        return failure(error, deps.onInternalError);
      }
    };
  const route = (
    path: string,
    methods: ConnectionFetchRoute["methods"],
    run: (request: Request) => unknown,
  ): ConnectionFetchRoute => ({ path, methods, requestBody: "buffered", fetch: guarded(run) });
  return [
    route(PRESET_ROUTES.list, ["GET"], (): PresetListAnswer => ({
      presets: store.list().map(presetInfo),
      family_choices: familyChoices(),
    })),
    route(PRESET_ROUTES.one, ["GET", "POST"], async (request) =>
      request.method === "GET"
        ? store.require(required(request, "id"))
        : store.create(await bodyOf(request, createBodySchema)),
    ),
    route(PRESET_ROUTES.update, ["POST"], async (request) =>
      store.update(await bodyOf(request, updateBodySchema)),
    ),
    route(PRESET_ROUTES.delete, ["POST"], async (request) => {
      const { id } = await bodyOf(request, idBodySchema);
      await store.remove(id);
      return { deleted: id };
    }),
    route(PRESET_ROUTES.versions, ["GET"], (request) => {
      const id = required(request, "id");
      const seq = new URL(request.url).searchParams.get("seq");
      if (seq === null) return store.versions(id).map(versionInfo);
      if (!/^[1-9]\d{0,9}$/.test(seq))
        throw new PresetError("invalid_params", "'seq' must be a version number.");
      return store.version(id, Number(seq));
    }),
    route(PRESET_ROUTES.restore, ["POST"], async (request) => {
      const { id, seq } = await bodyOf(request, restoreBodySchema);
      return store.restore(id, seq);
    }),
    route(PRESET_ROUTES.proposals, ["GET"], (request) => {
      const raw = new URL(request.url).searchParams.get("status");
      if (raw === null || raw === "") return store.proposals();
      const status = statusSchema.safeParse(raw);
      if (!status.success)
        throw new PresetError(
          "invalid_params",
          "'status' must be pending, accepted, rejected, failed or auto.",
        );
      return store.proposals(status.data);
    }),
    route(PRESET_ROUTES.decide, ["POST"], async (request) => {
      const { id, decision } = await bodyOf(request, decideBodySchema);
      const result = await store.decide(id, decision, "user");
      const answer: PresetDecideAnswer = {
        proposal: result.proposal,
        preset: result.preset === null ? null : presetInfo(result.preset),
      };
      return answer;
    }),
    route(PRESET_ROUTES.templates, ["POST"], async (): Promise<PresetTemplatesAnswer> => {
      const { created, skipped } = await store.ensureTemplates();
      return {
        presets: created.map(presetInfo),
        created: created.map((preset) => preset.name),
        skipped,
      };
    }),
  ];
}
