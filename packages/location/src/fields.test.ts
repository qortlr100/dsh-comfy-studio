import { describe, expect, it } from "vitest";
import {
  cleanFieldValue,
  cleanName,
  cleanNote,
  cleanRoleKey,
  cleanRoleLabel,
  cleanTags,
  cleanTextField,
  nameKey,
  sameValue,
} from "./fields.ts";
import { LOC_LIMITS } from "./types.ts";

describe("location field normalization and validation", () => {
  it("cleans names and rejects empty, multiline, or oversized names", () => {
    expect(cleanName("  Rainy  Alley  ")).toBe("Rainy  Alley");
    expect(nameKey(" e\u0301 ")).toBe("\u00e9");
    expect(() => cleanName("   ")).toThrow(/empty/);
    expect(() => cleanName("A\nB")).toThrow(/one line/);
    expect(() => cleanName("x".repeat(LOC_LIMITS.nameChars + 1))).toThrow(/longer than/);
  });

  it("cleans prose, summary, notes, and tag lists", () => {
    expect(cleanTextField("summary", "  Dark street ")).toBe("Dark street");
    expect(() => cleanTextField("summary", "line1\nline2")).toThrow(/one line/);
    expect(cleanTextField("space", "line1\nline2")).toBe("line1\nline2");
    expect(cleanTags("prompt_tags", [" rain ", "", "rain", "Rain"])).toEqual(["rain", "Rain"]);
    expect(() => cleanTags("prompt_tags", ["bad,tag"])).toThrow(/comma/);
    expect(() => cleanNote("multi\nline")).toThrow(/one line/);
    expect(cleanRoleKey("  Night Alley!  ")).toBe("night-alley");
    expect(cleanRoleLabel("  와이드 샷 ")).toBe("와이드 샷");
    expect(cleanFieldValue("lighting", "neon")).toBe("neon");
    expect(() => cleanFieldValue("prompt_tags", "not-a-list")).toThrow(/list of tags/);
    expect(sameValue(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameValue(["a"], ["b"])).toBe(false);
  });
});
