/**
 * The one way a text leaves the provider: through the server's scrubber, then cut. Facts values, `validate`
 * problems, the reasons of `RequestRejected` and the messages of the errors a run rejects with all pass here, because
 * the catalog contract hands them to records on disk, the agent and the browser. The successful answers of the
 * lookups (node catalog, model files, metadata, runs) pass through {@link scrubAnswer} for the same reason: they are
 * data, so they are not cut and only the strings that hold a secret change. The design is `docs/PLAN_4-2.md`
 * "걸리는 규칙".
 *
 * @module @cs/comfy-provider/text
 */

/** The most characters (code points) of one text the provider gives out. */
export const MESSAGE_CHARS = 1000;

/** Removes a server's secrets from a text; `OpenedServer.scrub` of `@cs/comfy-servers`. */
export type Scrub = (text: string) => string;

/**
 * Cut a text to {@link MESSAGE_CHARS} code points.
 * @param text - the text.
 * @param limit - the most code points; default {@link MESSAGE_CHARS}.
 * @returns the text, with `…` as its last character when it was cut.
 */
export function cut(text: string, limit: number = MESSAGE_CHARS): string {
  const chars = Array.from(text);
  return chars.length <= limit ? text : `${chars.slice(0, Math.max(0, limit - 1)).join("")}…`;
}

/**
 * @param text - a text a server or a library made.
 * @param scrub - the server's scrubber.
 * @returns the text without the server's secrets, cut.
 */
export function clean(text: string, scrub: Scrub): string {
  return cut(scrub(text));
}

/**
 * @param text - a text.
 * @returns the text as the registry's scrubber leaves one that holds no secret: whitespace collapsed and trimmed.
 */
function collapsed(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Remove a server's secrets from one string of an answer, and leave a string that holds none exactly as it is. The
 * scrubber also collapses whitespace, which suits a message but would change a file name or a default text that a
 * graph must carry unchanged; so its result is used only where it took something out.
 * @param text - a string the server answered.
 * @param scrub - the server's scrubber.
 * @returns the string, or its scrubbed form when it held a secret.
 */
function scrubString(text: string, scrub: Scrub): string {
  const cleaned = scrub(text);
  return cleaned === collapsed(text) ? text : cleaned;
}

/**
 * @param value - a JSON-like value.
 * @param scrub - the server's scrubber.
 * @returns a copy with every string and every object key passed through {@link scrubString}.
 */
function scrubDeep(value: unknown, scrub: Scrub): unknown {
  if (typeof value === "string") return scrubString(value, scrub);
  if (Array.isArray(value)) return value.map((item: unknown) => scrubDeep(item, scrub));
  if (typeof value !== "object" || value === null) return value;
  // `fromEntries` defines own properties, so a key like `__proto__` stays a key.
  return Object.fromEntries(
    Object.entries(value).map(([key, item]: [string, unknown]) => [
      scrubString(key, scrub),
      scrubDeep(item, scrub),
    ]),
  );
}

/**
 * Remove a server's secrets from a successful answer of a lookup (a node catalog, a list of file names, a model
 * file's metadata, the graphs of its runs) before it leaves the provider. A server knows the key it was sent and
 * may repeat it in what it answers (a node's description, a default value, a file name); the catalog contract hands
 * these answers to the agent, to the browser and to records on disk, the same as a failure's message. Only strings
 * that hold a secret change; the rest, and the shape, stay as they are.
 * @param value - the answer: JSON-like data (strings, numbers, booleans, null, arrays and plain objects).
 * @param scrub - the server's scrubber.
 * @returns the answer itself when it holds no secret, and else a copy without them.
 */
export function scrubAnswer<T>(value: T, scrub: Scrub): T {
  // One pass over the whole answer settles the usual case (no secret anywhere) without walking it: a node catalog is
  // megabytes. The scrubber knows a secret's JSON-escaped forms, so a secret inside a string is found in the JSON text.
  const json = JSON.stringify(value);
  if (json === undefined || scrub(json) === collapsed(json)) return value;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the walk keeps the shape: only strings change.
  return scrubDeep(value, scrub) as T;
}

/**
 * @param error - a thrown value.
 * @returns its message, unscrubbed; empty when it has none.
 */
export function rawMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "";
}

/**
 * The error a provider rejects with for a thrown value: a plain `Error` whose message is scrubbed and cut.
 * @param error - the thrown value.
 * @param scrub - the server's scrubber.
 * @param context - a sentence that says what failed, put before the cause.
 * @returns the error.
 */
export function failure(error: unknown, scrub: Scrub, context?: string): Error {
  const cause = scrub(rawMessage(error)).trim();
  const message = [context, cause].filter((part) => part !== undefined && part !== "").join(" ");
  return new Error(cut(message === "" ? "The ComfyUI server failed without saying why." : message));
}

/**
 * @param signal - an aborted signal.
 * @returns the error a stopped run rejects with: the signal's reason when that is an `Error`.
 */
export function stopReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("The run was stopped.");
}

/**
 * Reject a stopped call. A function rather than an inline check, so that the compiler does not take a signal it saw
 * unaborted before an `await` to be unaborted after it.
 * @param signal - the call's signal, if any.
 * @throws Error, the signal's reason when that is one, when the signal is aborted.
 */
export function throwIfStopped(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw stopReason(signal);
}
