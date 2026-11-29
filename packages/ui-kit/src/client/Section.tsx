// A titled area inside a view. Not a card: it has no surface of its own.
// Spec: docs/DESIGN.md "Section".

import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./Section.module.css";

export interface SectionProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  title: ReactNode;
  description?: ReactNode;
  /** Controls at the right of the title, usually buttons. */
  actions?: ReactNode;
  children: ReactNode;
  className?: string | undefined;
}

/**
 * Draw a titled area.
 * @param props - the heading, the optional description and actions, and the content.
 * @returns the element.
 */
export function Section({
  title,
  description,
  actions,
  children,
  className,
  ...rest
}: SectionProps) {
  return (
    <section {...rest} className={cx(styles.root, className)}>
      <div className={styles.head}>
        <div className={styles.headText}>
          <h3 className={styles.title}>{title}</h3>
          {description != null && <p className={styles.description}>{description}</p>}
        </div>
        {actions != null && <div className={styles.actions}>{actions}</div>}
      </div>
      <div className={styles.body}>{children}</div>
    </section>
  );
}
