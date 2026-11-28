/**
 * Tests of the cleaning and checking of names, text fields, tag lists, notes and role keys.
 */
import { describe, expect, it } from "vitest";
import {
  cleanFieldValue,
  cleanName,
  cleanNote,
  cleanRoleKey,
  cleanRoleLabel,
  cleanTags,
  cleanTextField,
  ellipsize,
  nameKey,
  requireRoleKey,
  sameValue,
} from "./fields.ts";

/** @returns the code and message a call refuses with. */
function refusal(call: () => unknown): { code: string; message: string } {
  try {
    call();
  } catch (error) {
    if (error instanceof Error && "code" in error && typeof error.code === "string") {
      return { code: error.code, message: error.message };
    }
    throw error;
  }
  throw new Error("Expected the call to be refused.");
}

describe("Unicode form and line breaks", () => {
  const composed = "하나";
  const decomposed = composed.normalize("NFD");

  it("makes a decomposed text the composed one before every check and comparison", () => {
    expect(decomposed).not.toBe(composed);
    expect(cleanName(decomposed)).toBe(composed);
    expect(nameKey(decomposed)).toBe(nameKey(composed));
    expect(cleanTextField("appearance", decomposed)).toBe(composed);
    expect(cleanTags("prompt_tags", [decomposed, composed])).toEqual([composed]);
    expect(cleanNote(decomposed)).toBe(composed);
    expect(cleanRoleLabel(decomposed)).toBe(composed);
    expect(cleanRoleKey(decomposed)).toBe(cleanRoleKey(composed));
    expect(cleanRoleKey(decomposed)).toBe(composed);
  });

  it("refuses NEL, vertical tab and form feed wherever one line is required", () => {
    for (const mark of ["\u0085", "\u000B", "\u000C"]) {
      const text = `a${mark}b`;
      expect(refusal(() => cleanName(text)).message).toContain("one line");
      expect(refusal(() => cleanTextField("summary", text)).message).toContain("one line");
      expect(refusal(() => cleanTags("prompt_tags", [text])).message).toContain("line break");
      expect(refusal(() => cleanNote(text)).message).toContain("one line");
      expect(refusal(() => cleanRoleLabel(text)).message).toContain("one non-empty line");
    }
  });
});

describe("names", () => {
  it("trims, and refuses an empty name, a line break and a long name", () => {
    expect(cleanName("  Hana  ")).toBe("Hana");
    expect(refusal(() => cleanName("   ")).code).toBe("invalid_params");
    expect(refusal(() => cleanName("a\nb")).message).toContain("one line");
    expect(cleanName("a".repeat(60))).toHaveLength(60);
    expect(refusal(() => cleanName("a".repeat(61))).message).toContain("60");
  });

  it("compares names trimmed and lower-cased", () => {
    expect(nameKey("  HaNa ")).toBe("hana");
  });
});

describe("text fields", () => {
  it("trims; empty means not filled in", () => {
    expect(cleanTextField("appearance", "  tall \n")).toBe("tall");
    expect(cleanTextField("appearance", "   ")).toBe("");
  });

  it("refuses a summary with a line break but not prose or notes", () => {
    expect(refusal(() => cleanTextField("summary", "a\nb")).message).toContain("one line");
    expect(cleanTextField("notes", "a\n\nb")).toBe("a\n\nb");
    expect(cleanTextField("background", "a\nb")).toBe("a\nb");
  });

  it("applies the limit of each field, counting characters", () => {
    expect(cleanTextField("summary", "가".repeat(200))).toHaveLength(200);
    expect(refusal(() => cleanTextField("summary", "a".repeat(201))).code).toBe("invalid_params");
    expect(cleanTextField("appearance", "a".repeat(4000))).toHaveLength(4000);
    expect(refusal(() => cleanTextField("appearance", "a".repeat(4001))).message).toContain("4000");
    expect(cleanTextField("notes", "a".repeat(20_000))).toHaveLength(20_000);
    expect(refusal(() => cleanTextField("notes", "a".repeat(20_001))).message).toContain("20000");
  });
});

describe("tags", () => {
  it("trims, drops empty tags and repeats, keeps the first and the case", () => {
    expect(
      cleanTags("prompt_tags", [" red hair ", "", "Red Hair", "red hair", "  ", "blue"]),
    ).toEqual(["red hair", "Red Hair", "blue"]);
  });

  it("refuses a comma, a line break, a long tag and too many tags", () => {
    expect(refusal(() => cleanTags("prompt_tags", ["a, b"])).message).toContain("comma");
    expect(refusal(() => cleanTags("negative_tags", ["a\nb"])).code).toBe("invalid_params");
    expect(refusal(() => cleanTags("prompt_tags", ["a".repeat(61)])).message).toContain("60");
    const sixty = Array.from({ length: 60 }, (_, index) => `t${String(index)}`);
    expect(cleanTags("prompt_tags", sixty)).toHaveLength(60);
    expect(refusal(() => cleanTags("prompt_tags", [...sixty, "more"])).message).toContain(
      "60 tags",
    );
    // Repeats and empties do not count against the limit.
    expect(cleanTags("prompt_tags", [...sixty, "t1", ""])).toHaveLength(60);
  });
});

describe("role keys", () => {
  it("lower-cases, turns runs of white space into one dash and keeps letters, digits, _ and -", () => {
    expect(cleanRoleKey("  Close  Up ")).toBe("close-up");
    expect(cleanRoleKey("Back/View #2!")).toBe("backview-2");
    expect(cleanRoleKey("표정 컷")).toBe("표정-컷");
    expect(cleanRoleKey("_a_-b")).toBe("_a_-b");
    expect(cleanRoleKey("--x--")).toBe("x");
  });

  it("cuts at 32 characters and leaves no dash at the end", () => {
    expect(cleanRoleKey("a".repeat(40))).toHaveLength(32);
    expect(cleanRoleKey(`${"a".repeat(31)} b`)).toBe("a".repeat(31));
  });

  it("refuses a text with nothing to make a key from", () => {
    expect(cleanRoleKey("★ !!")).toBe("");
    expect(refusal(() => requireRoleKey("★")).code).toBe("invalid_params");
    expect(requireRoleKey("Full")).toBe("full");
  });

  it("checks labels and notes", () => {
    expect(cleanRoleLabel("  Full body ")).toBe("Full body");
    expect(refusal(() => cleanRoleLabel("")).code).toBe("invalid_params");
    expect(refusal(() => cleanRoleLabel("a".repeat(41))).message).toContain("40");
    expect(cleanNote(" front ")).toBe("front");
    expect(cleanNote("")).toBe("");
    expect(refusal(() => cleanNote("a\nb")).code).toBe("invalid_params");
    expect(refusal(() => cleanNote("a".repeat(201))).message).toContain("200");
  });
});

describe("values", () => {
  it("cleans a value by its field's rule and refuses the wrong kind", () => {
    expect(cleanFieldValue("name", " Hana ")).toBe("Hana");
    expect(cleanFieldValue("prompt_tags", ["a", "a"])).toEqual(["a"]);
    expect(refusal(() => cleanFieldValue("prompt_tags", "a")).code).toBe("invalid_params");
    expect(refusal(() => cleanFieldValue("notes", ["a"])).code).toBe("invalid_params");
  });

  it("compares tag lists element by element", () => {
    expect(sameValue(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameValue(["a", "b"], ["b", "a"])).toBe(false);
    expect(sameValue(null, null)).toBe(true);
    expect(sameValue(null, "x")).toBe(false);
    expect(sameValue("x", undefined)).toBe(false);
  });

  it("cuts a long text with an ellipsis", () => {
    expect(ellipsize("short", 10)).toBe("short");
    expect(ellipsize("abcdefghij", 5)).toBe("abcd…");
  });
});
