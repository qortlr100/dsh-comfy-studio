/**
 * The HTTP routes of the export plugin, registered as dsh Connection Fetch routes (only the owner reaches them): the
 * export of a project as readable files, whole (`GET`) or limited to named assets (`POST`), and the backup of the
 * project's own folder. Each answers a ZIP that is written as it is read; a failure after the response started errors
 * the stream, so the download fails visibly instead of ending as a good-looking short archive.
 *
 * @module @cs/export/routes
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import { ProjectError } from "@cs/project";
import type { AssetId, ProjectId } from "@cs/project/types";
import { z as zod } from "zod";
import {
  backupEntries,
  checkBackupRoot,
  collectMissing,
  UnsafeFolderError,
  exportEntries,
  type ArchiveDeps,
  type MissingFile,
} from "./archive.ts";
import { MESSAGES } from "./strings.ts";
import { EXPORT_LIMITS, EXPORT_ROUTES, type ZipStream } from "./types.ts";

const ASSET_ID = /^[0-9a-f]{64}$/;
const TITLE_CHARS = 80;
/** The most bytes of a POST body: 500 IDs with their quotes and commas take about 35 KiB. */
const BODY_LIMIT = 256 * 1024;

/** The HTTP status of each refused Project call that a browser request can cause; any other code answers 409. */
const STATUS_OF: Partial<Record<ProjectError["code"], 400 | 404>> = {
  unknown_project: 404,
  invalid_params: 400,
};

/** What the routes ask of the host. */
export interface RouteDeps {
  archive: ArchiveDeps;
  /** The archive writer (`zipStream` of `zip.ts`). */
  zip: ZipStream;
  /** Told about a failure answered with 500. */
  onInternalError: (error: unknown) => void;
}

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

/** @returns a JSON response that is not cached. */
function json(value: unknown, status: number): Response {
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
  if (error instanceof UnsafeFolderError)
    return json({ error: MESSAGES.unsafeFolder, code: error.code }, 409);
  onInternalError(error);
  return json({ error: MESSAGES.failed, code: "internal_error" }, 500);
}

/**
 * @param name - a file name.
 * @returns the name as an RFC 5987 value for `filename*`.
 */
function encodeName(name: string): string {
  // A lone surrogate makes `encodeURIComponent` throw; it becomes U+FFFD first.
  return encodeURIComponent(name.toWellFormed()).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * @param title - a project title.
 * @returns the title as the start of a file name: no control characters or characters a file system refuses, one
 *   space at most between words, at most {@link TITLE_CHARS} characters; `project` when nothing is left.
 */
export function fileTitle(title: string): string {
  const cleaned = title
    .toWellFormed()
    // oxlint-disable-next-line no-control-regex -- control characters are what this removes
    .replace(/[\u0000-\u001f\u007f"*/:<>?\\|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cut = Array.from(cleaned).slice(0, TITLE_CHARS).join("").trim();
  return cut === "" || cut === "." || cut === ".." ? "project" : cut;
}

/** @returns the number as two digits. */
function two(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * @param moment - a time.
 * @returns its local date as `YYYYMMDD`.
 */
function stamp(moment: Date): string {
  return `${String(moment.getFullYear())}${two(moment.getMonth() + 1)}${two(moment.getDate())}`;
}

/**
 * @param deps - the route dependencies.
 * @param title - the project title.
 * @param kind - `export` or `backup`.
 * @returns the `content-disposition` of the download.
 */
function dispositionOf(deps: RouteDeps, title: string, kind: "export" | "backup"): string {
  const name = `${fileTitle(title)}-${kind}-${stamp(deps.archive.now?.() ?? new Date())}.zip`;
  // The plain `filename` is ASCII for clients that ignore `filename*`.
  const ascii = name.replace(/[^\x20-\x7e]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeName(name)}`;
}

/** The headers of an archive download. */
function archiveHeaders(disposition: string): Record<string, string> {
  return {
    "content-type": "application/zip",
    "content-disposition": disposition,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
}

/**
 * @param request - a request.
 * @returns the project the `project` query names.
 * @throws RouteError `invalid_params` for a missing project.
 */
function projectOf(request: Request): ProjectId {
  const value = new URL(request.url).searchParams.get("project");
  if (value === null || value === "")
    throw new RouteError(400, MESSAGES.projectRequired, "invalid_params");
  return brandString<ProjectId>(value);
}

const selectionBody = zod.object({
  project: zod.string().min(1),
  assets: zod.array(zod.string().regex(ASSET_ID)).min(1).max(EXPORT_LIMITS.selectedAssets),
});

/**
 * @param request - a POST request.
 * @returns the project and the distinct assets it names.
 * @throws RouteError `invalid_params` for a body that is not `{ project, assets }` with 1 to the limit of asset IDs.
 */
async function selectionOf(request: Request): Promise<{ project: ProjectId; assets: AssetId[] }> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > BODY_LIMIT)
    throw new RouteError(400, MESSAGES.bodyInvalid, "invalid_params");
  const text = await request.text();
  if (text.length > BODY_LIMIT) throw new RouteError(400, MESSAGES.bodyInvalid, "invalid_params");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RouteError(400, MESSAGES.bodyInvalid, "invalid_params");
  }
  const body = selectionBody.safeParse(parsed);
  if (!body.success) {
    const assets = body.error.issues.some((issue) => issue.path[0] === "assets");
    throw new RouteError(
      400,
      assets ? MESSAGES.assetsInvalid(EXPORT_LIMITS.selectedAssets) : MESSAGES.bodyInvalid,
      "invalid_params",
    );
  }
  return {
    project: brandString<ProjectId>(body.data.project),
    assets: [...new Set(body.data.assets)].map((id) => brandString<AssetId>(id)),
  };
}

/** The export of a project, whole or limited to the assets of a selection. */
function serveExport(
  deps: RouteDeps,
  request: Request,
  project: ProjectId,
  selection?: { assets: AssetId[] },
): Response {
  // Checked before the response starts, so an unknown project answers 404.
  const info = deps.archive.project.openProject(project);
  const missing: MissingFile[] = [];
  const body = deps.zip(exportEntries(deps.archive, project, missing, selection), {
    signal: request.signal,
    onMissing: collectMissing(missing),
  });
  return new Response(body, {
    status: 200,
    headers: archiveHeaders(dispositionOf(deps, info.title, "export")),
  });
}

/** The backup of a project's folder. */
async function serveBackup(deps: RouteDeps, request: Request): Promise<Response> {
  const project = projectOf(request);
  // Checked before the response starts, so a refusal has its status.
  await checkBackupRoot(deps.archive, project);
  const info = deps.archive.project.openProject(project);
  // No `onMissing`: a backup that lost a file fails the download instead of passing as whole.
  const body = deps.zip(backupEntries(deps.archive, project), { signal: request.signal });
  return new Response(body, {
    status: 200,
    headers: archiveHeaders(dispositionOf(deps, info.title, "backup")),
  });
}

/**
 * @param deps - what the routes need.
 * @returns the Fetch routes of {@link EXPORT_ROUTES}, for the Connection to register.
 */
export function exportRoutes(deps: RouteDeps): ConnectionFetchRoute[] {
  const guarded =
    (run: (request: Request) => Response | Promise<Response>) => async (request: Request) => {
      try {
        return await run(request);
      } catch (error) {
        return failure(error, deps.onInternalError);
      }
    };
  return [
    {
      path: EXPORT_ROUTES.export,
      methods: ["GET", "POST"],
      requestBody: "buffered",
      fetch: guarded(async (request) => {
        if (request.method === "POST") {
          const { project, assets } = await selectionOf(request);
          return serveExport(deps, request, project, { assets });
        }
        return serveExport(deps, request, projectOf(request));
      }),
    },
    {
      path: EXPORT_ROUTES.backup,
      methods: ["GET"],
      requestBody: "buffered",
      fetch: guarded((request) => serveBackup(deps, request)),
    },
  ];
}
