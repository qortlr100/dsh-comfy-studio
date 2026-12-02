/**
 * Tests of the character exporter.
 */
import type { AssetId, ProjectId, ProjectState } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { characterContribution, characterExporter } from "./export.ts";
import { initialSlice } from "./reducer.ts";
import type { CharacterItem } from "./types.ts";

const asset = (text: string): AssetId => brandString<AssetId>(text);

/** @returns a character with defaults. */
function character(id: string, fields: Partial<CharacterItem> = {}): CharacterItem {
  return {
    id: brandString<CharacterItem["id"]>(id),
    name: id,
    summary: "",
    appearance: "",
    personality: "",
    background: "",
    speech_style: "",
    voice_hint: "",
    restrictions: "",
    prompt_tags: [],
    negative_tags: [],
    notes: "",
    portrait: null,
    references: [],
    created_at: "2026-02-01T00:00:00.000Z",
    updated_at: "2026-02-01T00:00:00.000Z",
    ...fields,
  };
}

/** @returns a state whose character slice holds the characters. */
function stateOf(...items: CharacterItem[]): ProjectState {
  return standIn<ProjectState>({
    project: { id: brandString<ProjectId>("p1") },
    components: {
      char: { ...initialSlice(), items: Object.fromEntries(items.map((each) => [each.id, each])) },
    },
  });
}

/** @returns a creation time, later for a larger minute. */
function at(minute: number): string {
  return `2026-02-01T00:0${String(minute)}:00.000Z`;
}

const names = new Map([
  ["a1", "front.png"],
  ["a2", "side/view.png"],
  ["p1", "face.png"],
]);
const deps = { nameOf: (_project: ProjectId, id: AssetId): string | null => names.get(id) ?? null };

describe("characterContribution", () => {
  it("writes the profile, the references by role and the portrait", () => {
    const state = stateOf(
      character("c1", {
        name: "Mia/Rose",
        summary: "A courier",
        prompt_tags: ["red coat"],
        negative_tags: ["hat"],
        appearance: "Tall",
        voice_hint: "nova — calm low tone",
        restrictions: "Never smiles",
        portrait: asset("p1"),
        references: [
          { asset: asset("a1"), role: "front", note: "main" },
          { asset: asset("a2"), role: "side", note: "" },
        ],
      }),
    );
    const given = characterContribution(state, deps);
    expect(given.entries.map((each) => each.path)).toEqual([
      "Mia_Rose/profile.md",
      "Mia_Rose/front/front.png",
      "Mia_Rose/side/side_view.png",
      "Mia_Rose/portrait/face.png",
    ]);
    expect(given.entries[1]?.source).toEqual({ asset: "a1" });
    const profile = given.entries[0]?.source;
    const text = profile !== undefined && "text" in profile ? profile.text : "";
    expect(text).toContain("# Mia/Rose\n\nA courier");
    expect(text).toContain("## Prompt tags\n\nred coat");
    expect(text).toContain("## Negative tags\n\nhat");
    expect(text).toContain("## Appearance\n\nTall");
    expect(text).toContain("## Voice hint\n\nnova — calm low tone");
    expect(text).toContain("## Restrictions\n\nNever smiles");
    expect(text).toContain("- front: front.png: main");
    expect(text).not.toContain("## Personality");
    expect(given.manifest).toEqual({ count: 1, references: 2 });
  });

  it("falls back to the asset ID when the store does not know the asset", () => {
    const state = stateOf(
      character("c1", { references: [{ asset: asset("zz"), role: "front", note: "" }] }),
    );
    const given = characterContribution(state, deps);
    expect(given.entries[1]?.path).toBe("c1/front/zz");
  });

  it("gives every character a folder of its own, also when their names would be one folder", () => {
    const reference = { asset: asset("a1"), role: "front", note: "" };
    const given = characterContribution(
      stateOf(
        character("c1", { name: "A/B", references: [reference], created_at: at(1) }),
        character("c2", { name: "A_B", references: [reference], created_at: at(2) }),
        character("c3", { name: "a b", created_at: at(3) }),
        character("c4", { name: "Mia", created_at: at(4) }),
        character("c5", { name: "Mia", created_at: at(5) }),
        character("c6", { name: "MIA.", created_at: at(6) }),
        // A name that is already numbered keeps its own folder, and the next clash steps past it.
        character("c7", { name: "Mia (2)", created_at: at(7) }),
        character("c8", { name: "가".repeat(100), created_at: at(8) }),
        character("c9", { name: `${"가".repeat(100)}나`, created_at: at(9) }),
      ),
      deps,
    );
    const folders = given.entries
      .filter((entry) => entry.path.endsWith("/profile.md"))
      .map((entry) => entry.path.slice(0, -"/profile.md".length));
    expect(folders).toEqual([
      "A_B",
      "A_B (2)",
      "a b (3)",
      "Mia",
      "Mia (2)",
      "MIA. (3)",
      "Mia (2) (2)",
      "가".repeat(40),
      `${"가".repeat(40)} (2)`,
    ]);
    // No two folders are one folder on a file system that ignores case, and each character's files are in its own.
    expect(new Set(folders.map((folder) => folder.toLowerCase())).size).toBe(folders.length);
    expect(given.entries.filter((entry) => entry.path.endsWith("/front/front.png"))).toEqual([
      { path: "A_B/front/front.png", source: { asset: "a1" } },
      { path: "A_B (2)/front/front.png", source: { asset: "a1" } },
    ]);
  });

  it("keeps the portrait and each role in a folder of its own inside a character", () => {
    const given = characterContribution(
      stateOf(
        character("c1", {
          name: "Mia",
          portrait: asset("p1"),
          references: [
            { asset: asset("a1"), role: "portrait", note: "" },
            { asset: asset("a1"), role: "Front", note: "" },
            { asset: asset("a1"), role: "front", note: "" },
            { asset: asset("p1"), role: "Front", note: "" },
          ],
        }),
      ),
      deps,
    );
    expect(given.entries.map((entry) => entry.path)).toEqual([
      "Mia/profile.md",
      "Mia/portrait (2)/front.png",
      "Mia/Front/front.png",
      "Mia/front (2)/front.png",
      "Mia/Front/face.png",
      "Mia/portrait/face.png",
    ]);
  });

  it("gives nothing for a selection of assets", () => {
    expect(characterContribution(stateOf(character("c1")), deps, { assets: [] }).entries).toEqual(
      [],
    );
  });

  it("reads the asset names in the project that exports", () => {
    const base = stateOf(
      character("c1", { references: [{ asset: asset("a1"), role: "front", note: "" }] }),
    );
    const state = (id: string): ProjectState => ({
      ...base,
      project: standIn<ProjectState["project"]>({ id }),
    });
    const perProject = {
      nameOf: (project: ProjectId, _id: AssetId): string | null =>
        project === "p1" ? "one.png" : "two.png",
    };
    expect(characterContribution(state("p1"), perProject).entries[1]?.path).toBe(
      "c1/front/one.png",
    );
    expect(characterContribution(state("p2"), perProject).entries[1]?.path).toBe(
      "c1/front/two.png",
    );
  });

  it("registers under the characters folder", () => {
    expect(characterExporter(deps).folder).toBe("characters");
  });
});
