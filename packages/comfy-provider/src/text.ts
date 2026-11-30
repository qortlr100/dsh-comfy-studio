/**
 * The one way a text leaves the provider: through the server's scrubber, then cut. Facts values, `validate`
 * problems, the reasons of `RequestRejected` and the messages of the errors a run rejects with all pass here, because
 * the catalog contract hands them to records on disk, the agent and the browser. The design is `docs/PLAN_4-2.md`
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
