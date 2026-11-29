// The arithmetic of NumberField: parsing what the user typed, clamping, and stepping without
// floating-point drift. Pure, so it is unit tested; the part only draws it.

/** The limits a number is held to. */
export interface NumberLimits {
  min?: number | undefined;
  max?: number | undefined;
  /** Round to a whole number. */
  integer?: boolean | undefined;
  /** The step of the arrow keys and buttons; its decimals set the precision. Default 1. */
  step?: number | undefined;
}

const NUMBER_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)$/;

/**
 * Read a number from typed text.
 * @param text - what the input holds.
 * @returns the number, or `null` for an empty or unfinished text (`""`, `"-"`, `"1e"`, `"abc"`).
 */
export function parseNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!NUMBER_TEXT.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/**
 * Count the decimal places of a number, as it prints.
 * @param value - a finite number.
 * @returns 0 for a whole number, else the digits after the point (`0.25` gives 2).
 */
export function decimalPlaces(value: number): number {
  const text = String(value);
  const [mantissa = "", exponent = "0"] = text.split("e");
  const fraction = mantissa.split(".")[1]?.length ?? 0;
  return Math.max(0, fraction - Number(exponent));
}

function roundTo(value: number, places: number): number {
  // toFixed accepts 0..100; a longer tail is float noise anyway.
  return Number(value.toFixed(Math.min(places, 20)));
}

/**
 * Hold a number to its limits.
 * @param value - the number to hold.
 * @param limits - `min`, `max`, `integer`; `step` only fixes the float noise to its decimals.
 * @returns the number rounded (when `integer`), moved into `[min, max]`, and free of float noise.
 */
export function clampNumber(value: number, limits: NumberLimits = {}): number {
  const { min, max, integer = false } = limits;
  let result = integer ? Math.round(value) : value;
  if (min !== undefined && result < min) result = integer ? Math.ceil(min) : min;
  if (max !== undefined && result > max) result = integer ? Math.floor(max) : max;
  // Drop the noise of binary floats (0.30000000000000004) without cutting real decimals.
  const places = Math.max(decimalPlaces(limits.step ?? 1), decimalPlaces(result));
  return roundTo(result, Math.min(places, 12));
}

/**
 * Move a number one step up or down.
 * @param value - the current number; `null` starts from 0 (held to the limits).
 * @param direction - `1` up, `-1` down.
 * @param limits - the limits and the step.
 * @param big - ten steps at once (Shift).
 * @returns the new number, held to the limits, with the decimals of the step (or of the value).
 */
export function stepNumber(
  value: number | null,
  direction: 1 | -1,
  limits: NumberLimits = {},
  big = false,
): number {
  const step = limits.step ?? 1;
  const base = clampNumber(value ?? 0, limits);
  const places = Math.max(decimalPlaces(step), decimalPlaces(base));
  const moved = roundTo(base + direction * step * (big ? 10 : 1), places);
  return clampNumber(moved, limits);
}
