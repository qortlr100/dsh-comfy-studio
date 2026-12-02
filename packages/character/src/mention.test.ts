/**
 * Tests of the description of a character for a chat mention.
 */
import type { AssetId, ProjectState } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { describeCharacter } from "./mention.ts";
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
    components: {
      char: { ...initialSlice(), items: Object.fromEntries(items.map((each) => [each.id, each])) },
    },
  });
}

describe("describeCharacter", () => {
  it("describes a character: summary, tags, restrictions, references per role and the tool for the rest", () => {
    const state = stateOf(
      character("c1", {
        name: "Mia",
        summary: "A courier",
        prompt_tags: ["red coat", "short hair"],
        negative_tags: ["hat"],
        restrictions: "Never smiles",
        appearance: "Tall",
        voice_hint: "nova — steady calm cadence",
        portrait: asset("p1"),
        references: [
          { asset: asset("a1"), role: "front", note: "" },
          { asset: asset("a2"), role: "front", note: "" },
          { asset: asset("a3"), role: "side", note: "" },
        ],
      }),
    );
    const text = describeCharacter(state, "c1");
    expect(text?.split("\n")[0]).toBe('character c1: "Mia"');
    expect(text).toContain("Summary: A courier");
    expect(text).toContain("Prompt tags: red coat, short hair");
    expect(text).toContain("Negative tags: hat");
    expect(text).toContain("Restrictions: Never smiles");
    expect(text).toContain("Appearance: Tall");
    expect(text).toContain("Voice hint: nova — steady calm cadence");
    expect(text).toContain("Reference images by role: front 2, side 1.");
    expect(text).toContain("Portrait: asset p1.");
    expect(text?.split("\n").at(-1)).toBe(
      "Read the whole profile with cs_char_get before writing or drawing this character.",
    );
  });

  it("leaves out empty fields and says so for no references and no portrait", () => {
    const text = describeCharacter(stateOf(character("c1")), "c1") ?? "";
    expect(text).not.toContain("Summary:");
    expect(text).not.toContain("Restrictions:");
    expect(text).toContain("Reference images: none.");
    expect(text).toContain("No portrait.");
  });

  it("answers null for an unknown ID, an inherited key and a project without the component", () => {
    expect(describeCharacter(stateOf(character("c1")), "c9")).toBeNull();
    expect(describeCharacter(stateOf(character("c1")), "constructor")).toBeNull();
    expect(describeCharacter(standIn<ProjectState>({ components: {} }), "c1")).toBeNull();
  });

  it("cuts the restrictions and the appearance at 400 characters", () => {
    const state = stateOf(
      character("c1", { restrictions: "r".repeat(900), appearance: "a".repeat(900) }),
    );
    const text = describeCharacter(state, "c1") ?? "";
    expect(text).toContain(`Restrictions: ${"r".repeat(399)}…`);
    expect(text).toContain(`Appearance: ${"a".repeat(399)}…`);
    expect(text.length).toBeLessThan(1500);
  });
});
