import type { AssetId, ProjectId, ProjectState } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { styleContribution, styleExporter } from "./export.ts";
import { initialSlice } from "./reducer.ts";
import type { StyleItem } from "./types.ts";

const asset = (text: string): AssetId => brandString<AssetId>(text);

function style(id: string, fields: Partial<StyleItem> = {}): StyleItem {
  return {
    id: brandString<StyleItem["id"]>(id),
    name: id,
    summary: "",
    visual_style: "",
    color_palette: "",
    camera_lens: "",
    texture_grain: "",
    lighting_mood: "",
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

function stateOf(...items: StyleItem[]): ProjectState {
  return standIn<ProjectState>({
    project: { id: brandString<ProjectId>("p1") },
    components: {
      style: { ...initialSlice(), items: Object.fromEntries(items.map((each) => [each.id, each])) },
    },
  });
}

const deps = {
  nameOf: (_project: ProjectId, id: AssetId): string | null =>
    new Map([
      ["a1", "look.png"],
      ["p1", "hero.png"],
    ]).get(id) ?? null,
};

describe("styleContribution", () => {
  it("writes profile.md, role folders, and portrait under styles/", () => {
    const state = stateOf(
      style("s1", {
        name: "Film/Noir",
        summary: "Hard contrast monochrome",
        prompt_tags: ["black and white", "chiaroscuro"],
        visual_style: "1940s noir",
        color_palette: "Silver monochrome",
        portrait: asset("p1"),
        references: [{ asset: asset("a1"), role: "look", note: "key frame" }],
      }),
    );
    const out = styleContribution(state, deps);
    expect(out.entries.map((e) => e.path)).toEqual([
      "Film_Noir/profile.md",
      "Film_Noir/look/look.png",
      "Film_Noir/portrait/hero.png",
    ]);
    expect(out.manifest).toEqual({ count: 1, references: 1 });
    expect(styleExporter(deps).folder).toBe("styles");
    expect(styleContribution(state, deps, { assets: [] }).entries).toEqual([]);
  });
});
