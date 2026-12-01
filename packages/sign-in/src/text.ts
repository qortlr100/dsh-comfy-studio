/**
 * What a flow gives us, made fit for the screen, and the one way a failure's text leaves the host.
 *
 * A flow is another plugin's code, and its texts (labels, notices, prompts) were written by a
 * library outside this repository: each is made one line and cut ({@link oneLine}). A notice's
 * page is kept only as an `https:` address within the limit ({@link cleanUrl}), its code only as
 * one short line ({@link cleanCode}). An id we must hand back to the flow (a method, an option) is
 * kept only when it is already one clean line ({@link cleanId}), never rewritten.
 *
 * A failure's text may echo what the human typed (a pasted code, a returned address) or a token a
 * library received: {@link scrubFailure} removes every answer of the attempt in the forms a
 * library could echo it in, removes every token-shaped run, and cuts the rest to one line. The raw
 * text never goes anywhere else.
 *
 * The design is `docs/archive/PLAN_3-7.md` "흐름이 준 글과 사용자가 넣은 값".
 *
 * @module @cs/sign-in/text
 */
import { SIGN_IN_LIMITS, type WirePromptOption } from "./types.ts";

/** What stands where an answer or a token was. */
export const REDACTED = "[redacted]";

/** The sentence of a failure whose text is empty, or empty once scrubbed. */
export const NO_FAILURE_TEXT = "The sign-in failed without saying why.";

/**
 * The shortest answer that is treated as a secret. A shorter one (a "y", a digit) cannot be told
 * apart from ordinary words, and removing it would garble every sentence.
 */
export const MIN_SECRET_CHARS = 4;

/** Where a pasted answer breaks into pieces: the separators of a URL's query and fragment. */
const PIECE_BREAKS = /[#?&=\s]+/u;
/**
 * The shortest piece of an answer that is removed on its own. Longer than
 * {@link MIN_SECRET_CHARS}, so the names of a pasted query (`code`, `state`, `scope`) stay in a
 * sentence that happens to use those words.
 */
const MIN_PIECE_CHARS = 8;

/** A run that looks like a token: 24 or more of the characters tokens are made of. */
const TOKEN_RUN = /[A-Za-z0-9_\-+=]{24,}/g;

/** Format characters (zero-width, bidirectional overrides): dropped. */
const FORMAT_CHARS = /\p{Cf}/gu;
/** Whitespace and control characters: one space each run. */
const SPACE_RUNS = /[\s\p{Cc}]+/gu;
/** Anything that cannot be part of one clean line. */
const NOT_ONE_LINE = /[\s\p{Cc}\p{Cf}]/u;

/**
 * @param text - a text.
 * @param limit - the most characters (code points).
 * @returns the text, cut to `limit` characters with an ellipsis as the last one when it was longer.
 */
export function cut(text: string, limit: number): string {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  return `${chars.slice(0, Math.max(0, limit - 1)).join("")}…`;
}

/**
 * @param text - a text from a flow; anything that is not a string reads as empty.
 * @param limit - the most characters; default {@link SIGN_IN_LIMITS.textChars}.
 * @returns the text on one line (format characters dropped, whitespace and control characters
 *   collapsed to one space, trimmed), cut to `limit`.
 */
export function oneLine(text: unknown, limit: number = SIGN_IN_LIMITS.textChars): string {
  if (typeof text !== "string") return "";
  return cut(text.replace(FORMAT_CHARS, "").replace(SPACE_RUNS, " ").trim(), limit);
}

/**
 * @param id - an id a flow named (a method, an option), to be handed back to it unchanged.
 * @returns the id when it is a non-empty line without spaces or control characters, within
 *   {@link SIGN_IN_LIMITS.textChars}; otherwise undefined (the thing it names is left out).
 */
export function cleanId(id: unknown): string | undefined {
  if (typeof id !== "string" || id === "" || NOT_ONE_LINE.test(id)) return undefined;
  return Array.from(id).length <= SIGN_IN_LIMITS.textChars ? id : undefined;
}

/**
 * @param url - a notice's page, as the flow gave it.
 * @returns the address when it parses as an `https:` URL without user info and is within
 *   {@link SIGN_IN_LIMITS.urlChars} (as parsed); otherwise undefined.
 */
export function cleanUrl(url: unknown): string | undefined {
  if (typeof url !== "string" || url.trim() === "") return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "")
    return undefined;
  const href = parsed.href;
  return Array.from(href).length <= SIGN_IN_LIMITS.urlChars ? href : undefined;
}

/**
 * @param code - a notice's code, as the flow gave it.
 * @returns the code, trimmed, when it is one non-empty line within {@link SIGN_IN_LIMITS.codeChars};
 *   otherwise undefined.
 */
export function cleanCode(code: unknown): string | undefined {
  if (typeof code !== "string") return undefined;
  const trimmed = code.trim();
  if (trimmed === "" || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(trimmed)) return undefined;
  return Array.from(trimmed).length <= SIGN_IN_LIMITS.codeChars ? trimmed : undefined;
}

/** A `select` prompt's option as a flow gives it. */
export interface FlowOption {
  id: string;
  label: string;
  description?: string;
}

/**
 * @param options - a `select` prompt's options, as the flow gave them.
 * @param forms - answer forms to remove from the texts ({@link answerForms}).
 * @returns at most {@link SIGN_IN_LIMITS.options} options whose id is clean ({@link cleanId}),
 *   with their texts on one line.
 */
export function cleanOptions(
  options: readonly FlowOption[],
  forms: readonly string[] = [],
): WirePromptOption[] {
  const kept: WirePromptOption[] = [];
  for (const option of options) {
    if (kept.length >= SIGN_IN_LIMITS.options) break;
    const id = cleanId(option.id);
    if (id === undefined) continue;
    const label = flowText(option.label, forms);
    const description = flowText(option.description, forms);
    kept.push({
      id,
      label: label === "" ? id : label,
      ...(description === "" ? {} : { description }),
    });
  }
  return kept;
}

/**
 * @param text - a text a flow gave (a notice's or prompt's message, a label).
 * @param forms - answer forms to remove ({@link answerForms}).
 * @returns the text with each form removed, on one line, cut to {@link SIGN_IN_LIMITS.textChars}.
 */
export function flowText(text: unknown, forms: readonly string[] = []): string {
  if (typeof text !== "string") return "";
  return oneLine(strip(text, forms));
}

/**
 * @param text - one answer or one part of it.
 * @returns the forms a library could echo `text` in: as it is, JSON-escaped, percent-encoded as a
 *   URL component and as a form query (either case of the hex digits).
 */
function formsOf(text: string): string[] {
  const encoded = encodeURIComponent(text);
  const form = new URLSearchParams({ t: text }).toString().slice(2);
  return [
    text,
    JSON.stringify(text).slice(1, -1),
    encoded,
    form,
    encoded.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
    form.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
  ];
}

/**
 * @param answers - what the human typed into the attempt's prompts.
 * @returns every form to remove, longest first: each answer of at least {@link MIN_SECRET_CHARS}
 *   characters, trimmed; its pieces between `#`, `?`, `&`, `=` and whitespace of at least
 *   {@link MIN_PIECE_CHARS} characters; and, when it parses as an address (a returned page), the
 *   values of its query and of its fragment; each in the forms of {@link formsOf}.
 */
export function answerForms(answers: Iterable<string>): string[] {
  const parts = new Set<string>();
  const add = (part: string, least: number = MIN_SECRET_CHARS): void => {
    if (Array.from(part).length >= least) parts.add(part);
  };
  for (const answer of answers) {
    add(answer);
    add(answer.trim());
    // A pasted answer is often several values in one (`code#state`, `code=…&state=…`, a returned
    // page), and a library may echo just one of them.
    for (const piece of answer.split(PIECE_BREAKS)) add(piece, MIN_PIECE_CHARS);
    let parsed: URL | undefined;
    try {
      parsed = new URL(answer.trim());
    } catch {
      parsed = undefined;
    }
    if (parsed === undefined) continue;
    for (const value of parsed.searchParams.values()) add(value);
    const fragment = parsed.hash.slice(1);
    add(fragment);
    for (const value of new URLSearchParams(fragment).values()) add(value);
  }
  const forms = new Set<string>();
  for (const part of parts) for (const form of formsOf(part)) if (form !== "") forms.add(form);
  return [...forms].toSorted((one, two) => two.length - one.length);
}

/**
 * @param text - a text.
 * @param forms - from {@link answerForms}.
 * @returns the text with each form replaced by {@link REDACTED}.
 */
function strip(text: string, forms: readonly string[]): string {
  let clean = text;
  for (const form of forms) clean = clean.split(form).join(REDACTED);
  return clean;
}

/**
 * Make a failure's text fit for the screen and the log.
 * @param text - the raw text (an error's message).
 * @param answers - every answer the human sent in the attempt.
 * @returns one line without any form of the answers and without token-shaped runs, at most
 *   {@link SIGN_IN_LIMITS.errorChars} characters; {@link NO_FAILURE_TEXT} when nothing is left.
 */
export function scrubFailure(text: string, answers: Iterable<string> = []): string {
  // Answers are removed before the whitespace is collapsed, so one holding whitespace is found;
  // token runs after it, so a run split by a dropped format character is found whole; the cut
  // comes last, so it never leaves the visible half of a token.
  const line = oneLine(strip(text, answerForms(answers)), Number.POSITIVE_INFINITY);
  const clean = cut(line.replace(TOKEN_RUN, REDACTED), SIGN_IN_LIMITS.errorChars);
  return clean === "" ? NO_FAILURE_TEXT : clean;
}

/**
 * @param error - a thrown value.
 * @returns its message, unscrubbed: pass it to {@link scrubFailure} before it goes anywhere.
 */
export function rawMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "";
}
