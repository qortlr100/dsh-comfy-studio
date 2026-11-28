/**
 * Numbers in ffmpeg command lines. `String(n)` prints a tiny or huge number in exponent notation (`1e-7`, `1e+21`),
 * which ffmpeg's time and expression parsers do not all read the same way, so every number an operation puts into an
 * argument goes through {@link num}.
 *
 * @module @cs/media/argv
 */

/** Decimal places kept: a microsecond for times, far below a pixel for crop fractions. */
const PLACES = 6;

/**
 * @param value - a finite number.
 * @returns it in fixed notation with at most six decimals and no trailing zeros: `0.000001`, `1000000000000000000000`.
 * @throws RangeError for NaN and the infinities, which no command takes.
 */
export function num(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError(`${String(value)} is not a finite number.`);
  // toFixed switches to exponent notation from 1e21 on; such a number is an integer, which BigInt prints whole.
  if (Math.abs(value) >= 1e21) return BigInt(value).toString();
  const fixed = value.toFixed(PLACES).replace(/\.?0+$/, "");
  return fixed === "-0" ? "0" : fixed;
}
