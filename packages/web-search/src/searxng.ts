/**
 * The SearXNG client and the normalisation of its answer into DSH's search result. Everything in an answer is
 * untrusted text from the open web: it is read defensively, shortened and put on one line, never interpreted. Stage
 * plan: `docs/archive/PLAN_2-3h.md`.
 *
 * @module @cs/web-search/searxng
 */
import { WebError } from "@deepseek-ai/dsh-web";
import type { WebSearchRequest, WebSearchResult, WebSearchSource } from "@deepseek-ai/dsh-web";

/** The most milliseconds one search may take. */
export const SEARCH_TIMEOUT_MS = 20_000;
/** The most bytes of an answer that are read. */
export const ANSWER_LIMIT_BYTES = 2 * 1024 * 1024;
/** The number of sources returned when the request names none. */
export const DEFAULT_MAX_RESULTS = 8;
/** The most sources returned whatever the request asks. */
export const MAX_RESULTS_CAP = 20;

const TITLE_CHARS = 200;
const SNIPPET_CHARS = 500;
const ANSWER_CHARS = 500;
const ANSWER_COUNT = 3;
const INFOBOX_CHARS = 800;
const INFOBOX_TITLE_CHARS = 100;
const INFOBOX_LINKS = 3;
const SUGGESTION_CHARS = 100;
const SUGGESTION_COUNT = 5;

const LANGUAGE = /^[a-z]{2}(?:-[A-Z]{2})?$/;
const PROVIDER_ERROR = "WEB_PROVIDER_ERROR";
const ABORTED = "WEB_ABORTED";

/** A usable SearXNG address. */
export interface Endpoint {
  /** The base address without a trailing slash, such as `https://host/searx`. */
  readonly base: string;
  /** The server's host (with the port), the only part of the address that messages name. */
  readonly host: string;
}

/**
 * @param value - the configured base address.
 * @returns the endpoint, or null when the value is missing or not an absolute http(s) address without user-info, query
 *   or fragment.
 */
export function parseBaseURL(value: string | undefined): Endpoint | null {
  if (value === undefined || value.trim() === "") return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.search !== "" || url.hash !== "" || value.includes("?") || value.includes("#"))
    return null;
  const path = url.pathname.replace(/\/+$/, "");
  return { base: `${url.origin}${path}`, host: url.host };
}

/**
 * @param value - the configured language.
 * @returns it when it is a code such as `ko` or `pt-BR`; undefined when it is absent or invalid.
 */
export function parseLanguage(value: string | undefined): string | undefined {
  return value !== undefined && LANGUAGE.test(value) ? value : undefined;
}

/**
 * @param text - any text.
 * @param max - the most characters to keep.
 * @param mark - append `…` when the text was cut (the result is still at most `max` characters).
 * @returns the text on one line: control characters removed, whitespace runs collapsed, cut at `max`.
 */
export function oneLine(text: string, max: number, mark = false): string {
  const line = text
    // Control characters (line breaks, tabs, NUL) become a space so that words do not run together; the invisible
    // format characters (bidi marks, zero-width joiners) are removed. Unicode line separators are whitespace.
    .replace(/\p{Cc}/gu, " ")
    // Lone surrogates, invisible format characters, variation selectors and the blank letters that draw nothing
    // (Hangul fillers, braille blank) are removed, so that no text is ill-formed or looks empty while it is not.
    .replace(/[\p{Cs}\p{Cf}\p{Variation_Selector}ᅟᅠ⠀ㅤﾠ]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(line);
  if (chars.length <= max) return line;
  return mark
    ? `${chars
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`
    : chars.slice(0, max).join("").trimEnd();
}

/**
 * @param value - something from an answer.
 * @returns it as a record, or null when it is not an object.
 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null;
}

/**
 * @param value - something from an answer.
 * @returns the array, or an empty one when it is not an array.
 */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The longest address that is kept. */
const URL_CHARS = 2048;

/**
 * @param text - a text that is shown in a list line.
 * @returns the text with `[` and `]` as `(` and `)`, so that it cannot form markdown link syntax.
 */
function plain(text: string): string {
  return text.replaceAll("[", "(").replaceAll("]", ")");
}

/**
 * @param value - something from an answer.
 * @returns the normalised address when it is a string holding an http(s) address of at most 2048 characters without
 *   user-info, else null. `(`, `)`, `[` and `]` after the host are percent-encoded: the address cannot end a markdown
 *   link or start another, and stays the same address for a server.
 */
function httpURL(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  const head = `${url.protocol}//${url.host}`;
  if (!url.href.startsWith(head)) return null;
  const encoded =
    head +
    url.href
      .slice(head.length)
      .replace(/[()[\]]/g, (mark) => `%${mark.charCodeAt(0).toString(16).toUpperCase()}`);
  return encoded.length > URL_CHARS ? null : encoded;
}

/**
 * @param value - a `publishedDate` of an answer.
 * @returns the day as `YYYY-MM-DD`, or undefined when it is not a date.
 */
function dayOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  // A date written first is taken as written: parsing it as a time would move the day by the machine's zone.
  const written = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(text);
  const zoned = /(?:Z|GMT|UTC|[+-]\d{2}:?\d{2})$/.test(text);
  if (written !== null) {
    const [, year = "", month = "", day = ""] = written;
    const check = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    if (
      check.getUTCFullYear() === Number(year) &&
      check.getUTCMonth() === Number(month) - 1 &&
      check.getUTCDate() === Number(day)
    ) {
      return `${year}-${month}-${day}`;
    }
    return undefined;
  }
  // Any other shape is read only when it names its zone: without one the day depends on the machine's zone.
  if (text === "" || !zoned) return undefined;
  const time = Date.parse(text);
  if (Number.isNaN(time)) return undefined;
  const date = new Date(time);
  const year = date.getUTCFullYear();
  if (year < 1000 || year > 9999) return undefined;
  return date.toISOString().slice(0, 10);
}

/**
 * @param max - the request's `maxResults`.
 * @returns how many sources to return.
 */
function limitOf(max: number | undefined): number {
  if (max === undefined || !Number.isFinite(max) || max < 1) return DEFAULT_MAX_RESULTS;
  return Math.min(Math.floor(max), MAX_RESULTS_CAP);
}

/**
 * @param answer - the answer's body.
 * @returns the `content` text: instant answers, the first infobox with content, related searches; undefined when
 *   there is none of them.
 */
function contentOf(answer: Record<string, unknown>): string | undefined {
  const sections: string[] = [];

  const answers: string[] = [];
  for (const entry of asArray(answer["answers"])) {
    const text = typeof entry === "string" ? entry : asRecord(entry)?.["answer"];
    if (typeof text !== "string") continue;
    const line = oneLine(text, ANSWER_CHARS);
    if (line !== "") answers.push(line);
    if (answers.length === ANSWER_COUNT) break;
  }
  if (answers.length > 0)
    sections.push(`Answers:\n${answers.map((line) => `- ${line}`).join("\n")}`);

  for (const entry of asArray(answer["infoboxes"])) {
    const box = asRecord(entry);
    const body =
      typeof box?.["content"] === "string" ? oneLine(box["content"], INFOBOX_CHARS, true) : "";
    if (box === null || body === "") continue;
    const title =
      typeof box["infobox"] === "string" ? plain(oneLine(box["infobox"], INFOBOX_TITLE_CHARS)) : "";
    const links: string[] = [];
    for (const item of asArray(box["urls"])) {
      const href = httpURL(asRecord(item)?.["url"]);
      if (href !== null && !links.includes(href)) links.push(href);
      if (links.length === INFOBOX_LINKS) break;
    }
    const head = title === "" ? "Infobox:" : `Infobox (${title}):`;
    sections.push([head, body, ...links.map((href) => `- ${href}`)].join("\n"));
    break;
  }

  const related: string[] = [];
  for (const entry of asArray(answer["suggestions"])) {
    if (typeof entry !== "string") continue;
    const line = plain(oneLine(entry, SUGGESTION_CHARS));
    if (line !== "") related.push(line);
    if (related.length === SUGGESTION_COUNT) break;
  }
  if (related.length > 0) {
    sections.push(`Related searches:\n${related.map((line) => `- ${line}`).join("\n")}`);
  }

  return sections.length === 0 ? undefined : sections.join("\n\n");
}

/**
 * Turn a SearXNG answer into a search result.
 * @param body - the parsed JSON of the answer; anything.
 * @param maxResults - the request's `maxResults`.
 * @returns the result. Wrong shapes are skipped, never thrown.
 */
export function normalise(body: unknown, maxResults: number | undefined): WebSearchResult {
  const answer = asRecord(body) ?? {};
  const limit = limitOf(maxResults);
  const seen = new Set<string>();
  const sources: WebSearchSource[] = [];
  let usable = 0;
  for (const entry of asArray(answer["results"])) {
    const item = asRecord(entry);
    const href = httpURL(item?.["url"]);
    if (item === null || href === null || seen.has(href)) continue;
    seen.add(href);
    usable += 1;
    if (sources.length >= limit) continue;
    const title =
      typeof item["title"] === "string" ? plain(oneLine(item["title"], TITLE_CHARS)) : "";
    const snippet =
      typeof item["content"] === "string" ? oneLine(item["content"], SNIPPET_CHARS, true) : "";
    const publishedAt = dayOf(item["publishedDate"]);
    sources.push({
      url: href,
      ...(title === "" ? {} : { title }),
      ...(snippet === "" ? {} : { snippet }),
      ...(publishedAt === undefined ? {} : { publishedAt }),
    });
  }
  const content = contentOf(answer);
  return {
    ...(content === undefined ? {} : { content }),
    sources,
    truncated: usable > sources.length,
  };
}

/**
 * Read a response's body as text, counting the bytes as they arrive and stopping at a limit.
 * @param response - the response.
 * @param limit - the most bytes to read.
 * @returns the text of at most `limit` bytes, and whether the body was longer.
 */
export async function readCapped(
  response: Response,
  limit: number,
): Promise<{ text: string; over: boolean }> {
  if (response.body === null) return { text: "", over: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let over = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = limit - size;
    if (value.byteLength > room) {
      chunks.push(value.subarray(0, room));
      size = limit;
      over = true;
      await reader.cancel();
      break;
    }
    chunks.push(value);
    size += value.byteLength;
  }
  return { text: new TextDecoder().decode(Buffer.concat(chunks, size)), over };
}

/** What a search takes beyond the request; tests change the limits. */
export interface SearchOptions {
  /** The endpoint, as {@link parseBaseURL} returns it; null when none is configured. */
  readonly endpoint: Endpoint | null;
  /** A configured language, already checked. */
  readonly language?: string | undefined;
  /** The time limit in milliseconds; default {@link SEARCH_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
  /** The most bytes of an answer read; default {@link ANSWER_LIMIT_BYTES}. */
  readonly limitBytes?: number;
  /** The timer functions; tests pass recording ones to prove every timer is cleared. */
  readonly timers?: {
    readonly set: (run: () => void, ms: number) => NodeJS.Timeout;
    readonly clear: (handle: NodeJS.Timeout) => void;
  };
}

/**
 * @param error - what `fetch` threw.
 * @returns whether it refused a redirect (`redirect: "error"`).
 */
function isRedirectRefusal(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && /redirect/i.test(cause.message);
}

/**
 * @param error - what `fetch` threw.
 * @returns the network error's code such as `ECONNREFUSED`, or undefined.
 */
function codeOf(error: unknown): string | undefined {
  let now: unknown = error;
  for (let step = 0; step < 4 && now instanceof Error; step += 1) {
    if ("code" in now && typeof now.code === "string" && /^[A-Z0-9_]{2,40}$/.test(now.code)) {
      return now.code;
    }
    now = now.cause;
  }
  return undefined;
}

/**
 * Run one search against SearXNG.
 * @param request - DSH's search request.
 * @param signal - the caller's stop.
 * @param options - the endpoint and limits.
 * @param fetchImpl - the HTTP client; defaults to the global `fetch`.
 * @returns the normalised result.
 * @throws WebError `WEB_PROVIDER_ERROR` for a failure of the server or the address, `WEB_ABORTED` when the caller
 *   stopped. Messages name the server's host and never the query or the server's words.
 */
export async function searxngSearch(
  request: WebSearchRequest,
  signal: AbortSignal | undefined,
  options: SearchOptions,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<WebSearchResult> {
  const { endpoint } = options;
  if (endpoint === null) {
    throw new WebError(
      "The SearXNG search is not configured: set the server's address (CS_SEARXNG_URL) to an http(s) address.",
      PROVIDER_ERROR,
    );
  }
  const { host } = endpoint;
  const timeoutMs = options.timeoutMs ?? SEARCH_TIMEOUT_MS;
  const limitBytes = options.limitBytes ?? ANSWER_LIMIT_BYTES;
  // A function, so that the check at the start does not narrow what the checks after the request read.
  const stopped = (): boolean => signal?.aborted === true;
  if (stopped()) throw new WebError("The search was stopped.", ABORTED);

  const url = new URL(`${endpoint.base}/search`);
  url.searchParams.set("q", request.query);
  url.searchParams.set("format", "json");
  url.searchParams.set("safesearch", "0");
  if (options.language !== undefined) url.searchParams.set("language", options.language);

  const budget = new AbortController();
  const timers = options.timers ?? {
    set: (run: () => void, ms: number): NodeJS.Timeout => setTimeout(run, ms),
    clear: (handle: NodeJS.Timeout): void => {
      clearTimeout(handle);
    },
  };
  const timer = timers.set(() => {
    budget.abort();
  }, timeoutMs);
  const combined = signal === undefined ? budget.signal : AbortSignal.any([signal, budget.signal]);
  const redirected = (): WebError =>
    new WebError(
      `The search server ${host} answered with a redirect, which is not followed. Set the address to the one the server itself uses.`,
      PROVIDER_ERROR,
    );
  try {
    let status: number;
    let text = "";
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers: { accept: "application/json" },
        redirect: "error",
        signal: combined,
      });
      status = response.status;
      if (status >= 300 && status <= 399) {
        await response.body?.cancel();
        throw redirected();
      }
      if (status < 200 || status > 299) {
        await response.body?.cancel();
      } else {
        const read = await readCapped(response, limitBytes);
        if (read.over) {
          throw new WebError(
            `The search server ${host} answered with more than ${String(limitBytes / 1024 / 1024)} MiB, so the answer was not read.`,
            PROVIDER_ERROR,
          );
        }
        text = read.text;
      }
    } catch (error) {
      if (error instanceof WebError) throw error;
      if (stopped()) throw new WebError("The search was stopped.", ABORTED);
      if (budget.signal.aborted) {
        throw new WebError(
          `The search server ${host} did not answer within ${String(timeoutMs / 1000)} s.`,
          PROVIDER_ERROR,
        );
      }
      if (isRedirectRefusal(error)) throw redirected();
      const code = codeOf(error);
      throw new WebError(
        `The search server ${host} could not be reached${code === undefined ? "" : ` (${code})`}. Check that it is running and that its address is right.`,
        PROVIDER_ERROR,
      );
    }
    if (status === 403) {
      throw new WebError(
        `The search server ${host} refused the request (HTTP 403). The JSON output format may be disabled: \`search.formats\` in the SearXNG settings must list \`json\`.`,
        PROVIDER_ERROR,
      );
    }
    if (status === 429) {
      throw new WebError(
        `The search server ${host} is rate limiting requests (HTTP 429). Try again later.`,
        PROVIDER_ERROR,
      );
    }
    if (status < 200 || status > 299) {
      throw new WebError(
        `The search server ${host} answered HTTP ${String(status)}.`,
        PROVIDER_ERROR,
      );
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new WebError(
        `The search server ${host} answered with something that is not JSON. Check that the address points at a SearXNG instance.`,
        PROVIDER_ERROR,
      );
    }
    if (asRecord(json) === null) {
      throw new WebError(
        `The search server ${host} answered with JSON that is not an object. Check that the address points at a SearXNG instance.`,
        PROVIDER_ERROR,
      );
    }
    return normalise(json, request.maxResults);
  } finally {
    timers.clear(timer);
  }
}
