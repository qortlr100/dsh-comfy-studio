// The placeholder a view shows where its content would be: nothing made yet, nothing matches.
// Spec: docs/DESIGN.md "EmptyState".

import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./EmptyState.module.css";

export interface EmptyStateProps {
  /** One line that says what is missing. */
  title: string;
  /** What the user can do about it. */
  description?: ReactNode;
  /** A 20px icon above the title. */
  icon?: ReactNode;
  /** The one action that fills the place, usually a `Button`. */
  action?: ReactNode;
  /** `page` centres in the whole view; `inline` sits inside a card or a list. Default `page`. */
  variant?: "page" | "inline";
  className?: string | undefined;
}

/**
 * Draw an empty-place message.
 * @param props - the message, an optional icon and action.
 * @returns the element.
 */
export function EmptyState({
  title,
  description,
  icon,
  action,
  variant = "page",
  className,
}: EmptyStateProps) {
  return (
    <div className={cx(styles.root, variant === "inline" && styles.inline, className)}>
      {icon != null && <span className={styles.icon}>{icon}</span>}
      <p className={styles.title}>{title}</p>
      {description != null && <p className={styles.description}>{description}</p>}
      {action != null && <div className={styles.action}>{action}</div>}
    </div>
  );
}
