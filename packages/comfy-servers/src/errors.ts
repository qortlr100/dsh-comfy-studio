/**
 * The refusal of the server registry: a code from the contract (`ServerErrorCode`), one English
 * sentence, and the HTTP status the routes answer it with. A sentence never holds a secret: the
 * ones made here name slots and servers, never a value, and a failure from elsewhere is turned
 * into one of ours before it reaches a route (`scrub.ts`).
 *
 * The design is `docs/archive/PLAN_4-1.md`.
 *
 * @module @cs/comfy-servers/errors
 */
import type { SecretSlot, ServerErrorCode } from "./types.ts";

/** The HTTP status of each refusal. */
export const STATUS_OF: Readonly<Record<ServerErrorCode, number>> = {
  invalid_request: 400,
  secret_missing: 400,
  unknown_server: 404,
  name_taken: 409,
  too_many_servers: 409,
  too_many_families: 409,
  storage_failed: 500,
};

/** A refused request or call of the registry. */
export class ServerError extends Error {
  readonly code: ServerErrorCode;
  /** With `secret_missing`: the slot that has no value. */
  readonly slot: SecretSlot | undefined;

  /**
   * @param code - why.
   * @param message - one English sentence that says why and what to do; it holds no secret.
   * @param slot - with `secret_missing`, the slot that has no value.
   */
  constructor(code: ServerErrorCode, message: string, slot?: SecretSlot) {
    super(message);
    this.name = "ServerError";
    this.code = code;
    this.slot = slot;
  }
}
