/**
 * Helpers of this package's tests. The type assertion the tests need lives here, in one place.
 *
 * @module @cs/sign-in/testing/support
 */

/**
 * @param value - a value that the test expects to be there.
 * @param what - what it is, for the failure.
 * @returns the value. @throws Error when it is undefined or null.
 */
export function defined<T>(value: T | undefined | null, what = "value"): T {
  if (value === undefined || value === null) throw new Error(`Expected ${what} to be defined`);
  return value;
}

/**
 * Narrow a caught value to an error class.
 * @param value - the caught value.
 * @param type - the error class that the test expects.
 * @returns the value as an instance of `type`.
 */
export function asError<T extends Error>(value: unknown, type: new (...args: never[]) => T): T {
  if (!(value instanceof type))
    throw new Error(`Expected an instance of ${type.name}`, { cause: value });
  return value;
}

/**
 * Give a test value the type that a call site expects (a stand-in for a dsh service, a JSON body
 * the test reads back).
 * @param value - the stand-in or the loosely typed value.
 * @param _witness - never passed; it names `T` a second time in the signature, which the lint
 *   rule on lone type parameters wants.
 * @returns the same value, typed as `T`.
 */
export function standIn<T>(value: unknown, ..._witness: T[]): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the one cast of the tests; see the module comment.
  return value as T;
}

/**
 * Let every promise chain that is ready run: a macrotask, after which the microtasks queued before
 * it have run.
 */
export function settle(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}
