// A number input that keeps what the user types as text and settles it on blur or Enter, so a
// half-typed "-" or "1." is allowed. Spec: docs/DESIGN.md "NumberField".

import {
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { useState } from "react";
import type { KeyboardEvent } from "react";
import { cx } from "./cx.ts";
import styles from "./NumberField.module.css";
import { clampNumber, parseNumber, stepNumber } from "./number-field.ts";
import type { NumberLimits } from "./number-field.ts";
import { strings } from "./strings.ts";

export interface NumberFieldProps {
  /** The settled number, or `null` for an empty field. */
  value: number | null;
  /** Called when a number is settled (blur, Enter, arrow keys, buttons), never while typing. An emptied field gives `null` when `allowEmpty`, else it goes back to the last value. */
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  /** The arrow keys and buttons move by this much, Shift by ten times. Default 1. */
  step?: number;
  /** Round typed decimals to a whole number. */
  integer?: boolean;
  /** Let the field be emptied. Default false. */
  allowEmpty?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  placeholder?: string;
  id?: string;
  "aria-label"?: string;
  className?: string | undefined;
  /** Test handles and the like land on the root. */
  [key: `data-${string}`]: string | undefined;
}

/**
 * Draw a number input with stepper buttons.
 * @param props - the number, its limits and the settle callback.
 * @returns the element.
 */
export function NumberField({
  value,
  onChange,
  min,
  max,
  step = 1,
  integer = false,
  allowEmpty = false,
  disabled = false,
  invalid = false,
  placeholder,
  id,
  "aria-label": ariaLabel,
  className,
  ...rest
}: NumberFieldProps) {
  // `null` means the input shows the settled value; a string is what the user is typing.
  const [draft, setDraft] = useState<string | null>(null);
  const limits: NumberLimits = { min, max, integer, step };
  const text = draft ?? (value === null ? "" : String(value));

  const settle = (): void => {
    if (draft === null) return;
    setDraft(null);
    const parsed = parseNumber(draft);
    if (parsed !== null) {
      const next = clampNumber(parsed, limits);
      if (next !== value) onChange(next);
    } else if (draft.trim() === "" && allowEmpty && value !== null) {
      onChange(null);
    }
  };

  const stepBy = (direction: 1 | -1, big: boolean): void => {
    const current = draft === null ? value : parseNumber(draft);
    setDraft(null);
    const next = stepNumber(current, direction, limits, big);
    if (next !== value) onChange(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      stepBy(event.key === "ArrowUp" ? 1 : -1, event.shiftKey);
    } else if (event.key === "Enter") {
      settle();
    } else if (event.key === "Escape") {
      setDraft(null);
    }
  };

  const atMax = value !== null && max !== undefined && value >= max;
  const atMin = value !== null && min !== undefined && value <= min;

  return (
    <span
      className={cx(styles.root, invalid && styles.invalid, disabled && styles.disabled, className)}
      {...rest}
    >
      <input
        id={id}
        className={styles.input}
        type="text"
        inputMode="decimal"
        role="spinbutton"
        autoComplete="off"
        value={text}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={invalid ? true : undefined}
        aria-valuenow={value ?? undefined}
        aria-valuemin={min}
        aria-valuemax={max}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
        }}
        onBlur={settle}
        onKeyDown={onKeyDown}
      />
      <span className={styles.steppers}>
        <button
          type="button"
          className={styles.stepper}
          tabIndex={-1}
          aria-label={strings.numberField.increase}
          disabled={disabled || atMax}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={(event) => {
            stepBy(1, event.shiftKey);
          }}
        >
          <IconChevronUpOutlineRegular size={10} />
        </button>
        <button
          type="button"
          className={styles.stepper}
          tabIndex={-1}
          aria-label={strings.numberField.decrease}
          disabled={disabled || atMin}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={(event) => {
            stepBy(-1, event.shiftKey);
          }}
        >
          <IconChevronDownOutlineRegular size={10} />
        </button>
      </span>
    </span>
  );
}
