// The frame of one form control: a label, the control, and a hint or an error line.
// Spec: docs/DESIGN.md "Field".

import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./Field.module.css";

export interface FieldProps extends Omit<HTMLAttributes<HTMLElement>, "children" | "className"> {
  /** The label text. */
  label: ReactNode;
  /** The `id` of the control. Without it the label wraps the control, so a click on the label still reaches it. */
  htmlFor?: string;
  /** A quiet line under the control. */
  hint?: ReactNode;
  /** Replaces the hint, in the error colour, announced as an alert. */
  error?: ReactNode;
  /** Marks the label with a required sign. */
  required?: boolean;
  /** `stack` puts the label above; `row` puts it to the left in a column as wide as `--cs-field-label-width` (default 120px). Default `stack`. */
  layout?: "stack" | "row";
  className?: string | undefined;
  /** The control. */
  children: ReactNode;
}

/**
 * Draw a labelled control with its hint or error line.
 * @param props - the label, the control and the lines around it; other attributes land on the root.
 * @returns the element.
 */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  required = false,
  layout = "stack",
  className,
  children,
  ...rest
}: FieldProps) {
  const labelContent = (
    <>
      {label}
      {required && (
        <span className={styles.required} aria-hidden="true">
          {" *"}
        </span>
      )}
    </>
  );
  const message =
    error != null ? (
      <span className={cx(styles.message, styles.error)} role="alert">
        {error}
      </span>
    ) : hint != null ? (
      <span className={styles.message}>{hint}</span>
    ) : null;
  const rootClass = cx(styles.root, layout === "row" && styles.row, className);

  if (htmlFor !== undefined) {
    return (
      <div className={rootClass} {...rest}>
        <label className={styles.label} htmlFor={htmlFor}>
          {labelContent}
        </label>
        <span className={styles.control}>{children}</span>
        {message}
      </div>
    );
  }
  // No id to point at: the root is the label, so the control inside is the label's control.
  return (
    <label className={rootClass} {...rest}>
      <span className={styles.label}>{labelContent}</span>
      <span className={styles.control}>{children}</span>
      {message}
    </label>
  );
}
