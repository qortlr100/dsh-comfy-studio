// A turning ring for waiting that has no measure.
// Spec: docs/DESIGN.md "Spinner".

import { cx } from "./cx.ts";
import { strings } from "./strings.ts";
import styles from "./Spinner.module.css";

export interface SpinnerProps {
  /** Ring diameter in px. Default 16. */
  size?: 14 | 16 | 20;
  /** The accessible name. Default `strings.spinner.loading`. */
  label?: string;
  className?: string | undefined;
  /** Test handles and the like, put on the root element. */
  [data: `data-${string}`]: string | undefined;
}

const SIZE_CLASS = { 14: styles.s14, 16: styles.s16, 20: styles.s20 } as const;

/**
 * Draw a spinner.
 * @param props - the size and the accessible name.
 * @returns the element.
 */
export function Spinner({
  size = 16,
  label = strings.spinner.loading,
  className,
  ...rest
}: SpinnerProps) {
  return (
    <span
      {...rest}
      role="status"
      aria-label={label}
      className={cx(styles.root, SIZE_CLASS[size], className)}
    />
  );
}
