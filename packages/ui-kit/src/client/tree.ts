// Pure helpers of Tree: the visible rows of a tree and where a key moves the focus.

import type { ReactNode } from "react";

/** A node of a tree. */
export interface TreeNode {
  id: string;
  label: string;
  /** A 16px icon before the label. */
  icon?: ReactNode;
  /** A number at the right of the row. */
  count?: number;
  children?: readonly TreeNode[];
  disabled?: boolean;
}

/** One visible row of a tree. */
export interface TreeRow {
  node: TreeNode;
  /** 0 for a root. */
  depth: number;
  parentId: string | null;
  hasChildren: boolean;
  expanded: boolean;
}

/** What a key does: the row to focus and whether the focused row opens or closes. */
export interface FocusMove {
  focusId: string;
  expand?: boolean;
  collapse?: boolean;
}

/**
 * List the rows a tree shows, in order: a node's children follow it only when it is expanded.
 * @param nodes - the roots.
 * @param expanded - the ids of the expanded nodes.
 * @returns the visible rows.
 */
export function flattenTree(nodes: readonly TreeNode[], expanded: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (level: readonly TreeNode[], depth: number, parentId: string | null): void => {
    for (const node of level) {
      const hasChildren = node.children != null && node.children.length > 0;
      const isExpanded = hasChildren && expanded.has(node.id);
      rows.push({ node, depth, parentId, hasChildren, expanded: isExpanded });
      if (isExpanded && node.children != null) walk(node.children, depth + 1, node.id);
    }
  };
  walk(nodes, 0, null);
  return rows;
}

/**
 * Decide what a navigation key does. Disabled rows are skipped by the arrows, Home and End.
 * ArrowRight opens a closed parent, else moves to its first child; ArrowLeft closes an open
 * parent, else moves to the parent.
 * @param rows - the visible rows, from `flattenTree`.
 * @param currentId - the focused row's id.
 * @param key - a `KeyboardEvent.key` value.
 * @returns the move, or `null` when the key does nothing here.
 */
export function moveFocus(
  rows: readonly TreeRow[],
  currentId: string,
  key: string,
): FocusMove | null {
  const index = rows.findIndex((row) => row.node.id === currentId);
  const current = rows[index];
  if (current == null) return null;
  const enabled = (row: TreeRow): boolean => row.node.disabled !== true;
  const step = (from: number, delta: 1 | -1): FocusMove | null => {
    for (let i = from + delta; i >= 0 && i < rows.length; i += delta) {
      const row = rows[i];
      if (row != null && enabled(row)) return { focusId: row.node.id };
    }
    return null;
  };
  switch (key) {
    case "ArrowDown":
      return step(index, 1);
    case "ArrowUp":
      return step(index, -1);
    case "Home":
      return step(-1, 1);
    case "End":
      return step(rows.length, -1);
    case "ArrowRight": {
      if (!current.hasChildren) return null;
      if (!current.expanded) return { focusId: currentId, expand: true };
      const child = rows[index + 1];
      return child != null && child.parentId === currentId && enabled(child)
        ? { focusId: child.node.id }
        : null;
    }
    case "ArrowLeft": {
      if (current.expanded) return { focusId: currentId, collapse: true };
      if (current.parentId == null) return null;
      return { focusId: current.parentId };
    }
    default:
      return null;
  }
}
