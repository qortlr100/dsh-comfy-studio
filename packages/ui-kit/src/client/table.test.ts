import { expect, test } from "vitest";
import { nextSort, sortRows } from "./table.ts";

interface Row {
  id: string;
  name: string | null;
  size: number | null;
}

const valueOf = (row: Row, column: string): string | number | null =>
  column === "name" ? row.name : row.size;

const ids = (rows: readonly Row[]): string => rows.map((row) => row.id).join(",");

test("nextSort starts a new column ascending and flips the same column", () => {
  expect(nextSort(null, "name")).toEqual({ column: "name", direction: "asc" });
  expect(nextSort({ column: "name", direction: "asc" }, "name")).toEqual({
    column: "name",
    direction: "desc",
  });
  expect(nextSort({ column: "name", direction: "desc" }, "name")).toEqual({
    column: "name",
    direction: "asc",
  });
  expect(nextSort({ column: "name", direction: "desc" }, "size")).toEqual({
    column: "size",
    direction: "asc",
  });
});

test("sortRows compares numbers as numbers", () => {
  const rows: Row[] = [
    { id: "a", name: "x", size: 10 },
    { id: "b", name: "y", size: 9 },
    { id: "c", name: "z", size: 100 },
  ];
  expect(ids(sortRows(rows, { column: "size", direction: "asc" }, valueOf))).toBe("b,a,c");
  expect(ids(sortRows(rows, { column: "size", direction: "desc" }, valueOf))).toBe("c,a,b");
});

test("sortRows orders Korean strings and digit runs numerically", () => {
  const rows: Row[] = [
    { id: "a", name: "파일 10", size: 1 },
    { id: "b", name: "나무", size: 1 },
    { id: "c", name: "파일 2", size: 1 },
    { id: "d", name: "가지", size: 1 },
  ];
  expect(ids(sortRows(rows, { column: "name", direction: "asc" }, valueOf))).toBe("d,b,c,a");
  expect(ids(sortRows(rows, { column: "name", direction: "desc" }, valueOf))).toBe("a,c,b,d");
});

test("sortRows puts missing values last in both directions", () => {
  const rows: Row[] = [
    { id: "a", name: null, size: null },
    { id: "b", name: "b", size: 2 },
    { id: "c", name: "c", size: null },
    { id: "d", name: "a", size: 1 },
  ];
  expect(ids(sortRows(rows, { column: "size", direction: "asc" }, valueOf))).toBe("d,b,a,c");
  expect(ids(sortRows(rows, { column: "size", direction: "desc" }, valueOf))).toBe("b,d,a,c");
});

test("sortRows is stable and does not change its input", () => {
  const rows: Row[] = [
    { id: "a", name: "same", size: 1 },
    { id: "b", name: "same", size: 1 },
    { id: "c", name: "same", size: 1 },
  ];
  const copy = [...rows];
  expect(ids(sortRows(rows, { column: "name", direction: "desc" }, valueOf))).toBe("a,b,c");
  expect(rows).toEqual(copy);
  const same = sortRows(rows, null, valueOf);
  expect(same).toEqual(rows);
  expect(same).not.toBe(rows);
});
