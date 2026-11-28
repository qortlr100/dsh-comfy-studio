/**
 * Pure helpers of the document component: names, kinds, addresses, and the bytes of a text. They throw
 * `ProjectError` (`invalid_params`, or `invalid_inputs` for a file) with a sentence a caller can act on.
 *
 * @module @cs/document/text
 */
import { ProjectError } from "@cs/project";
import { DOC_LIMITS, type DocKind } from "./types.ts";

/** A line break: CR, LF, or a Unicode line or paragraph separator. */
const LINE_BREAK = /[\r\n]|\p{Zl}|\p{Zp}/u;

/** Control characters (C0 and C1) and the Unicode bidirectional controls, which can disguise what a text says. */
const HIDDEN_CONTROL = /[\p{Cc}\p{Bidi_Control}]/u;

/**
 * @param name - a name a call gave.
 * @returns the name, trimmed.
 * @throws ProjectError `invalid_params` when it is empty, has more than one line, has a control or bidirectional
 *   control character, or is longer than the limit.
 */
export function cleanName(name: string): string {
  const cleaned = name.trim();
  if (cleaned === "") throw new ProjectError("invalid_params", "A document needs a name.");
  if (LINE_BREAK.test(cleaned)) {
    throw new ProjectError("invalid_params", "A document's name is one line.");
  }
  if (HIDDEN_CONTROL.test(cleaned)) {
    throw new ProjectError(
      "invalid_params",
      "A document's name must not have control or text-direction characters.",
    );
  }
  if (cleaned.length > DOC_LIMITS.nameChars) {
    throw new ProjectError(
      "invalid_params",
      `A document's name is at most ${String(DOC_LIMITS.nameChars)} characters.`,
    );
  }
  return cleaned;
}

/**
 * @param name - the name of an uploaded file.
 * @returns a usable document name from it: line breaks become spaces, cut to the limit; `Document` when nothing is left.
 */
export function nameFromFile(name: string): string {
  const cleaned = name
    .replaceAll(/(?:[\r\n]|\p{Zl}|\p{Zp})+/gu, " ")
    .trim()
    .slice(0, DOC_LIMITS.nameChars)
    .trim();
  return cleaned === "" ? "Document" : cleaned;
}

/**
 * @param name - a document's name.
 * @returns `text` when the name ends with `.txt` (any case), else `markdown`.
 */
export function kindFromName(name: string): Exclude<DocKind, "link"> {
  return name.trim().toLowerCase().endsWith(".txt") ? "text" : "markdown";
}

/**
 * @param kind - the kind of a document with a text.
 * @returns the media type of its blob.
 */
export function mimeOf(kind: Exclude<DocKind, "link">): string {
  return kind === "text" ? "text/plain" : "text/markdown";
}

/**
 * @param url - an address a call gave.
 * @returns the address as the URL parser normalises it (`http:example.com` is `http://example.com/`).
 * @throws ProjectError `invalid_params` when it is not an http or https address, is too long, has a control or
 *   bidirectional control character, or carries credentials.
 */
export function checkUrl(url: string): string {
  const text = url.trim();
  if (text.length > DOC_LIMITS.urlChars) {
    throw new ProjectError(
      "invalid_params",
      `An address is at most ${String(DOC_LIMITS.urlChars)} characters.`,
    );
  }
  if (HIDDEN_CONTROL.test(text)) {
    throw new ProjectError(
      "invalid_params",
      "An address must not have control or text-direction characters.",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new ProjectError("invalid_params", "The address is not a valid URL.");
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || /\s/u.test(text)) {
    throw new ProjectError("invalid_params", "Only http and https addresses are kept.");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new ProjectError("invalid_params", "An address must not carry a user name or password.");
  }
  if (parsed.href.length > DOC_LIMITS.urlChars) {
    throw new ProjectError(
      "invalid_params",
      `An address is at most ${String(DOC_LIMITS.urlChars)} characters.`,
    );
  }
  return parsed.href;
}

/**
 * @param url - a checked address.
 * @returns the title a link gets when the call gives none: the host and the path, cut to the name limit.
 */
export function defaultLinkTitle(url: string): string {
  const parsed = new URL(url);
  const path = parsed.pathname === "/" ? "" : parsed.pathname;
  return `${parsed.host}${path}`.slice(0, DOC_LIMITS.nameChars);
}

/**
 * @param bytes - the bytes of an uploaded file.
 * @returns the text: strict UTF-8, without a leading byte order mark.
 * @throws ProjectError `invalid_inputs` when the bytes are not valid UTF-8, have a NUL character, or the text is
 *   longer than a document may be.
 */
export function decodeFile(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new ProjectError("invalid_inputs", "The file is not UTF-8 text.");
  }
  if (text.startsWith("﻿")) text = text.slice(1);
  if (text.includes("\u0000")) {
    throw new ProjectError("invalid_inputs", "The file is not text: it has NUL characters.");
  }
  checkContentLength(text, "invalid_inputs");
  return text;
}

/**
 * @param text - a document's whole text.
 * @param code - the refusal code.
 * @throws ProjectError when the text is longer than a document may be.
 */
export function checkContentLength(text: string, code: "invalid_params" | "invalid_inputs"): void {
  if (text.length > DOC_LIMITS.contentChars) {
    throw new ProjectError(
      code,
      `A document's text is at most ${String(DOC_LIMITS.contentChars)} characters.`,
    );
  }
}

/**
 * @param length - the characters of text a call carries: `content`, or all `old_text` and `new_text` of its edits
 *   together.
 * @throws ProjectError `invalid_params` when one call carries more than the limit.
 */
export function checkCallLength(length: number): void {
  if (length > DOC_LIMITS.callChars) {
    throw new ProjectError(
      "invalid_params",
      `One call carries at most ${String(DOC_LIMITS.callChars)} characters of text. Build a long document with several calls: create it, then add the rest with \`edits\`.`,
    );
  }
}

/**
 * @param text - a text.
 * @returns the text with each lone surrogate replaced by U+FFFD, which is what its UTF-8 bytes read back as; the
 *   length counted for a document is the length of this text.
 */
export function wellFormed(text: string): string {
  return text.toWellFormed();
}

/**
 * @param text - a text.
 * @returns its UTF-8 bytes.
 */
export function encodeText(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/**
 * @param bytes - the bytes of a document's blob.
 * @returns the text.
 */
export function decodeBlob(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}

/**
 * @param read - reads the bytes of a blob from the asset store; the store throws when the object file is gone, though
 *   its index still lists the asset.
 * @returns the blob's text, or null when it cannot be read.
 */
export function readBlobText(read: () => Uint8Array): string | null {
  try {
    return decodeBlob(read());
  } catch {
    return null;
  }
}
