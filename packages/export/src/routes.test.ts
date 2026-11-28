/**
 * Tests of the export and backup routes: status codes, headers, the validation of the selection, and that the body is
 * a valid archive that is written as it is read.
 */
import { renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { brandString } from "@deepseek-ai/dsh-brand";
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import { describe, expect, it } from "vitest";
import { z as zod } from "zod";
import { PROJECT_DIR } from "@cs/project/folder";
import type { AssetId, ExportSelection } from "@cs/project/types";
import { exportRoutes, fileTitle, type RouteDeps } from "./routes.ts";
import { mount, type Mounted } from "./testing/mount.ts";
import { collect, readArchive, textOf } from "./testing/read-zip.ts";
import { EXPORT_LIMITS, EXPORT_ROUTES } from "./types.ts";
import { zipStream } from "./zip.ts";

const failureShape = zod.object({ error: zod.string(), code: zod.string() });
const NOW = new Date(2026, 2, 4, 12, 0, 0);
const BASE = "http://studio.test";

/** @returns the routes over a mounted stack. */
function routesOf(m: Mounted, overrides: Partial<RouteDeps> = {}) {
  const internal: unknown[] = [];
  const routes = exportRoutes({
    archive: { project: m.csProject, now: () => NOW },
    zip: zipStream,
    onInternalError: (error) => {
      internal.push(error);
    },
    ...overrides,
  });
  const route = (path: string): ConnectionFetchRoute => {
    const found = routes.find((each) => each.path === path);
    if (found === undefined) throw new Error(`no route ${path}`);
    return found;
  };
  return { routes, route, internal };
}

/** Fill the mounted project with one exporter that records the selection it was asked with. */
function register(m: Mounted): { selections: Array<ExportSelection | undefined> } {
  const selections: Array<ExportSelection | undefined> = [];
  m.exporter("doc", {
    folder: "documents",
    entries: (_state, selection) => {
      selections.push(selection);
      return { entries: [{ path: "a.md", source: { text: "A" } }], manifest: { count: 1 } };
    },
  });
  return { selections };
}

const ID_A = "a".repeat(64);
const ID_B = "b".repeat(64);

/** @returns a POST request with a JSON body. */
function post(body: unknown): Request {
  return new Request(`${BASE}${EXPORT_ROUTES.export}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("export routes", () => {
  it("registers one route per path, the export for GET and POST", async () => {
    const m = await mount();
    const { routes } = routesOf(m);
    expect(routes.map((each) => [each.path, each.methods])).toEqual([
      [EXPORT_ROUTES.export, ["GET", "POST"]],
      [EXPORT_ROUTES.backup, ["GET"]],
    ]);
  });

  it("GET answers the export as a ZIP download", async () => {
    const m = await mount("My Story");
    register(m);
    const { route } = routesOf(m);
    const response = await route(EXPORT_ROUTES.export).fetch(
      new Request(`${BASE}${EXPORT_ROUTES.export}?project=${m.project}`),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toBe(
      `attachment; filename="My Story-export-20260304.zip"; filename*=UTF-8''My%20Story-export-20260304.zip`,
    );
    const archive = readArchive(await collect(response.body ?? new ReadableStream()));
    expect(archive.bad).toBeNull();
    expect(archive.names).toEqual(["documents/a.md", "manifest.json"]);
    expect(textOf(archive, "documents/a.md")).toBe("A");
  });

  it("names a download after a non-ASCII title with filename*", async () => {
    const m = await mount("한글: 제목/1");
    register(m);
    const { route } = routesOf(m);
    const response = await route(EXPORT_ROUTES.backup).fetch(
      new Request(`${BASE}${EXPORT_ROUTES.backup}?project=${m.project}`),
    );
    const disposition = response.headers.get("content-disposition") ?? "";
    expect(disposition).toContain(`filename="__ __ 1-backup-20260304.zip"`);
    expect(disposition).toContain(
      `filename*=UTF-8''${encodeURIComponent("한글 제목 1-backup-20260304.zip")}`,
    );
    await response.body?.cancel();
  });

  it("GET of the backup answers the project's folder as a ZIP", async () => {
    const m = await mount();
    const { route } = routesOf(m);
    const response = await route(EXPORT_ROUTES.backup).fetch(
      new Request(`${BASE}${EXPORT_ROUTES.backup}?project=${m.project}`),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    const archive = readArchive(await collect(response.body ?? new ReadableStream()));
    expect(archive.names).toContain("backup.json");
    expect(archive.names).toContain(".comfy-studio/records.jsonl");
    expect(archive.bad).toBeNull();
  });

  it("POST exports with the selection, each asset once", async () => {
    const m = await mount();
    const { selections } = register(m);
    const { route } = routesOf(m);
    const response = await route(EXPORT_ROUTES.export).fetch(
      post({ project: m.project, assets: [ID_A, ID_B, ID_A] }),
    );
    expect(response.status).toBe(200);
    const archive = readArchive(await collect(response.body ?? new ReadableStream()));
    expect(archive.names).toEqual(["documents/a.md", "manifest.json"]);
    expect(selections).toEqual([
      { assets: [brandString<AssetId>(ID_A), brandString<AssetId>(ID_B)] },
    ]);
  });

  it("POST refuses a body that is not a selection with 400 and a Korean message", async () => {
    const m = await mount();
    register(m);
    const { route } = routesOf(m);
    const refused = async (body: unknown) => {
      const response = await route(EXPORT_ROUTES.export).fetch(post(body));
      return {
        status: response.status,
        body: failureShape.parse(await response.json()),
      };
    };
    const tooMany = Array.from({ length: EXPORT_LIMITS.selectedAssets + 1 }, (_, n) =>
      n.toString(16).padStart(64, "0"),
    );
    for (const body of [
      { project: m.project, assets: [] },
      { project: m.project, assets: ["xyz"] },
      { project: m.project, assets: tooMany },
      { project: m.project, assets: [ID_A.toUpperCase()] },
    ]) {
      const answer = await refused(body);
      expect(answer.status).toBe(400);
      expect(answer.body.code).toBe("invalid_params");
      expect(answer.body.error).toContain("에셋");
    }
    for (const body of ["not json", { assets: [ID_A] }, { project: "", assets: [ID_A] }, "[]"]) {
      const answer = await refused(body);
      expect(answer.status).toBe(400);
      expect(answer.body.error).toContain("JSON");
    }
  });

  it("answers 409 with a Korean message for a backup of a .comfy-studio that is a link", async () => {
    const m = await mount();
    const real = join(m.folder, "real-store");
    renameSync(join(m.folder, PROJECT_DIR), real);
    symlinkSync(real, join(m.folder, PROJECT_DIR));
    const { route } = routesOf(m);
    const response = await route(EXPORT_ROUTES.backup).fetch(
      new Request(`${BASE}${EXPORT_ROUTES.backup}?project=${m.project}`),
    );
    expect(response.status).toBe(409);
    const body = failureShape.parse(await response.json());
    expect(body.code).toBe("unsafe_folder");
    expect(body.error).toContain("심볼릭 링크");
  });

  it("answers 404 for an unknown project and 400 for a missing one", async () => {
    const m = await mount();
    const { route } = routesOf(m);
    for (const request of [
      new Request(`${BASE}${EXPORT_ROUTES.export}?project=nope`),
      new Request(`${BASE}${EXPORT_ROUTES.backup}?project=nope`),
      post({ project: "nope", assets: [ID_A] }),
    ]) {
      const path = new URL(request.url).pathname;
      const response = await route(path).fetch(request);
      expect(response.status).toBe(404);
      expect(failureShape.parse(await response.json()).code).toBe("unknown_project");
    }
    for (const path of [EXPORT_ROUTES.export, EXPORT_ROUTES.backup]) {
      const response = await route(path).fetch(new Request(`${BASE}${path}`));
      expect(response.status).toBe(400);
    }
  });

  it("answers 500 with a fixed message when something unexpected fails before the response starts", async () => {
    const m = await mount();
    const { route, internal } = routesOf(m, {
      archive: {
        project: {
          openProject: () => {
            throw new Error("secret detail");
          },
          exportProject: () => Promise.resolve([]),
          assets: () => m.csProject.assets(),
        },
      },
    });
    const response = await route(EXPORT_ROUTES.export).fetch(
      new Request(`${BASE}${EXPORT_ROUTES.export}?project=${m.project}`),
    );
    expect(response.status).toBe(500);
    const body = failureShape.parse(await response.json());
    expect(body.code).toBe("internal_error");
    expect(body.error).not.toContain("secret");
    expect(internal).toHaveLength(1);
  });

  it("errors the stream when the request is aborted", async () => {
    const m = await mount();
    register(m);
    const { route } = routesOf(m);
    const controller = new AbortController();
    const response = await route(EXPORT_ROUTES.export).fetch(
      new Request(`${BASE}${EXPORT_ROUTES.export}?project=${m.project}`, {
        signal: controller.signal,
      }),
    );
    controller.abort(new Error("client left"));
    await expect(collect(response.body ?? new ReadableStream())).rejects.toThrow("client left");
  });
});

describe("fileTitle", () => {
  it("makes a title fit a file name", () => {
    expect(fileTitle('a/b\\c:d*e?f"g<h>i|j')).toBe("a b c d e f g h i j");
    expect(fileTitle("  ")).toBe("project");
    expect(fileTitle("..")).toBe("project");
    expect(fileTitle("x".repeat(200))).toHaveLength(80);
    expect(fileTitle("line\nbreak")).toBe("line break");
  });
});
