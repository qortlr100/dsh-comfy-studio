/** Tests of the exact-match text edits: order, all-or-nothing, and the three refusals. */
import { describe, expect, it } from "vitest";
import { applyTextEdits, TextEditError } from "./text-edits.ts";

/** @returns the error `applyTextEdits` throws. */
function refusal(text: string, edits: Parameters<typeof applyTextEdits>[1]): TextEditError {
  try {
    applyTextEdits(text, edits);
  } catch (error) {
    if (error instanceof TextEditError) return error;
    throw error;
  }
  throw new Error("The edits applied.");
}

describe("applyTextEdits", () => {
  it("replaces the only occurrence, deletes with an empty new_text, and leaves the rest alone", () => {
    expect(applyTextEdits("one two three", [{ old_text: "two", new_text: "2" }])).toBe(
      "one 2 three",
    );
    expect(applyTextEdits("one two three", [{ old_text: " two", new_text: "" }])).toBe("one three");
    expect(applyTextEdits("text", [])).toBe("text");
  });

  it("applies edits in order, each on the text the earlier ones made", () => {
    const edited = applyTextEdits("a b", [
      { old_text: "a", new_text: "b" },
      // "b b" would be ambiguous for "b"; the second edit names more of the text.
      { old_text: "b b", new_text: "done" },
    ]);
    expect(edited).toBe("done");
  });

  it("does not treat the new text of an edit as a pattern", () => {
    expect(applyTextEdits("cost: X", [{ old_text: "X", new_text: "$& $1 $$" }])).toBe(
      "cost: $& $1 $$",
    );
  });

  it("refuses a passage that is missing, repeated or empty, naming the edit from 1", () => {
    const missing = refusal("one two", [
      { old_text: "one", new_text: "1" },
      { old_text: "three", new_text: "3" },
    ]);
    expect(missing).toMatchObject({ index: 1, reason: "not_found" });
    expect(missing.message.startsWith("Edit 2: ")).toBe(true);

    expect(refusal("la la", [{ old_text: "la", new_text: "x" }])).toMatchObject({
      index: 0,
      reason: "ambiguous",
    });
    // Overlapping occurrences count: "aa" is in "aaa" twice.
    expect(refusal("aaa", [{ old_text: "aa", new_text: "x" }]).reason).toBe("ambiguous");
    expect(refusal("text", [{ old_text: "", new_text: "x" }]).reason).toBe("empty");
  });

  it("is case-sensitive and exact about whitespace", () => {
    expect(refusal("Hello  world", [{ old_text: "hello", new_text: "x" }]).reason).toBe(
      "not_found",
    );
    expect(refusal("Hello  world", [{ old_text: "Hello world", new_text: "x" }]).reason).toBe(
      "not_found",
    );
  });
});
