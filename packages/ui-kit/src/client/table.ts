// Pure sorting helpers of Table: the next sort after a header click, and a stable sort of rows.
// The table draws rows in the order it is given; the caller sorts with these.

/** The column a table is sorted by and the direction. */
export interface TableSort {
  column: string;
  direction: "asc" | "desc";
}

/** A value a row can be sorted by. `null` and `undefined` always sort last. */
export type SortValue = string | number | null | undefined;

const collator = new Intl.Collator("ko", { numeric: true });

/**
 * The sort after a click on a column header: another column starts ascending, the same column
 * flips its direction.
 * @param current - the sort now, if any.
 * @param column - the clicked column's id.
 * @returns the new sort.
 */
export function nextSort(current: TableSort | null | undefined, column: string): TableSort {
  if (current != null && current.column === column) {
    return { column, direction: current.direction === "asc" ? "desc" : "asc" };
  }
  return { column, direction: "asc" };
}

function isMissing(value: SortValue): value is null | undefined {
  return value == null || (typeof value === "number" && Number.isNaN(value));
}

function compareValues(a: string | number, b: string | number): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return collator.compare(String(a), String(b));
}

/**
 * Sort rows by one value of each. Strings compare in Korean order with digit runs as numbers,
 * numbers compare as numbers, missing values sort last in both directions, and equal rows keep
 * their order.
 * @param rows - the rows; not changed.
 * @param sort - the sort, or `null` for the given order.
 * @param valueOf - the value of a row for a column id.
 * @returns a new array.
 */
export function sortRows<Row>(
  rows: readonly Row[],
  sort: TableSort | null | undefined,
  valueOf: (row: Row, column: string) => SortValue,
): Row[] {
  if (sort == null) return [...rows];
  const sign = sort.direction === "asc" ? 1 : -1;
  const present: { row: Row; index: number; value: string | number }[] = [];
  const missing: Row[] = [];
  rows.forEach((row, index) => {
    const value = valueOf(row, sort.column);
    if (isMissing(value)) missing.push(row);
    else present.push({ row, index, value });
  });
  present.sort((a, b) => {
    const order = compareValues(a.value, b.value);
    return order === 0 ? a.index - b.index : order * sign;
  });
  return [...present.map((entry) => entry.row), ...missing];
}
