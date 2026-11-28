/**
 * Tests of the asset exporter.
 */
import type { AssetId, ProjectId, ProjectState, RecordId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { assetContribution, assetExporter } from "./export.ts";
import type { AssetFolder, AssetItem, AssetReview, StoredAsset } from "./types.ts";

const aid = (text: string): AssetId => brandString<AssetId>(text);
const rid = (text: string): RecordId => brandString<RecordId>(text);

/** @returns a library item. */
function item(id: string, review: AssetReview, fields: Partial<AssetItem> = {}): AssetItem {
  return {
    id: aid(id),
    origin: "import",
    record: rid("r1"),
    added_at: "2026-02-01T00:00:00.000Z",
    review,
    folder: null,
    tags: [],
    ...fields,
  };
}

/** @returns a store entry. */
function stored(id: string, name: string, size: number): StoredAsset {
  return {
    id: aid(id),
    mime: "image/png",
    name,
    size_bytes: size,
    created_by: null,
    created_at: "2026-02-01T00:00:00.000Z",
    width: null,
    height: null,
    duration_sec: null,
  };
}

/** @returns a state with the items and folders. */
function stateOf(items: AssetItem[], folders: AssetFolder[] = []): ProjectState {
  return standIn<ProjectState>({
    project: { id: brandString<ProjectId>("p1") },
    components: {
      asset: {
        items: Object.fromEntries(items.map((each) => [each.id, each])),
        folders: Object.fromEntries(folders.map((each) => [each.id, each])),
        marks: {},
      },
    },
  });
}

const entries = new Map([
  ["a1", stored("a1", "hero.png", 100)],
  ["a2", stored("a2", "a/b.png", 50)],
  ["a3", stored("a3", "pending.png", 7)],
  ["a4", stored("a4", "held.png", 9)],
]);
const deps = { entry: (_project: ProjectId, asset: AssetId) => entries.get(asset) };

const folders: AssetFolder[] = [
  { id: rid("f1"), name: "Shots", parent: null, position: 0 },
  { id: rid("f2"), name: "Day/1", parent: rid("f1"), position: 0 },
];

/** @returns the state of project `id` whose library holds the adopted asset `a1`. */
function stateOfProject(id: string): ProjectState {
  return standIn<ProjectState>({
    project: { id: brandString<ProjectId>(id) },
    components: { asset: { items: { a1: item("a1", "adopted") }, folders: {}, marks: {} } },
  });
}

describe("assetContribution", () => {
  it("exports the adopted assets at their folder path", () => {
    const state = stateOf(
      [
        item("a1", "adopted", { folder: rid("f2") }),
        item("a2", "adopted"),
        item("a3", "pending"),
        item("a4", "held"),
      ],
      folders,
    );
    const given = assetContribution(state, deps);
    expect(given.entries).toEqual([
      { path: "Shots/Day_1/hero.png", source: { asset: "a1" } },
      { path: "a_b.png", source: { asset: "a2" } },
    ]);
    expect(given.manifest).toEqual({ count: 2, bytes: 150 });
  });

  it("gives two library folders that would be one folder in an archive a folder each", () => {
    const state = stateOf(
      [
        item("a1", "adopted", { folder: rid("g1") }),
        item("a2", "adopted", { folder: rid("g2") }),
        item("a3", "adopted", { folder: rid("g4") }),
      ],
      [
        // Siblings in their order: the second and third would be the first one's folder.
        { id: rid("g1"), name: "Shots", parent: null, position: 0 },
        { id: rid("g2"), name: "shots", parent: null, position: 1 },
        { id: rid("g3"), name: "Shots/", parent: null, position: 2 },
        // The same name under another parent is no clash.
        { id: rid("g4"), name: "Shots", parent: rid("g2"), position: 0 },
      ],
    );
    expect(assetContribution(state, deps).entries.map((each) => each.path)).toEqual([
      "Shots/hero.png",
      "shots (2)/a_b.png",
      "shots (2)/Shots/pending.png",
    ]);
  });

  it("with a selection exports the named assets in any review state and names the ones it lacks", () => {
    const state = stateOf([item("a1", "adopted"), item("a3", "pending"), item("a4", "held")]);
    const given = assetContribution(state, deps, { assets: [aid("a3"), aid("a4"), aid("zz")] });
    expect(given.entries.map((each) => each.path)).toEqual(["pending.png", "held.png"]);
    expect(given.manifest).toEqual({ count: 2, bytes: 16, not_found: ["zz"] });
  });

  it("asks for the names in the project that exports, so the same bytes carry each project's own name", () => {
    const names: Record<string, string> = { p1: "from-one.png", p2: "from-two.png" };
    const perProject = {
      entry: (project: ProjectId, asset: AssetId) =>
        asset === "a1" ? { name: names[project] ?? "?", size_bytes: 1 } : undefined,
    };
    expect(assetContribution(stateOfProject("p1"), perProject).entries[0]?.path).toBe(
      "from-one.png",
    );
    expect(assetContribution(stateOfProject("p2"), perProject).entries[0]?.path).toBe(
      "from-two.png",
    );
  });

  it("registers under the assets folder", () => {
    const spec = assetExporter(deps);
    expect(spec.folder).toBe("assets");
    expect(spec.component).toBe("asset");
  });

  it("copes with a project that has no asset slice", () => {
    const given = assetContribution(standIn<ProjectState>({ components: {} }), deps);
    expect(given).toEqual({ entries: [], manifest: { count: 0, bytes: 0 } });
  });
});
