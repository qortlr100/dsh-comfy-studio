import type { WireProject } from "@cs/api/wire";
import { describe, expect, it } from "vitest";
import { tabTitle } from "./tab-title.ts";

function isWire(value: unknown): value is WireProject {
  return typeof value === "object" && value !== null && "id" in value;
}

function project(id: string, title: string): WireProject {
  const value: unknown = { id, title, created_at: "2026-11-30T00:00:00.000Z", path: `/p/${id}` };
  if (!isWire(value)) throw new Error("unreachable");
  return value;
}

const projects = [project("p1", "Portraits"), project("p2", "새 프로젝트")];

describe("tabTitle", () => {
  it("is the product name on the home page", () => {
    expect(tabTitle({ projects, projectId: null }, false)).toBe("ComfyStudio");
    expect(tabTitle({ projects: null, projectId: null }, false)).toBe("ComfyStudio");
  });

  it("puts the open project's title before the product name", () => {
    expect(tabTitle({ projects, projectId: "p1" }, false)).toBe("Portraits — ComfyStudio");
    expect(tabTitle({ projects, projectId: "p2" }, false)).toBe("새 프로젝트 — ComfyStudio");
  });

  it("follows a rename through the project list", () => {
    const renamed = [project("p1", "Landscapes"), projects[1] ?? project("p2", "")];
    expect(tabTitle({ projects: renamed, projectId: "p1" }, false)).toBe(
      "Landscapes — ComfyStudio",
    );
  });

  it("is the product name while one of dsh's pages has the center", () => {
    expect(tabTitle({ projects, projectId: "p1" }, true)).toBe("ComfyStudio");
    expect(tabTitle({ projects, projectId: null }, true)).toBe("ComfyStudio");
  });

  it("falls back to the product name when the title is not known or blank", () => {
    expect(tabTitle({ projects: null, projectId: "p1" }, false)).toBe("ComfyStudio");
    expect(tabTitle({ projects, projectId: "gone" }, false)).toBe("ComfyStudio");
    expect(tabTitle({ projects: [project("p3", "  ")], projectId: "p3" }, false)).toBe(
      "ComfyStudio",
    );
    expect(tabTitle({ projects: [project("p4", " Trim ")], projectId: "p4" }, false)).toBe(
      "Trim — ComfyStudio",
    );
  });
});
