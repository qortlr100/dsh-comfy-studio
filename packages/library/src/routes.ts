/**
 * Owner-only HTTP routes for the shared library ({@link LIBRARY_ROUTES}), registered on dsh
 * Connection Fetch. Every request/response is JSON with `cache-control: no-store`.
 *
 * @module @cs/library/routes
 */
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import { z } from "zod";
import { LibraryError } from "./blobs.ts";
import type { LibraryStore } from "./store.ts";
import {
  LIBRARY_KINDS,
  LIBRARY_LIMITS,
  LIBRARY_ROUTES,
  type LibraryErrorBody,
  type LibraryErrorCode,
  type LibraryKind,
} from "./types.ts";

/** What the HTTP routes ask of `@cs/library`. */
export interface RouteDeps {
  store: Pick<LibraryStore, "list" | "require" | "publish" | "rename" | "remove">;
  onInternalError: (error: unknown) => void;
}

const STATUS_OF: Record<LibraryErrorCode, number> = {
  invalid_params: 400,
  unknown_kind: 400,
  unknown_item: 404,
  unknown_project: 404,
  name_taken: 409,
  kind_mismatch: 409,
  missing_blob: 409,
  limit_exceeded: 409,
};

const kindSchema = z.enum(LIBRARY_KINDS);

const publishBodySchema = z.strictObject({
  kind: kindSchema,
  project: z.string().min(1),
  item: z.string().min(1),
  id: z.string().min(1).optional(),
  name: z.string().optional(),
  as_new: z.boolean().optional(),
});

const renameBodySchema = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
});

const deleteBodySchema = z.strictObject({
  id: z.string().min(1),
});

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function failure(error: unknown, onInternalError: (error: unknown) => void): Response {
  if (error instanceof LibraryError) {
    const body: LibraryErrorBody = { error: error.message, code: error.code };
    return json(body, STATUS_OF[error.code]);
  }
  onInternalError(error);
  return json({ error: "The shared library request failed.", code: "internal_error" }, 500);
}

async function bodyOf<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new LibraryError("invalid_params", "The request body must be a JSON object.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where =
      issue === undefined || issue.path.length === 0 ? "" : ` at ${issue.path.join(".")}`;
    throw new LibraryError(
      "invalid_params",
      `The request body is not valid${where}: ${issue?.message ?? "unknown shape"}.`,
    );
  }
  return parsed.data;
}

function requiredQuery(request: Request, name: string): string {
  const value = new URL(request.url).searchParams.get(name);
  if (value === null || value === "") {
    throw new LibraryError("invalid_params", `The query parameter '${name}' is required.`);
  }
  return value;
}

function optionalKindQuery(request: Request): LibraryKind | undefined {
  const raw = new URL(request.url).searchParams.get("kind");
  if (raw === null || raw === "") return undefined;
  const parsed = kindSchema.safeParse(raw);
  if (!parsed.success) {
    throw new LibraryError(
      "invalid_params",
      `Query 'kind' must be one of ${LIBRARY_KINDS.join(", ")}.`,
    );
  }
  return parsed.data;
}

function optionalQueryText(request: Request): string | undefined {
  const raw = new URL(request.url).searchParams.get("query");
  if (raw === null || raw === "") return undefined;
  if (raw.length > LIBRARY_LIMITS.queryChars) {
    throw new LibraryError(
      "invalid_params",
      `Query 'query' exceeds ${String(LIBRARY_LIMITS.queryChars)} characters.`,
    );
  }
  return raw;
}

/**
 * Build the Connection Fetch routes for {@link LIBRARY_ROUTES}.
 * @param deps - store and internal error logger.
 */
export function libraryRoutes(deps: RouteDeps): ConnectionFetchRoute[] {
  const { store } = deps;
  const route = (
    path: string,
    methods: ConnectionFetchRoute["methods"],
    run: (request: Request) => unknown,
  ): ConnectionFetchRoute => ({
    path,
    methods,
    requestBody: "buffered",
    fetch: async (request: Request): Promise<Response> => {
      try {
        return json(await run(request));
      } catch (error) {
        return failure(error, deps.onInternalError);
      }
    },
  });

  return [
    route(LIBRARY_ROUTES.list, ["GET"], (request) => {
      const kind = optionalKindQuery(request);
      const query = optionalQueryText(request);
      return {
        items: store.list({
          ...(kind === undefined ? {} : { kind }),
          ...(query === undefined ? {} : { query }),
        }),
      };
    }),
    route(LIBRARY_ROUTES.item, ["GET"], (request) => {
      const id = requiredQuery(request, "id");
      return { item: store.require(id) };
    }),
    route(LIBRARY_ROUTES.publish, ["POST"], async (request) => {
      const body = await bodyOf(request, publishBodySchema);
      const item = await store.publish({
        kind: body.kind,
        project: body.project,
        item: body.item,
        ...(body.id === undefined ? {} : { id: body.id }),
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.as_new === undefined ? {} : { asNew: body.as_new }),
      });
      return { item };
    }),
    route(LIBRARY_ROUTES.rename, ["POST"], async (request) => {
      const body = await bodyOf(request, renameBodySchema);
      return { item: await store.rename(body.id, body.name) };
    }),
    route(LIBRARY_ROUTES.delete, ["POST"], async (request) => {
      const body = await bodyOf(request, deleteBodySchema);
      await store.remove(body.id);
      return { deleted: body.id };
    }),
  ];
}
