// A data table: real table markup, a sticky header row, sortable columns, clickable rows.
// It draws rows in the order given; sorting is the caller's (`sortRows`).
// Spec: docs/DESIGN.md "Table".

import {
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
} from "@deepseek-ai/dsh-client-ui-primitives";
import type { KeyboardEvent, ReactNode } from "react";
import { cx } from "./cx.ts";
import { nextSort } from "./table.ts";
import type { TableSort } from "./table.ts";
import { strings } from "./strings.ts";
import styles from "./Table.module.css";

export interface TableColumn<Row> {
  id: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  /** A CSS width such as `120px` or `20%`. Without one the column shares the rest. */
  width?: string;
  align?: "start" | "end";
  sortable?: boolean;
}

export type { TableSort };

export interface TableProps<Row> {
  columns: readonly TableColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  "aria-label": string;
  /** The sort the rows are in. The table only shows it. */
  sort?: TableSort | null;
  /** A click on a sortable header: another column asks `asc`, the same column flips. */
  onSortChange?: (sort: TableSort) => void;
  selectedKey?: string | null;
  /** Makes rows clickable; Enter on a focused row does the same. */
  onRowClick?: (row: Row) => void;
  /** Row height 28 instead of 36. */
  dense?: boolean;
  /** Shown below the table when `rows` is empty. */
  empty?: ReactNode;
  className?: string | undefined;
  /** Test handles and the like, put on the root element. */
  [data: `data-${string}`]: string | undefined;
}

function ariaSort(
  sortable: boolean | undefined,
  id: string,
  sort: TableSort | null | undefined,
): "ascending" | "descending" | "none" | undefined {
  if (sortable !== true) return undefined;
  if (sort == null || sort.column !== id) return "none";
  return sort.direction === "asc" ? "ascending" : "descending";
}

/**
 * Draw a table.
 * @param props - the columns, the rows in the order to show, and the sort and selection state.
 * @returns the element.
 */
export function Table<Row>({
  columns,
  rows,
  rowKey,
  "aria-label": ariaLabel,
  sort,
  onSortChange,
  selectedKey,
  onRowClick,
  dense = false,
  empty,
  className,
  ...rest
}: TableProps<Row>) {
  const handleRowKeyDown = (event: KeyboardEvent<HTMLTableRowElement>, row: Row): void => {
    if (event.key === "Enter" && event.target === event.currentTarget) {
      event.preventDefault();
      onRowClick?.(row);
    }
  };
  return (
    <div {...rest} className={cx(styles.root, dense && styles.dense, className)}>
      <table className={styles.table} aria-label={ariaLabel}>
        <colgroup>
          {columns.map((column) => (
            <col
              key={column.id}
              {...(column.width != null ? { style: { width: column.width } } : {})}
            />
          ))}
        </colgroup>
        <thead className={styles.head}>
          <tr className={styles.headRow}>
            {columns.map((column) => {
              const active = sort != null && sort.column === column.id;
              return (
                <th
                  key={column.id}
                  scope="col"
                  className={cx(styles.th, column.align === "end" && styles.end)}
                  aria-sort={ariaSort(column.sortable, column.id, sort)}
                  data-cs-table-column={column.id}
                >
                  {column.sortable === true ? (
                    <button
                      type="button"
                      className={cx(styles.sortButton, column.align === "end" && styles.sortEnd)}
                      title={
                        active
                          ? sort.direction === "asc"
                            ? strings.table.sortAscending
                            : strings.table.sortDescending
                          : undefined
                      }
                      onClick={() => {
                        onSortChange?.(nextSort(sort, column.id));
                      }}
                    >
                      <span className={styles.headerText}>{column.header}</span>
                      <span className={cx(styles.sortIcon, active && styles.sortIconActive)}>
                        {active && sort.direction === "desc" ? (
                          <IconChevronDownOutlineRegular size={12} />
                        ) : (
                          <IconChevronUpOutlineRegular size={12} />
                        )}
                      </span>
                    </button>
                  ) : (
                    <span className={styles.headerText}>{column.header}</span>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const key = rowKey(row);
            const clickable = onRowClick != null;
            const selected = selectedKey != null && selectedKey === key;
            return (
              <tr
                key={key}
                className={cx(
                  styles.row,
                  clickable && styles.clickable,
                  selected && styles.selected,
                )}
                data-cs-table-row={key}
                {...(clickable
                  ? {
                      tabIndex: 0,
                      onClick: () => {
                        onRowClick(row);
                      },
                      onKeyDown: (event: KeyboardEvent<HTMLTableRowElement>) => {
                        handleRowKeyDown(event, row);
                      },
                    }
                  : {})}
                {...(selectedKey !== undefined ? { "aria-selected": selected } : {})}
              >
                {columns.map((column) => (
                  <td
                    key={column.id}
                    className={cx(styles.td, column.align === "end" && styles.end)}
                  >
                    {column.cell(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 && <div className={styles.empty}>{empty ?? strings.table.empty}</div>}
    </div>
  );
}
