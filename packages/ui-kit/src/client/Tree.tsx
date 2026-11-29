// A tree of rows that open and close, such as a folder tree. One row is selected at a time.
// Keyboard: arrows move, Right opens or enters, Left closes or leaves, Home and End jump,
// Enter and Space select. Focus is roving: one row is in the tab order.
// Spec: docs/DESIGN.md "Tree".

import { IconChevronRightOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import { useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent, ReactNode } from "react";
import { cx } from "./cx.ts";
import { strings } from "./strings.ts";
import styles from "./Tree.module.css";
import { flattenTree, moveFocus } from "./tree.ts";
import type { TreeNode, TreeRow } from "./tree.ts";

export type { TreeNode };

export interface TreeProps {
  nodes: readonly TreeNode[];
  "aria-label": string;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  /** Controlled open nodes. Without it the tree keeps its own, starting at `defaultExpandedIds`. */
  expandedIds?: readonly string[];
  onExpandedChange?: (ids: string[]) => void;
  defaultExpandedIds?: readonly string[];
  /** Content at the right of a row, shown while the row is hovered or has focus. */
  renderActions?: (node: TreeNode) => ReactNode;
  className?: string | undefined;
  /** Test handles and the like, put on the root element. */
  [data: `data-${string}`]: string | undefined;
}

function depthStyle(depth: number): CSSProperties {
  const style: CSSProperties & Record<string, string | number | undefined> = {};
  style["--cs-tree-depth"] = depth;
  return style;
}

/**
 * Draw a tree.
 * @param props - the nodes, the selection, and the open nodes (controlled or not).
 * @returns the element.
 */
export function Tree({
  nodes,
  "aria-label": ariaLabel,
  selectedId,
  onSelect,
  expandedIds,
  onExpandedChange,
  defaultExpandedIds,
  renderActions,
  className,
  ...rest
}: TreeProps) {
  const [ownExpanded, setOwnExpanded] = useState<readonly string[]>(defaultExpandedIds ?? []);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const rowElements = useRef(new Map<string, HTMLDivElement>());
  const expanded = expandedIds ?? ownExpanded;
  const rows = flattenTree(nodes, new Set(expanded));

  const tabbableId = ((): string | null => {
    const usable = (id: string | null | undefined): id is string =>
      id != null && rows.some((row) => row.node.id === id && row.node.disabled !== true);
    if (usable(focusedId)) return focusedId;
    if (usable(selectedId)) return selectedId;
    return rows.find((row) => row.node.disabled !== true)?.node.id ?? null;
  })();

  const setExpanded = (ids: string[]): void => {
    if (expandedIds === undefined) setOwnExpanded(ids);
    onExpandedChange?.(ids);
  };
  const toggle = (id: string, open: boolean): void => {
    const without = expanded.filter((entry) => entry !== id);
    setExpanded(open ? [...without, id] : without);
  };
  const focusRow = (id: string): void => {
    setFocusedId(id);
    rowElements.current.get(id)?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>, row: TreeRow): void => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (row.node.disabled !== true) onSelect?.(row.node.id);
      return;
    }
    const move = moveFocus(rows, row.node.id, event.key);
    if (move == null) return;
    event.preventDefault();
    if (move.expand === true) toggle(row.node.id, true);
    if (move.collapse === true) toggle(row.node.id, false);
    if (move.focusId !== row.node.id) focusRow(move.focusId);
  };

  const handleToggleClick = (event: MouseEvent<HTMLSpanElement>, row: TreeRow): void => {
    event.stopPropagation();
    if (row.node.disabled === true) return;
    focusRow(row.node.id);
    toggle(row.node.id, !row.expanded);
  };

  return (
    <div {...rest} className={cx(styles.root, className)} role="tree" aria-label={ariaLabel}>
      {rows.map((row) => {
        const { node } = row;
        const disabled = node.disabled === true;
        const selected = selectedId === node.id;
        return (
          <div
            key={node.id}
            ref={(element) => {
              if (element != null) rowElements.current.set(node.id, element);
              else rowElements.current.delete(node.id);
            }}
            role="treeitem"
            className={cx(styles.row, selected && styles.selected, disabled && styles.disabled)}
            style={depthStyle(row.depth)}
            tabIndex={node.id === tabbableId ? 0 : -1}
            aria-level={row.depth + 1}
            aria-selected={selected}
            aria-disabled={disabled || undefined}
            aria-expanded={row.hasChildren ? row.expanded : undefined}
            data-cs-tree-id={node.id}
            onFocus={(event) => {
              if (event.target === event.currentTarget) setFocusedId(node.id);
            }}
            onClick={() => {
              if (disabled) return;
              setFocusedId(node.id);
              onSelect?.(node.id);
            }}
            onKeyDown={(event) => {
              handleKeyDown(event, row);
            }}
          >
            <span
              className={cx(styles.toggle, !row.hasChildren && styles.toggleEmpty)}
              data-cs-tree-toggle={row.hasChildren ? node.id : undefined}
              title={
                row.hasChildren
                  ? row.expanded
                    ? strings.tree.collapse
                    : strings.tree.expand
                  : undefined
              }
              onClick={
                row.hasChildren
                  ? (event) => {
                      handleToggleClick(event, row);
                    }
                  : undefined
              }
            >
              {row.hasChildren && (
                <IconChevronRightOutlineRegular
                  size={12}
                  className={cx(styles.chevron, row.expanded && styles.chevronOpen)}
                />
              )}
            </span>
            {node.icon != null && <span className={styles.icon}>{node.icon}</span>}
            <span className={styles.label}>{node.label}</span>
            {node.count != null && <span className={styles.count}>{node.count}</span>}
            {renderActions != null && (
              <span
                className={styles.actions}
                onClick={(event) => {
                  event.stopPropagation();
                }}
              >
                {renderActions(node)}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
