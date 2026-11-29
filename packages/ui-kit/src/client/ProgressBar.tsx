// A bar for progress that has a measure (`value` 0 to 1) or, without `value`, one that does not.
// Spec: docs/DESIGN.md "ProgressBar".

import type { CSSProperties } from "react";
import { cx } from "./cx.ts";
import styles from "./ProgressBar.module.css";

export interface ProgressBarProps {
  /** The done part, 0 to 1. Without it the bar moves without a measure. */
  value?: number | undefined;
  /** The accessible name. */
  label: string;
  tone?: "default" | "success" | "error";
  className?: string | undefined;
  /** Test handles and the like, put on the root element. */
  [data: `data-${string}`]: string | undefined;
}

function fillStyle(percent: number): CSSProperties {
  const style: CSSProperties & Record<string, string | number | undefined> = {};
  style["--cs-progress"] = `${percent}%`;
  return style;
}

/**
 * Draw a progress bar.
 * @param props - the value, the accessible name and the tone.
 * @returns the element.
 */
export function ProgressBar({
  value,
  label,
  tone = "default",
  className,
  ...rest
}: ProgressBarProps) {
  const percent = value == null ? null : Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div
      {...rest}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
      className={cx(
        styles.root,
        tone === "success" && styles.success,
        tone === "error" && styles.error,
        className,
      )}
    >
      <div
        className={cx(styles.fill, percent == null && styles.indeterminate)}
        {...(percent != null ? { style: fillStyle(percent) } : {})}
      />
    </div>
  );
}
