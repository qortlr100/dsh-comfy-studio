/**
 * The refusal of a sign-in request: a code from the contract (`SignInErrorCode`), one English
 * sentence, and the HTTP status the routes answer it with. A sentence never holds what the human
 * typed: the ones made here name keys and ids, never a value.
 *
 * The design is `docs/archive/PLAN_3-7.md` "라우트".
 *
 * @module @cs/sign-in/errors
 */
import type { SignInErrorCode } from "./types.ts";

/** The HTTP status of each refusal (the comment of `SignInErrorCode`). */
export const STATUS_OF: Readonly<Record<SignInErrorCode, number>> = {
  invalid_request: 400,
  unknown_flow: 404,
  unknown_method: 400,
  unknown_attempt: 404,
  already_running: 409,
  no_such_prompt: 409,
  storage_failed: 500,
  internal_error: 500,
};

/** A refused sign-in request. */
export class SignInError extends Error {
  readonly code: SignInErrorCode;

  /**
   * @param code - why.
   * @param message - one English sentence that says why; it holds no answer and no secret.
   */
  constructor(code: SignInErrorCode, message: string) {
    super(message);
    this.name = "SignInError";
    this.code = code;
  }
}
