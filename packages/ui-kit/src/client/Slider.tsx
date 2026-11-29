// A range input: the native slider (keyboard, touch, accessibility) drawn with dsh's tokens, with
// the filled part passed in as a local custom property. Spec: docs/DESIGN.md "Slider".

import type { CSSProperties } from "react";
import { cx } from "./cx.ts";
import styles from "./Slider.module.css";

export interface SliderProps {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  /** Default 1. */
  step?: number;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
  /** Show the value to the right of the track. */
  showValue?: boolean;
  /** How the shown value is written. Default `String(value)`. */
  format?: (value: number) => string;
  className?: string | undefined;
  /** Test handles and the like land on the root. */
  [key: `data-${string}`]: string | undefined;
}

/**
 * Draw a range slider.
 * @param props - the value, its range and the change callback.
 * @returns the element.
 */
export function Slider({
  value,
  onChange,
  min,
  max,
  step = 1,
  disabled = false,
  id,
  "aria-label": ariaLabel,
  showValue = false,
  format = String,
  className,
  ...rest
}: SliderProps) {
  const span = max - min;
  const ratio = span > 0 ? Math.min(1, Math.max(0, (value - min) / span)) : 0;
  const style: CSSProperties & Record<"--cs-slider-fill", string> = {
    "--cs-slider-fill": `${String(ratio * 100)}%`,
  };

  return (
    <span className={cx(styles.root, disabled && styles.disabled, className)} {...rest}>
      <input
        id={id}
        className={styles.range}
        style={style}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(event) => {
          onChange(event.currentTarget.valueAsNumber);
        }}
      />
      {showValue && <span className={styles.value}>{format(value)}</span>}
    </span>
  );
}
