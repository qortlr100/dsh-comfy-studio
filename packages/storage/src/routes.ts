/**
 * The HTTP routes of the storage plugin, registered as dsh Connection Fetch routes (only the owner reaches them): the
 * status, the health check and the start of a copy job. They are for the signed-in user's screens; the agent has no
 * tool for them and they run no operation. Stage plan: `docs/PLAN_2-8.md` ("3. S3 복제").
 *
 * @module @cs/storage/routes
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import { ProjectError } from "@cs/project";
import type { ProjectId } from "@cs/project/types";
import { z } from "zod";
import { ROUTE_MESSAGES } from "./strings.ts";
import { STORAGE_ROUTES, type MirrorJob, type StorageCheck, type StorageStatus } from "./types.ts";

/** The most bytes a request body may carry: `{ "project": "<id>" }` is far smaller. */
const BODY_LIMIT_CHARS = 4096;

const mirrorBody = z.object({ project: z.string().min(1).max(200) });

/** What the routes ask of the host. */
export interface StorageRouteDeps {
  configured(): boolean;
  status(): StorageStatus;
  check(): Promise<StorageCheck>;
  /** Starts a job or answers the running one; throws `ProjectError` `unknown_project`. */
  mirror(project: ProjectId): MirrorJob;
  /** Told about a failure answered with 500. */
  onInternalError: (error: unknown) => void;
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
 * @param message - the Korean sentence.
 * @param code - the machine-readable code.
 * @param status - the HTTP status.
 * @returns the error response `{error, code}` of every `/api/cs` route.
 */
function refusal(message: string, code: string, status: number): Response {
  return json({ error: message, code }, status);
}

/**
 * @param request - a `POST` of the mirror route.
 * @returns the project the body names, or null for a body that is not `{ project }`.
 */
async function projectOf(request: Request): Promise<ProjectId | null> {
  const text = await request.text();
  if (text.length > BODY_LIMIT_CHARS) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = mirrorBody.safeParse(value);
  return parsed.success ? brandString<ProjectId>(parsed.data.project) : null;
}

/**
 * @param deps - what the routes need.
 * @returns the Fetch routes of {@link STORAGE_ROUTES}, for the Connection to register.
 */
export function storageRoutes(deps: StorageRouteDeps): ConnectionFetchRoute[] {
  const guarded =
    (run: (request: Request) => Promise<Response>) =>
    async (request: Request): Promise<Response> => {
      try {
        return await run(request);
      } catch (error) {
        deps.onInternalError(error);
        return refusal(ROUTE_MESSAGES.internal, "internal_error", 500);
      }
    };
  return [
    {
      path: STORAGE_ROUTES.status,
      methods: ["GET"],
      requestBody: "buffered",
      fetch: guarded(() => Promise.resolve(json(deps.status()))),
    },
    {
      path: STORAGE_ROUTES.check,
      methods: ["POST"],
      requestBody: "buffered",
      fetch: guarded(async () => {
        if (!deps.configured()) return refusal(ROUTE_MESSAGES.notConfigured, "not_configured", 409);
        // 200 also when the check failed: the answer says which step.
        return json(await deps.check());
      }),
    },
    {
      path: STORAGE_ROUTES.mirror,
      methods: ["POST"],
      requestBody: "buffered",
      fetch: guarded(async (request) => {
        const project = await projectOf(request);
        if (project === null) return refusal(ROUTE_MESSAGES.badBody, "invalid_params", 400);
        if (!deps.configured()) return refusal(ROUTE_MESSAGES.notConfigured, "not_configured", 409);
        try {
          return json(deps.mirror(project), 202);
        } catch (error) {
          if (error instanceof ProjectError && error.code === "unknown_project") {
            return refusal(ROUTE_MESSAGES.unknownProject, "unknown_project", 404);
          }
          throw error;
        }
      }),
    },
  ];
}
