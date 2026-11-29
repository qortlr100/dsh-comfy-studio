import { expect, test } from "vitest";
import { flattenTree, moveFocus } from "./tree.ts";
import type { TreeNode } from "./tree.ts";

const nodes: TreeNode[] = [
  {
    id: "a",
    label: "A",
    children: [
      { id: "a1", label: "A1", children: [{ id: "a1x", label: "A1x" }] },
      { id: "a2", label: "A2", disabled: true },
      { id: "a3", label: "A3" },
    ],
  },
  { id: "b", label: "B", children: [] },
  { id: "c", label: "C" },
];

test("flattenTree lists children only of expanded nodes", () => {
  expect(flattenTree(nodes, new Set()).map((row) => row.node.id)).toEqual(["a", "b", "c"]);
  const rows = flattenTree(nodes, new Set(["a", "a1"]));
  expect(rows.map((row) => row.node.id)).toEqual(["a", "a1", "a1x", "a2", "a3", "b", "c"]);
  expect(rows.map((row) => row.depth)).toEqual([0, 1, 2, 1, 1, 0, 0]);
  expect(rows.map((row) => row.parentId)).toEqual([null, "a", "a1", "a", "a", null, null]);
  expect(rows.map((row) => row.hasChildren)).toEqual([
    true,
    true,
    false,
    false,
    false,
    false,
    false,
  ]);
  expect(rows.map((row) => row.expanded)).toEqual([true, true, false, false, false, false, false]);
});

test("flattenTree ignores expansion of a node without children", () => {
  const rows = flattenTree(nodes, new Set(["b", "c"]));
  expect(rows.every((row) => !row.expanded)).toBe(true);
});

test("ArrowDown and ArrowUp skip disabled rows and stop at the edges", () => {
  const rows = flattenTree(nodes, new Set(["a"]));
  expect(moveFocus(rows, "a1", "ArrowDown")).toEqual({ focusId: "a3" });
  expect(moveFocus(rows, "a3", "ArrowUp")).toEqual({ focusId: "a1" });
  expect(moveFocus(rows, "c", "ArrowDown")).toBeNull();
  expect(moveFocus(rows, "a", "ArrowUp")).toBeNull();
});

test("Home and End go to the first and last enabled rows", () => {
  const rows = flattenTree(nodes, new Set(["a"]));
  expect(moveFocus(rows, "a3", "Home")).toEqual({ focusId: "a" });
  expect(moveFocus(rows, "a", "End")).toEqual({ focusId: "c" });
  const disabledEdges = flattenTree(
    [
      { id: "x", label: "x", disabled: true },
      { id: "y", label: "y" },
      { id: "z", label: "z", disabled: true },
    ],
    new Set(),
  );
  expect(moveFocus(disabledEdges, "y", "Home")).toEqual({ focusId: "y" });
  expect(moveFocus(disabledEdges, "y", "End")).toEqual({ focusId: "y" });
});

test("ArrowRight opens a closed parent, then enters it; a leaf does nothing", () => {
  const closed = flattenTree(nodes, new Set());
  expect(moveFocus(closed, "a", "ArrowRight")).toEqual({ focusId: "a", expand: true });
  const open = flattenTree(nodes, new Set(["a"]));
  expect(moveFocus(open, "a", "ArrowRight")).toEqual({ focusId: "a1" });
  expect(moveFocus(open, "a3", "ArrowRight")).toBeNull();
  expect(moveFocus(open, "c", "ArrowRight")).toBeNull();
});

test("ArrowRight does not enter a disabled first child", () => {
  const rows = flattenTree(
    [{ id: "p", label: "p", children: [{ id: "k", label: "k", disabled: true }] }],
    new Set(["p"]),
  );
  expect(moveFocus(rows, "p", "ArrowRight")).toBeNull();
});

test("ArrowLeft closes an open parent, else moves to the parent", () => {
  const open = flattenTree(nodes, new Set(["a", "a1"]));
  expect(moveFocus(open, "a1", "ArrowLeft")).toEqual({ focusId: "a1", collapse: true });
  expect(moveFocus(open, "a1x", "ArrowLeft")).toEqual({ focusId: "a1" });
  expect(moveFocus(open, "a3", "ArrowLeft")).toEqual({ focusId: "a" });
  expect(moveFocus(open, "c", "ArrowLeft")).toBeNull();
});

test("other keys and unknown rows do nothing", () => {
  const rows = flattenTree(nodes, new Set());
  expect(moveFocus(rows, "a", "x")).toBeNull();
  expect(moveFocus(rows, "nope", "ArrowDown")).toBeNull();
});
