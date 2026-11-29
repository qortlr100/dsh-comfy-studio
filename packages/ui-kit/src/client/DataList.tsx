// A list of names and values, such as the facts of an asset or the detail of a record.
// Spec: docs/DESIGN.md "DataList".

import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./DataList.module.css";

export interface DataListItem {
  label: ReactNode;
  value: ReactNode;
}

export interface DataListProps {
  items: readonly DataListItem[];
  /** `row` puts the name in a fixed-width column (`--cs-data-list-label-width`, default 96px) with the value beside it; `stack` puts the value under the name. Default `row`. */
  layout?: "row" | "stack";
  className?: string | undefined;
  /** Test handles and the like, put on the root element. */
  [data: `data-${string}`]: string | undefined;
}

/**
 * Draw a list of names and values.
 * @param props - the items and the layout.
 * @returns the element.
 */
export function DataList({ items, layout = "row", className, ...rest }: DataListProps) {
  return (
    <dl
      {...rest}
      className={cx(styles.root, layout === "row" ? styles.row : styles.stack, className)}
    >
      {items.map((item, index) => (
        <div key={index} className={styles.item}>
          <dt className={styles.label}>{item.label}</dt>
          <dd className={styles.value}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
