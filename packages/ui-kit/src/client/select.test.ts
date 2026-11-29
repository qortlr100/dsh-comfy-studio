import { expect, test } from "vitest";
import { filterOptions, menuEntries } from "./select.ts";
import type { SelectOption } from "./select.ts";

const options: SelectOption[] = [
  { value: "euler", label: "Euler", group: "Samplers" },
  { value: "dpmpp_2m", label: "DPM++ 2M", group: "Samplers" },
  { value: "karras", label: "Karras", group: "Schedulers" },
  { value: "plain", label: "Plain" },
];

test("an empty query keeps every option", () => {
  expect(filterOptions(options, "")).toEqual(options);
  expect(filterOptions(options, "   ")).toEqual(options);
});

test("the query matches the label and the value, ignoring case", () => {
  expect(filterOptions(options, "EULER").map((o) => o.value)).toEqual(["euler"]);
  expect(filterOptions(options, "dpmpp").map((o) => o.label)).toEqual(["DPM++ 2M"]);
  expect(filterOptions(options, "  kar ").map((o) => o.value)).toEqual(["karras"]);
});

test("a query that matches nothing keeps nothing", () => {
  expect(filterOptions(options, "zzz")).toEqual([]);
});

test("a heading row comes before each run of one group", () => {
  const entries = menuEntries(options);
  expect(entries.map((e) => (e.kind === "group" ? `# ${e.text}` : e.option.value))).toEqual([
    "# Samplers",
    "euler",
    "dpmpp_2m",
    "# Schedulers",
    "karras",
    "plain",
  ]);
});

test("a group that returns after another gets a new heading with its own id", () => {
  const entries = menuEntries<string>([
    { value: "a", label: "A", group: "G" },
    { value: "b", label: "B", group: "H" },
    { value: "c", label: "C", group: "G" },
  ]);
  const ids = entries.flatMap((e) => (e.kind === "group" ? [e.id] : []));
  expect(ids).toHaveLength(3);
  expect(new Set(ids).size).toBe(3);
});
