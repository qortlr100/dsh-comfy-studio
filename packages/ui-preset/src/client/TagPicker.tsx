// A row of toggle chips: each option is on or off, and a click flips it. Used by the editor's
// "맥락" section for the model families, the roles and the kinds. A button with `aria-pressed`
// is the whole control, so the keyboard and a screen reader get it for free.
// Test handles: `data-cs-preset-context="<field>"` on the group, `data-cs-preset-chip="<value>"`
// on each chip.

import type { ReactNode } from "react";
import { cx } from "@cs/ui-kit";
import styles from "./TagPicker.module.css";

/** One chip. */
export interface TagOption {
  readonly value: string;
  readonly label: string;
}

export interface TagPickerProps {
  /** The field's name, for the handle and the group label. */
  field: string;
  /** The group's accessible name. */
  label: string;
  options: readonly TagOption[];
  selected: readonly string[];
  disabled: boolean;
  onToggle: (value: string) => void;
}

/**
 * Draw the chips.
 * @param props - the field, the options, which are on, and the toggle.
 * @returns the element.
 */
export function TagPicker({
  field,
  label,
  options,
  selected,
  disabled,
  onToggle,
}: TagPickerProps): ReactNode {
  return (
    <div className={styles.root} role="group" aria-label={label} data-cs-preset-context={field}>
      {options.map((option) => {
        const on = selected.includes(option.value);
        return (
          <button
            key={option.value}
            type="button"
            className={cx(styles.chip, on && styles.on)}
            aria-pressed={on}
            disabled={disabled}
            data-cs-preset-chip={option.value}
            onClick={() => {
              onToggle(option.value);
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
