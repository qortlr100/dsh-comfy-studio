import type { AssetId, ProjectId, ProjectState } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { locationContribution, locationExporter } from "./export.ts";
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
    project: { id: brandString<ProjectId>("p1") },
    components: {
      loc: { ...initialSlice(), items: Object.fromEntries(items.map((each) => [each.id, each])) },
    },
  });
}

const deps = {
  nameOf: (_project: ProjectId, id: AssetId): string | null =>
    new Map([
      ["a1", "wide.png"],
      ["p1", "hero.png"],
    ]).get(id) ?? null,
};

describe("locationContribution", () => {
  it("writes profile.md, role folders, and portrait under locations/", () => {
    const state = stateOf(
      location("l1", {
        name: "Cafe/Interior",
        summary: "Warm cafe",
        prompt_tags: ["wood counter"],
        space: "Corner shop",
        lighting: "Tungsten",
        portrait: asset("p1"),
        references: [{ asset: asset("a1"), role: "wide", note: "establishing" }],
      }),
    );
    const out = locationContribution(state, deps);
    expect(out.entries.map((e) => e.path)).toEqual([
      "Cafe_Interior/profile.md",
      "Cafe_Interior/wide/wide.png",
      "Cafe_Interior/portrait/hero.png",
    ]);
    expect(out.manifest).toEqual({ count: 1, references: 1 });
    expect(locationExporter(deps).folder).toBe("locations");
    expect(locationContribution(state, deps, { assets: [] }).entries).toEqual([]);
  });
});
