/**
 * The one way a failure's text leaves the host: {@link scrubMessage}. Every sentence of a failed
 * connection test or model listing, and every log line about a failed call, passes it with the
 * secret values that call involved. It removes each value in every form a client or a server
 * could have echoed it in (as it is, its halves for a Modal token, percent- or form-encoded,
 * JSON-escaped, base64), a bearer credential whatever it is, collapses whitespace and cuts the text to
 * `SERVER_LIMITS.messageChars`.
 *
 * The design is `docs/archive/PLAN_4-1.md` "걸리는 규칙".
 *
 * @module @cs/comfy-servers/scrub
 */
import { parseProxyToken } from "@cs/comfy/modal/client";
import { SERVER_LIMITS } from "./types.ts";

/** What stands where a secret was. */
export const REDACTED = "[redacted]";

/** The sentence of a failure whose text is empty, or empty once scrubbed. */
const NO_MESSAGE = "The server failed without saying why.";

/**
 * @param text - one form of a secret.
 * @returns the forms of `text` a client or a server may echo: as it is, JSON-escaped (also with
 *   `\/`, and with `\u00XX` escapes of its punctuation or of every character, either case),
 *   percent-encoded as a URL component or as a form query (`URLSearchParams`) with upper- or
 *   lower-case digits, and base64 (padded, unpadded, URL-safe).
 */
function formsOf(text: string): string[] {
  const json = JSON.stringify(text).slice(1, -1);
  const encoded = encodeURIComponent(text);
  // A query built with URLSearchParams (a websocket's `?token=`): spaces as `+`, fewer escapes.
  const form = new URLSearchParams({ t: text }).toString().slice(2);
  const base64 = Buffer.from(text, "utf8").toString("base64");
  const forms = [
    text,
    json,
    json.replaceAll("/", "\\/"),
    encoded,
    form,
    base64,
    base64.replace(/=+$/, ""),
    Buffer.from(text, "utf8").toString("base64url"),
  ];
  // JSON `\u00XX` escapes, as an encoder that escapes punctuation (or everything) writes them.
  const unicode = (all: boolean, upper: boolean): string =>
    Array.from(text, (char) => {
      const code = char.codePointAt(0) ?? 0;
      if (code > 0xffff || (!all && /[A-Za-z0-9]/.test(char))) return char;
      const hex = code.toString(16).padStart(4, "0");
      return `\\u${upper ? hex.toUpperCase() : hex}`;
    }).join("");
  forms.push(
    unicode(false, false),
    unicode(false, true),
    unicode(true, false),
    unicode(true, true),
  );
  // Percent-escapes with lower-case digits, of both URL forms.
  for (const escaped of [encoded, form])
    forms.push(escaped.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()));
  return forms;
}

/**
 * @param secrets - the secret values of a call; empty ones are ignored.
 * @returns every form to remove, longest first, so that a longer form is removed before a part of it.
 */
export function secretForms(secrets: Iterable<string>): string[] {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (secret === "") continue;
    const parts = [secret, secret.trim()];
    // A Modal token travels as two headers, `Modal-Key` (the id) and `Modal-Secret`.
    const token = parseProxyToken(secret);
    if (token !== null) parts.push(token.id, token.secret);
    for (const part of parts) {
      if (part === "") continue;
      for (const form of formsOf(part)) if (form !== "") forms.add(form);
    }
  }
  return [...forms].toSorted((one, two) => two.length - one.length);
}

/**
 * @param text - a text.
 * @param forms - from {@link secretForms}.
 * @returns the text with each form, and any bearer credential, replaced by {@link REDACTED}.
 */
function strip(text: string, forms: readonly string[]): string {
  let clean = text;
  for (const form of forms) clean = clean.split(form).join(REDACTED);
  return clean.replace(/\bBearer\s+\S+/gi, `Bearer ${REDACTED}`);
}

/**
 * Make a failure's text fit to leave the host.
 * @param text - the text, as a client, a server or a library made it.
 * @param secrets - every secret value the failed call involved (the stored and the given ones).
 * @param limit - the most characters (code points) of the result; default `SERVER_LIMITS.messageChars`.
 * @returns one line without any form of the secrets, at most `limit` characters; a fixed sentence
 *   when nothing is left.
 */
export function scrubMessage(
  text: string,
  secrets: Iterable<string>,
  limit: number = SERVER_LIMITS.messageChars,
): string {
  const clean = scrubText(text, secretForms(secrets), limit);
  return clean === "" ? NO_MESSAGE : clean;
}

/**
 * The same as {@link scrubMessage} for a short text a server answered (a version, a device or
 * file name), with the forms made once for many texts.
 * @param text - the text.
 * @param forms - from {@link secretForms}.
 * @param limit - the most characters (code points) of the result.
 * @returns the text without any form, on one line, at most `limit` characters; empty when nothing is left.
 */
export function scrubText(text: string, forms: readonly string[], limit: number): string {
  // Stripped before the whitespace is collapsed, so that a value holding whitespace is found as stored.
  const clean = strip(text, forms).replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length <= limit ? clean : `${chars.slice(0, Math.max(0, limit - 1)).join("")}…`;
}

/**
 * @param error - a thrown value.
 * @returns its message, unscrubbed: pass it to {@link scrubMessage} before it goes anywhere.
 */
export function rawMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "";
}
