/**
 * Per-project canvas viewport persistence (pan `x`/`y` + `zoom`). Stored outside project history in
 * `<project folder>/.comfy-studio/canvas-layout.json` so undo/redo never alters the user's pan or zoom.
 *
 * Route: `GET /api/cs/canvas/layout?project=<id>` and `POST /api/cs/canvas/layout`.
 * Follows DreamVerse `@dv/ui-canvas/layout` (MIT, commit ec0ac62760); see `THIRD_PARTY_NOTICES.md`.
 *
 * @module @cs/ui-canvas/layout
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import { brandString } from "@deepseek-ai/dsh-brand";
import { ProjectError } from "@cs/project";
import { PROJECT_DIR } from "@cs/project/folder";
import type { ProjectId, ProjectInfo } from "@cs/project/types";
import {
  CANVAS_LAYOUT_ROUTE,
  PROJECT_ID_RE,
  parseLayoutValue,
  type CanvasLayout,
  type CanvasViewport,
} from "./shared.ts";

const LAYOUT_FILE = "canvas-layout.json";

/** Narrow project lookup used by {@link CanvasLayoutStore}. */
export interface ProjectFolderLookup {
  openProject(id: ProjectId): Pick<ProjectInfo, "path">;
}

/** Error raised on invalid or missing layout route requests. */
export class LayoutRequestError extends Error {
  readonly status: 400 | 404;
  readonly code: "invalid_params" | "unknown_project";

  constructor(status: 400 | 404, message: string, code: "invalid_params" | "unknown_project") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function isEnoent(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function projectOf(value: unknown): ProjectId {
  if (typeof value === "string" && PROJECT_ID_RE.test(value)) {
    return brandString<ProjectId>(value);
  }
  throw new LayoutRequestError(400, "'project' must name a project.", "invalid_params");
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

/** Reads and atomically writes `.comfy-studio/canvas-layout.json` per project. */
export class CanvasLayoutStore {
  private readonly projects: ProjectFolderLookup;

  constructor(projects: ProjectFolderLookup) {
    this.projects = projects;
  }

  /**
   * Read a project's persisted viewport, defaulting to `{ viewport: null }` when absent or malformed.
   * @throws LayoutRequestError `unknown_project` when the workspace ID is unknown.
   */
  read(project: ProjectId): CanvasLayout {
    const file = this.path(project);
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      return parseLayoutValue(parsed) ?? { viewport: null };
    } catch {
      return { viewport: null };
    }
  }

  /**
   * Atomically replace the project's persisted viewport without creating `.comfy-studio/` if deleted.
   * @throws LayoutRequestError `unknown_project` when the project or `.comfy-studio/` folder is missing.
   */
  write(project: ProjectId, viewport: CanvasViewport | null): CanvasLayout {
    const target = this.path(project);
    const next: CanvasLayout = { viewport };
    try {
      writeFileSync(`${target}.tmp`, JSON.stringify(next));
    } catch (error) {
      if (isEnoent(error)) {
        throw new LayoutRequestError(
          404,
          `Project '${project}' has no ${PROJECT_DIR} folder.`,
          "unknown_project",
        );
      }
      throw error;
    }
    renameSync(`${target}.tmp`, target);
    return next;
  }

  private path(project: ProjectId): string {
    try {
      const info = this.projects.openProject(project);
      return join(info.path, PROJECT_DIR, LAYOUT_FILE);
    } catch (error) {
      if (error instanceof ProjectError && error.code === "unknown_project") {
        throw new LayoutRequestError(404, `Unknown project '${project}'.`, "unknown_project");
      }
      throw error;
    }
  }
}

/**
 * Create the `/api/cs/canvas/layout` GET/POST fetch route.
 * @param store - layout file store.
 */
export function layoutRoutes(store: CanvasLayoutStore): ConnectionFetchRoute[] {
  const handle = async (request: Request): Promise<Response> => {
    try {
      if (request.method === "GET") {
        const project = projectOf(new URL(request.url).searchParams.get("project"));
        return jsonResponse(store.read(project));
      }
      const body: unknown = await request.json().catch(() => ({}));
      const projectRaw: unknown =
        typeof body === "object" && body !== null && !Array.isArray(body)
          ? Reflect.get(body, "project")
          : undefined;
      const project = projectOf(projectRaw);
      const viewport = parseLayoutValue(body)?.viewport ?? null;
      return jsonResponse(store.write(project, viewport));
    } catch (error) {
      if (error instanceof LayoutRequestError) {
        return jsonResponse({ error: error.message, code: error.code }, error.status);
      }
      return jsonResponse(
        { error: error instanceof Error ? error.message : String(error), code: "internal_error" },
        500,
      );
    }
  };
  return [
    {
      path: CANVAS_LAYOUT_ROUTE,
      methods: ["GET", "POST"],
      requestBody: "buffered",
      fetch: handle,
    },
  ];
}
