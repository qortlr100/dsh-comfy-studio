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
import { STYLE_LIMITS } from "./types.ts";

describe("style field normalization and validation", () => {
  it("cleans names and rejects empty, multiline, or oversized names", () => {
    expect(cleanName("  Noir  35mm  ")).toBe("Noir  35mm");
    expect(nameKey(" e\u0301 ")).toBe("\u00e9");
    expect(() => cleanName("   ")).toThrow(/empty/);
    expect(() => cleanName("A\nB")).toThrow(/one line/);
    expect(() => cleanName("x".repeat(STYLE_LIMITS.nameChars + 1))).toThrow(/longer than/);
  });

  it("cleans prose, summary, notes, and tag lists", () => {
    expect(cleanTextField("summary", "  Anamorphic noir ")).toBe("Anamorphic noir");
    expect(() => cleanTextField("summary", "line1\nline2")).toThrow(/one line/);
    expect(cleanTextField("visual_style", "line1\nline2")).toBe("line1\nline2");
    expect(cleanTags("prompt_tags", [" 35mm ", "", "35mm", "Film Grain"])).toEqual([
      "35mm",
      "Film Grain",
    ]);
    expect(() => cleanTags("prompt_tags", ["bad,tag"])).toThrow(/comma/);
    expect(() => cleanNote("multi\nline")).toThrow(/one line/);
    expect(cleanRoleKey("  Color Grading!  ")).toBe("color-grading");
    expect(cleanRoleLabel("  전체 룩 ")).toBe("전체 룩");
    expect(cleanFieldValue("color_palette", "teal & orange")).toBe("teal & orange");
    expect(() => cleanFieldValue("prompt_tags", "not-a-list")).toThrow(/list of tags/);
    expect(sameValue(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameValue(["a"], ["b"])).toBe(false);
  });
});
