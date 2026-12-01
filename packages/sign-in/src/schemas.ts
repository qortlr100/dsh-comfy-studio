/**
 * The zod schemas of the sign-in routes' bodies and queries. Every body is strict: an unknown key
 * is refused. Lengths are counted in characters (code points), as the contract's limits are.
 *
 * The design is `docs/archive/PLAN_3-7.md` "라우트"; the shapes are `types.ts`.
 *
 * @module @cs/sign-in/schemas
 */
import { z } from "zod";
import { ATTEMPT_ID_PATTERN, FLOW_KEY_PATTERN, SIGN_IN_LIMITS } from "./types.ts";

/** The longest prompt id an answer may name; the host makes 32 characters. */
const PROMPT_ID_CHARS = 64;

/**
 * @param limit - the most characters.
 * @returns a string of at most `limit` characters (code points).
 */
function chars(limit: number): z.ZodString {
  return z.string().refine((value) => Array.from(value).length <= limit, {
    message: `At most ${limit} characters.`,
  });
}

/** A flow's key. */
export const flowKeySchema = z.string().regex(FLOW_KEY_PATTERN, "Not a flow key.");

/** An attempt's ID. */
export const attemptIdSchema = z.string().regex(ATTEMPT_ID_PATTERN, "Not an attempt ID.");

/** `POST begin`. */
export const beginBodySchema = z.strictObject({
  key: flowKeySchema,
  method: chars(SIGN_IN_LIMITS.textChars).min(1).optional(),
});

/** `POST answer`. */
export const answerBodySchema = z.strictObject({
  id: attemptIdSchema,
  promptId: chars(PROMPT_ID_CHARS).min(1),
  value: chars(SIGN_IN_LIMITS.answerChars),
});

/** `POST cancel`. */
export const cancelBodySchema = z.strictObject({ id: attemptIdSchema });

/** `POST sign-out`. */
export const signOutBodySchema = z.strictObject({ key: flowKeySchema });
