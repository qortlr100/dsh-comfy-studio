// The frame of one showcase section: a title and the samples of one part.

import type { ReactNode } from "react";
import styles from "./Showcase.module.css";

export interface ShowcaseSectionProps {
  /** The section's test handle: `data-cs-kit-section`. Lower-case part name, such as `select`. */
  name: string;
  /** The part's name as written in code, such as `Select`. */
  title: string;
  children: ReactNode;
}

/**
 * Frame the samples of one part.
 * @param props - the handle, the title and the samples.
 * @returns the section.
 */
export function ShowcaseSection({ name, title, children }: ShowcaseSectionProps) {
  return (
    <section className={styles.section} data-cs-kit-section={name}>
      <h4 className={styles.sectionTitle}>{title}</h4>
      <div className={styles.samples}>{children}</div>
    </section>
  );
}

export interface SampleValueProps {
  /** The value's test handle: `data-cs-kit-value`. */
  name: string;
  children: ReactNode;
}

/**
 * Print a part's current value as text, for the reader and for the integration tests.
 * @param props - the handle and the value.
 * @returns the element.
 */
export function SampleValue({ name, children }: SampleValueProps) {
  return (
    <code className={styles.value} data-cs-kit-value={name}>
      {children}
    </code>
  );
}
