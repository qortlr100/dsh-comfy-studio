import { describe, expect, it } from "vitest";
import { cleanContext, familyChoices, mergeContext, sameContext } from "./context.ts";
import { ROLE_IDS } from "@cs/roles/types";
import { contextLine, PRESET_ROLES } from "./types.ts";

describe("contextLine", () => {
  it("is null without a tag and lists kinds, roles and families in that order", () => {
    expect(contextLine({})).toBeNull();
    expect(contextLine({ families: [], roles: [], kinds: [] })).toBeNull();
    expect(
      contextLine({ kinds: ["character"], roles: ["producer"], families: ["sdxl", "flux1"] }),
    ).toBe("For: kinds character; roles producer; families sdxl, flux1.");
    expect(contextLine({ roles: ["planner", "producer"] })).toBe("For: roles planner, producer.");
  });
});

describe("PRESET_ROLES", () => {
  it("names exactly the roles of the drama team (@cs/roles)", () => {
    // The preset store keeps its own list so that `@cs/preset` does not depend on the roles plugin at run time.
    expect([...PRESET_ROLES]).toEqual([...ROLE_IDS]);
  });
});

describe("context cleaning", () => {
  it("offers the model families by id and name", () => {
    expect(familyChoices()).toContainEqual({ id: "sdxl", name: expect.any(String) });
  });

  it("trims, de-duplicates and keeps an empty list as given", () => {
    expect(cleanContext({ roles: [" writer ", "writer"], kinds: [] })).toEqual({
      roles: ["writer"],
      kinds: [],
    });
    expect(cleanContext({})).toEqual({});
  });

  it("merges a change over tags and compares them", () => {
    expect(mergeContext({ roles: ["writer"], kinds: ["shot"] }, { roles: [] })).toEqual({
      kinds: ["shot"],
    });
    expect(sameContext({ roles: ["writer"] }, { roles: ["writer"] })).toBe(true);
    expect(sameContext({ roles: ["writer"] }, {})).toBe(false);
    expect(sameContext({}, { kinds: [] })).toBe(true);
  });
});
