import { expect, test } from "vitest";
import { addTag, normalizeTag, removeTag } from "./tags.ts";

test("normalizeTag trims, collapses spaces and drops commas", () => {
  expect(normalizeTag("  night   sky ")).toBe("night sky");
  expect(normalizeTag("a,b")).toBe("a b");
  expect(normalizeTag(",")).toBe("");
  expect(normalizeTag("\tcity\n lights ")).toBe("city lights");
  expect(normalizeTag("")).toBe("");
});

test("addTag appends a normalized tag", () => {
  expect(addTag(["a"], "  b  c ")).toEqual(["a", "b c"]);
  expect(addTag([], "x")).toEqual(["x"]);
});

test("addTag ignores empty text and duplicates regardless of case", () => {
  expect(addTag(["Cat"], "   ")).toEqual(["Cat"]);
  expect(addTag(["Cat"], "cat")).toEqual(["Cat"]);
  expect(addTag(["Cat"], " CAT ")).toEqual(["Cat"]);
});

test("addTag stops at max and never mutates the input", () => {
  const list = ["a", "b"];
  expect(addTag(list, "c", 2)).toEqual(["a", "b"]);
  expect(addTag(list, "c", 3)).toEqual(["a", "b", "c"]);
  expect(list).toEqual(["a", "b"]);
  expect(addTag(list, "c", 3)).not.toBe(list);
});

test("removeTag removes by tag ignoring case", () => {
  expect(removeTag(["a", "B", "c"], "b")).toEqual(["a", "c"]);
  expect(removeTag(["a"], "z")).toEqual(["a"]);
});
