import type { AssetId, ProjectState } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { describeStyle } from "./mention.ts";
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
    components: {
      style: { ...initialSlice(), items: Object.fromEntries(items.map((each) => [each.id, each])) },
    },
  });
}

describe("describeStyle", () => {
  it("describes a style with tags, visual style, color palette, restrictions, reference counts, and cs_style_get hint", () => {
    const text = describeStyle(
      stateOf(
        style("s1", {
          name: "Cel Shaded 90s",
          summary: "Clean ink lines with painted watercolor skies",
          prompt_tags: ["90s cel anime", "hand-painted bg"],
          negative_tags: ["3d cgi"],
          restrictions: "No thick modern neon outlines",
          visual_style: "Hand-inked animation aesthetic",
          color_palette: "Warm muted ochre and cobalt blue",
          portrait: asset("p1"),
          references: [{ asset: asset("a1"), role: "look", note: "" }],
        }),
      ),
      "s1",
    );
    expect(text?.split("\n")[0]).toBe('style s1: "Cel Shaded 90s"');
    expect(text).toContain("Summary: Clean ink lines with painted watercolor skies");
    expect(text).toContain("Prompt tags: 90s cel anime, hand-painted bg");
    expect(text).toContain("Negative tags: 3d cgi");
    expect(text).toContain("Restrictions: No thick modern neon outlines");
    expect(text).toContain("Visual style: Hand-inked animation aesthetic");
    expect(text).toContain("Color palette: Warm muted ochre and cobalt blue");
    expect(text).toContain("Reference images by role: look 1.");
    expect(text).toContain("Portrait: asset p1.");
    expect(text?.split("\n").at(-1)).toBe(
      "Read the whole profile with cs_style_get before writing or generating with this style.",
    );
  });

  it("returns null for an unknown style ID", () => {
    expect(describeStyle(stateOf(), "missing")).toBeNull();
  });
});
