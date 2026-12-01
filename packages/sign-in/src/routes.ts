/**
 * The HTTP routes of the sign-in section ({@link SIGN_IN_ROUTES}), registered as dsh Connection
 * Fetch routes (only the signed-in owner reaches them; no agent tool reaches them). Every route
 * takes and answers JSON. A refusal answers `{ error, code }` (the view API's error body) with the
 * status of its `SignInErrorCode` (`errors.ts`); an unexpected failure answers 500
 * `internal_error` with a fixed sentence, and the host log gets only a scrubbed sentence.
 *
 * Only the configured flows are offered: a key outside the configuration is `unknown_flow` on
 * every route that takes one, and `flows` lists the configured keys whose flow is registered right
 * now, in the configuration's order. Whether a flow is signed in is read with
 * `describeRecord(key).configured`; the record's value is never read. An answer's value goes to
 * the attempt and nowhere else: not in a refusal, not in the log.
 *
 * The design is `docs/archive/PLAN_3-7.md` "라우트".
 *
 * @module @cs/sign-in/routes
 */
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import type { z } from "zod";
import type { AttemptManager, FlowEntry } from "./attempts.ts";
import { SignInError, STATUS_OF } from "./errors.ts";
import {
  answerBodySchema,
  attemptIdSchema,
  beginBodySchema,
  cancelBodySchema,
  signOutBodySchema,
} from "./schemas.ts";
import { cleanId, flowText, rawMessageOf, scrubFailure } from "./text.ts";
import {
  SIGN_IN_ROUTES,
  type FlowKey,
  type FlowsResponse,
  type WireFlow,
  type WireMethod,
} from "./types.ts";

/** What the routes ask of the credential store; keys are the joined `<scope>/<id>` strings. */
export interface CredentialsFace {
  /** @returns whether a record is stored for the key (never its value). */
  describeRecord(key: FlowKey): Promise<{ configured: boolean }>;
  /** Delete the key's record. */
  deleteRecord(key: FlowKey): Promise<void>;
}

/** What the routes ask of the host. */
export interface RouteDeps {
  /** The configured flow keys, in the configuration's order (already checked and deduplicated). */
  flows: readonly FlowKey[];
  authorization: { describe(key: FlowKey): FlowEntry | undefined };
  credentials: CredentialsFace;
  attempts: Pick<
    AttemptManager,
    "held" | "isRunning" | "dropEnded" | "get" | "begin" | "answer" | "cancel"
  >;
  /** Told about a failure answered with 500, as a scrubbed sentence. */
  onInternalError: (message: string) => void;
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
 * @returns the answer it carries (`value`), if it is a string, for the scrubber.
 */
function sentAnswer(value: unknown): string[] {
  if (typeof value !== "object" || value === null || !("value" in value)) return [];
  return typeof value.value === "string" ? [value.value] : [];
}

/**
 * Read a JSON body and check its shape. The refusal names where the shape is wrong, never a value.
 * @param request - the request.
 * @param schema - the body's shape.
 * @param sent - receives the answer the body carried, for the report of an unexpected failure.
 * @returns the body. @throws SignInError `invalid_request`.
 */
async function bodyOf<T>(request: Request, schema: z.ZodType<T>, sent: string[]): Promise<T> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new SignInError("invalid_request", "The request body must be a JSON object.");
  }
  sent.push(...sentAnswer(raw));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where =
      issue === undefined || issue.path.length === 0
        ? ""
        : ` at ${issue.path.map((part) => String(part)).join(".")}`;
    throw new SignInError("invalid_request", `The request body is not valid${where}.`);
  }
  return parsed.data;
}

/**
 * @param methods - a flow's methods, as it registered them.
 * @returns the methods whose id can be handed back unchanged, with their labels on one line.
 */
function methodsOf(methods: FlowEntry["methods"]): WireMethod[] {
  const kept: WireMethod[] = [];
  for (const method of methods) {
    const id = cleanId(method.id);
    if (id === undefined) continue;
    const label = flowText(method.label);
    kept.push({ id, label: label === "" ? id : label });
  }
  return kept;
}

/**
 * @param deps - the configuration, the services and the attempts.
 * @returns the Fetch routes, for the Connection to register.
 */
export function signInRoutes(deps: RouteDeps): ConnectionFetchRoute[] {
  const { attempts } = deps;

  /** @returns the configured key. @throws SignInError `unknown_flow` for any other key. */
  const configured = (key: string): FlowKey => {
    const found = deps.flows.find((flow) => flow === key);
    if (found === undefined)
      throw new SignInError("unknown_flow", "That sign-in flow is not offered here.");
    return found;
  };

  /** @returns whether the key's record is stored. @throws SignInError `storage_failed`. */
  const signedIn = async (key: FlowKey): Promise<boolean> => {
    try {
      return (await deps.credentials.describeRecord(key)).configured;
    } catch {
      throw new SignInError("storage_failed", "The credential store could not be read.");
    }
  };

  const route = (
    path: string,
    methods: ConnectionFetchRoute["methods"],
    run: (request: Request, sent: string[]) => unknown,
  ): ConnectionFetchRoute => ({
    path,
    methods,
    requestBody: "buffered",
    fetch: async (request) => {
      // The answer of the body, once read, for the report of an unexpected failure.
      const sent: string[] = [];
      try {
        return json(await run(request, sent));
      } catch (error) {
        if (error instanceof SignInError)
          return json({ error: error.message, code: error.code }, STATUS_OF[error.code]);
        const name = error instanceof Error ? error.name : "Error";
        deps.onInternalError(`${name}: ${scrubFailure(rawMessageOf(error), sent)}`);
        return json({ error: "The sign-in route failed.", code: "internal_error" }, 500);
      }
    },
  });

  return [
    route(SIGN_IN_ROUTES.flows, ["GET"], async (): Promise<FlowsResponse> => {
      const flows: WireFlow[] = [];
      for (const key of deps.flows) {
        const entry = deps.authorization.describe(key);
        if (entry === undefined) continue;
        const methods = methodsOf(entry.methods);
        if (methods.length === 0) continue;
        const label = flowText(entry.label);
        flows.push({
          key,
          label: label === "" ? key : label,
          methods,
          signedIn: await signedIn(key),
          attempt: attempts.held(key),
        });
      }
      return { flows };
    }),
    route(SIGN_IN_ROUTES.begin, ["POST"], async (request, sent) => {
      const body = await bodyOf(request, beginBodySchema, sent);
      const key = configured(body.key);
      return { attempt: await attempts.begin(key, body.method) };
    }),
    route(SIGN_IN_ROUTES.attempt, ["GET"], (request) => {
      const id = attemptIdSchema.safeParse(new URL(request.url).searchParams.get("id") ?? "");
      if (!id.success)
        throw new SignInError("invalid_request", "The query parameter 'id' must be an attempt ID.");
      return { attempt: attempts.get(id.data) };
    }),
    route(SIGN_IN_ROUTES.answer, ["POST"], async (request, sent) => {
      const body = await bodyOf(request, answerBodySchema, sent);
      return { attempt: attempts.answer(body.id, body.promptId, body.value) };
    }),
    route(SIGN_IN_ROUTES.cancel, ["POST"], async (request, sent) => {
      const body = await bodyOf(request, cancelBodySchema, sent);
      return { attempt: await attempts.cancel(body.id) };
    }),
    route(SIGN_IN_ROUTES.signOut, ["POST"], async (request, sent) => {
      const body = await bodyOf(request, signOutBodySchema, sent);
      const key = configured(body.key);
      const entry = deps.authorization.describe(key);
      if (entry === undefined)
        throw new SignInError("unknown_flow", "That sign-in flow is not registered right now.");
      if (attempts.isRunning(key) || entry.inFlight)
        throw new SignInError("already_running", "A sign-in for that flow is running.");
      try {
        await deps.credentials.deleteRecord(key);
      } catch {
        throw new SignInError("storage_failed", "The credential store could not be written.");
      }
      // The ended attempt that reported this sign-in would now say what is no longer true.
      attempts.dropEnded(key);
      return { ok: true };
    }),
  ];
}
