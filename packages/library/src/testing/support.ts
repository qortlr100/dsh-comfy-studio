/**
 * Test assertion helpers for `@cs/library`.
 *
 * @module @cs/library/testing/support
 */

export function defined<T>(value: T | undefined | null, what = "value"): T {
  if (value === undefined || value === null) throw new Error(`Expected ${what} to be defined`);
  return value;
}

export function asError<T extends Error>(value: unknown, type: new (...args: never[]) => T): T {
  if (!(value instanceof type)) {
    throw new Error(`Expected an instance of ${type.name}`, { cause: value });
  }
  return value;
}

export function standIn<T>(value: unknown, ..._witness: T[]): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- single test stand-in helper
  return value as T;
}
