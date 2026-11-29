// A self-contained block of content: radius 20, layer-2 background, a hairline border, no shadow.
// Spec: docs/DESIGN.md "Card".

import type { HTMLAttributes, KeyboardEvent, ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./Card.module.css";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** Inner padding: 0, 12 or 16. Default `md`. */
  padding?: "none" | "sm" | "md";
  /** Hover background and pointer; use with `onClick`. The card then acts as a button. */
  interactive?: boolean;
  /** Draws the border in the accent colour. */
  selected?: boolean;
}

/**
 * Draw a card.
 * @param props - the padding, the interactive and selected states, and the div's own attributes.
 * @returns the element.
 */
export function Card({
  padding = "md",
  interactive = false,
  selected = false,
  className,
  onKeyDown,
  children,
  ...rest
}: CardProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    onKeyDown?.(event);
    if (!interactive || event.defaultPrevented || event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.currentTarget.click();
    }
  };
  return (
    <div
      {...(interactive ? { role: "button", tabIndex: 0 } : {})}
      {...rest}
      className={cx(
        styles.root,
        styles[padding],
        interactive && styles.interactive,
        selected && styles.selected,
        className,
      )}
      onKeyDown={handleKeyDown}
    >
      {children}
    </div>
  );
}

export interface CardHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** Controls at the right, usually buttons. */
  actions?: ReactNode;
  className?: string | undefined;
}

/**
 * Draw the top line of a card: a title, a description and actions.
 * @param props - the texts and the actions.
 * @returns the element.
 */
export function CardHeader({ title, description, actions, className }: CardHeaderProps) {
  return (
    <div className={cx(styles.header, className)}>
      <div className={styles.headerText}>
        <p className={styles.title}>{title}</p>
        {description != null && <p className={styles.description}>{description}</p>}
      </div>
      {actions != null && <div className={styles.actions}>{actions}</div>}
    </div>
  );
}
