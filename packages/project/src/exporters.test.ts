import { describe, expect, it } from "vitest";
import { Exporters } from "./exporters.ts";
import { ProjectError } from "./shared.ts";
import { standIn } from "./testing/support.ts";
import type { ExporterSpec, ProjectState } from "./types.ts";

const STATE = standIn<ProjectState>({ components: {} });

/**
 * @param folder - the folder.
 * @param entries - how it is filled; by default one text file.
 * @returns an exporter of the component `doc`.
 */
function spec(
  folder: string,
  entries: ExporterSpec["entries"] = () => ({
    entries: [{ path: "a.md", source: { text: "A" } }],
    manifest: { count: 1 },
  }),
): ExporterSpec {
  return { component: "doc", folder, entries };
}

/** @returns the registry with the component `doc`, and the warnings it gave. */
function setup(): { exporters: Exporters; warnings: string[] } {
  const warnings: string[] = [];
  const exporters = new Exporters(
    (key) => key === "doc",
    (message) => warnings.push(message),
  );
  return { exporters, warnings };
}

/**
 * @param register - a registration that should be refused.
 * @returns the code of the `ProjectError` it threw.
 */
function codeOf(register: () => unknown): string {
  try {
    register();
  } catch (error) {
    return error instanceof ProjectError ? error.code : "not a ProjectError";
  }
  return "no error";
}

describe("Exporters", () => {
  it("collects the parts in registration order and forgets a removed exporter", async () => {
    const { exporters } = setup();
    const remove = exporters.register(spec("documents"));
    exporters.register(spec("workflows", () => ({ entries: [] })));
    expect(exporters.list()).toEqual(["documents", "workflows"]);
    expect(await exporters.collect(STATE)).toEqual([
      {
        component: "doc",
        folder: "documents",
        entries: [{ path: "a.md", source: { text: "A" } }],
        manifest: { count: 1 },
      },
      { component: "doc", folder: "workflows", entries: [], manifest: {} },
    ]);
    remove();
    expect(exporters.list()).toEqual(["workflows"]);
    // Removing twice, or after another exporter took the folder, removes nothing else.
    exporters.register(spec("documents"));
    remove();
    expect(exporters.list()).toEqual(["workflows", "documents"]);
  });

  it("refuses a taken folder, a malformed folder name and an unknown component", () => {
    const { exporters } = setup();
    exporters.register(spec("documents"));
    expect(codeOf(() => exporters.register(spec("documents")))).toBe("exporter_exists");
    for (const folder of ["", "Docs", "a/b", "..", "a b", "9a"]) {
      expect(
        codeOf(() => exporters.register(spec(folder))),
        folder,
      ).toBe("invalid_params");
    }
    expect(codeOf(() => exporters.register({ ...spec("assets"), component: "nope" }))).toBe(
      "invalid_params",
    );
  });

  it("passes the selection on, and awaits an exporter that answers later", async () => {
    const { exporters } = setup();
    const seen: unknown[] = [];
    exporters.register(
      spec("assets", async (_state, selection) => {
        seen.push(selection);
        await Promise.resolve();
        return { entries: [] };
      }),
    );
    const selection = { assets: standIn<never[]>(["a1"]) };
    await exporters.collect(STATE, selection);
    await exporters.collect(STATE);
    expect(seen).toEqual([selection, undefined]);
  });

  it("gives an empty part with the message when an exporter throws, and still collects the others", async () => {
    const { exporters, warnings } = setup();
    exporters.register(
      spec("documents", () => {
        throw new Error("the blob is gone");
      }),
    );
    exporters.register(spec("characters", () => Promise.reject(new Error("no profile"))));
    exporters.register(spec("workflows"));
    const parts = await exporters.collect(STATE);
    expect(parts.map((part) => [part.folder, part.entries.length, part.error])).toEqual([
      ["documents", 0, "the blob is gone"],
      ["characters", 0, "no profile"],
      ["workflows", 1, undefined],
    ]);
    expect(warnings).toEqual([
      "The exporter of documents failed: the blob is gone",
      "The exporter of characters failed: no profile",
    ]);
  });
});
