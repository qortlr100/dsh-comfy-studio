import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it, onTestFinished } from "vitest";
import { ProjectError } from "@cs/project";
import { PROJECT_DIR } from "@cs/project/folder";
import type { ProjectId } from "@cs/project/types";
import { CanvasLayoutStore, layoutRoutes } from "./layout.ts";
import { CANVAS_LAYOUT_ROUTE } from "./shared.ts";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "cs-dsh-test-canvas-layout-"));
  const folder = join(root, "proj-a");
  mkdirSync(join(folder, PROJECT_DIR), { recursive: true });
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const projects = {
    openProject: (id: ProjectId) => {
      if (String(id) !== "p1") throw new ProjectError("unknown_project", `Unknown ${id}`);
      return { path: folder };
    },
  };
  const store = new CanvasLayoutStore(projects);
  const [route] = layoutRoutes(store);
  if (route === undefined) throw new Error("Expected layout route");
  return { root, folder, store, route };
}

describe("CanvasLayoutStore and layoutRoutes", () => {
  it("reads default null viewport, saves atomically, and ignores corrupt files", async () => {
    const { folder, route } = setup();
    const getUrl = `http://localhost${CANVAS_LAYOUT_ROUTE}?project=p1`;
    const initial = await route.fetch(new Request(getUrl, { method: "GET" }));
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({ viewport: null });

    const saved = await route.fetch(
      new Request(`http://localhost${CANVAS_LAYOUT_ROUTE}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ project: "p1", viewport: { x: 120, y: -45, zoom: 0.75 } }),
      }),
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ viewport: { x: 120, y: -45, zoom: 0.75 } });

    const reread = await route.fetch(new Request(getUrl, { method: "GET" }));
    expect(await reread.json()).toEqual({ viewport: { x: 120, y: -45, zoom: 0.75 } });

    writeFileSync(join(folder, PROJECT_DIR, "canvas-layout.json"), "{corrupt");
    const recovered = await route.fetch(new Request(getUrl, { method: "GET" }));
    expect(await recovered.json()).toEqual({ viewport: null });
  });

  it("refuses malformed or unknown projects and missing .comfy-studio folder", async () => {
    const { folder, store, route } = setup();
    const bad = await route.fetch(
      new Request(`http://localhost${CANVAS_LAYOUT_ROUTE}?project=../bad`, { method: "GET" }),
    );
    expect(bad.status).toBe(400);

    const unknown = await route.fetch(
      new Request(`http://localhost${CANVAS_LAYOUT_ROUTE}?project=missing`, { method: "GET" }),
    );
    expect(unknown.status).toBe(404);

    rmSync(join(folder, PROJECT_DIR), { recursive: true, force: true });
    expect(() => store.write(brandString<ProjectId>("p1"), { x: 0, y: 0, zoom: 1 })).toThrow(
      /has no/,
    );
    expect(existsSync(join(folder, PROJECT_DIR))).toBe(false);
  });
});
