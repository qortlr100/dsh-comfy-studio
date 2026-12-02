import type { AssetId, ProjectState } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { describeLocation } from "./mention.ts";
import { initialSlice } from "./reducer.ts";
import type { LocationItem } from "./types.ts";

const asset = (text: string): AssetId => brandString<AssetId>(text);

function location(id: string, fields: Partial<LocationItem> = {}): LocationItem {
  return {
    id: brandString<LocationItem["id"]>(id),
    name: id,
    summary: "",
    space: "",
    era_time: "",
    lighting: "",
    props: "",
    atmosphere: "",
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

function stateOf(...items: LocationItem[]): ProjectState {
  return standIn<ProjectState>({
    components: {
      loc: { ...initialSlice(), items: Object.fromEntries(items.map((each) => [each.id, each])) },
    },
  });
}

describe("describeLocation", () => {
  it("describes a location with tags, lighting, space, restrictions, reference counts, and cs_loc_get hint", () => {
    const text = describeLocation(
      stateOf(
        location("l1", {
          name: "Back Alley",
          summary: "Rainy brick alley",
          prompt_tags: ["wet cobblestone"],
          negative_tags: ["crowd"],
          restrictions: "Keep neon sign green",
          space: "Narrow 3m width",
          lighting: "Wet reflections",
          portrait: asset("p1"),
          references: [{ asset: asset("a1"), role: "wide", note: "" }],
        }),
      ),
      "l1",
    );
    expect(text?.split("\n")[0]).toBe('location l1: "Back Alley"');
    expect(text).toContain("Summary: Rainy brick alley");
    expect(text).toContain("Prompt tags: wet cobblestone");
    expect(text).toContain("Negative tags: crowd");
    expect(text).toContain("Restrictions: Keep neon sign green");
    expect(text).toContain("Space: Narrow 3m width");
    expect(text).toContain("Lighting: Wet reflections");
    expect(text).toContain("Reference images by role: wide 1.");
    expect(text).toContain("Portrait: asset p1.");
    expect(text?.split("\n").at(-1)).toBe(
      "Read the whole profile with cs_loc_get before writing or drawing this location.",
    );
  });

  it("returns null for an unknown location ID", () => {
    expect(describeLocation(stateOf(), "missing")).toBeNull();
  });
});
