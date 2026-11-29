import { describe, expect, it } from "vitest";
import { WebError } from "@deepseek-ai/dsh-web";
import {
  normalise,
  oneLine,
  parseBaseURL,
  parseLanguage,
  searxngSearch,
  type SearchOptions,
} from "./searxng.ts";
import { json, startServer, unusedOrigin } from "./testing/server.ts";
import type { Handler } from "./testing/server.ts";

/** A query that must never appear in a message. */
const NEEDLE = "needle-query-9137";
/** A body that must never be quoted in a message. */
const SECRET_BODY = "SECRET-BODY-TEXT-4471";

/**
 * @param handler - the fake server's answer.
 * @param extra - more options.
 * @returns the server and a search against it.
 */
async function against(handler: Handler, extra: Partial<SearchOptions> = {}) {
  const server = await startServer(handler);
  const endpoint = parseBaseURL(server.origin);
  const search = (query = NEEDLE, maxResults?: number, signal?: AbortSignal) =>
    searxngSearch({ query, ...(maxResults === undefined ? {} : { maxResults }) }, signal, {
      endpoint,
      ...extra,
    });
  return { server, search, host: new URL(server.origin).host };
}

/**
 * @returns timer functions over the real ones that record every handle made and cleared, to be passed as the
 *   `timers` option, and a check that exactly one timer was made and that it was cleared.
 */
function recordTimers() {
  const made: NodeJS.Timeout[] = [];
  const cleared: NodeJS.Timeout[] = [];
  return {
    timers: {
      set: (run: () => void, ms: number): NodeJS.Timeout => {
        const handle = setTimeout(run, ms);
        made.push(handle);
        return handle;
      },
      clear: (handle: NodeJS.Timeout): void => {
        cleared.push(handle);
        clearTimeout(handle);
      },
    },
    expectAllCleared(): void {
      expect(made).toHaveLength(1);
      expect(cleared).toEqual(made);
    },
  };
}

/**
 * @param work - a search.
 * @returns the error it ended with.
 */
async function failure(work: Promise<unknown>): Promise<WebError> {
  const error: unknown = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof WebError)) throw new Error("The search did not end with a WebError.");
  return error;
}

/**
 * @param error - an error of a search.
 * @param host - the host the message may name.
 */
function expectClean(error: Error, host: string): void {
  expect(error.message).toContain(host);
  expect(error.message).not.toContain(NEEDLE);
  expect(error.message).not.toContain(SECRET_BODY);
  expect(error.message).not.toContain("http://");
  expect(error.message).not.toContain("?");
}

describe("parseBaseURL", () => {
  it("accepts http and https with an optional base path and drops trailing slashes", () => {
    expect(parseBaseURL("http://127.0.0.1:8080")).toEqual({
      base: "http://127.0.0.1:8080",
      host: "127.0.0.1:8080",
    });
    expect(parseBaseURL("https://search.example.test/searx///")?.base).toBe(
      "https://search.example.test/searx",
    );
    expect(parseBaseURL("https://search.example.test/")?.base).toBe("https://search.example.test");
  });

  it("refuses what is not a plain absolute http(s) address", () => {
    for (const bad of [
      undefined,
      "",
      "   ",
      "search.example.test",
      "ftp://search.example.test",
      "file:///etc/passwd",
      "https://user:pw@search.example.test",
      "https://user@search.example.test",
      "https://search.example.test/?q=1",
      "https://search.example.test?",
      "https://search.example.test/#top",
      "https://search.example.test#",
    ]) {
      expect(parseBaseURL(bad)).toBeNull();
    }
  });
});

describe("parseLanguage", () => {
  it("accepts codes of the form xx and xx-XX only", () => {
    expect(parseLanguage("ko")).toBe("ko");
    expect(parseLanguage("pt-BR")).toBe("pt-BR");
    for (const bad of ["", "KO", "kor", "pt-br", "pt_BR", "ko&x=1", "en-USA", undefined]) {
      expect(parseLanguage(bad)).toBeUndefined();
    }
  });
});

describe("the request", () => {
  it("asks /search with q, format and safesearch, and accepts JSON", async () => {
    const { server, search } = await against(json({ results: [] }));
    await search("hello world");
    expect(server.targets).toEqual(["/search?q=hello+world&format=json&safesearch=0"]);
    expect(server.accepts).toEqual(["application/json"]);
  });

  it("keeps a base path and adds the language when configured", async () => {
    const server = await startServer(json({ results: [] }));
    const endpoint = parseBaseURL(`${server.origin}/searx/`);
    await searxngSearch({ query: "cats" }, undefined, { endpoint, language: "ko" });
    await searxngSearch({ query: "cats" }, undefined, { endpoint });
    expect(server.targets).toEqual([
      "/searx/search?q=cats&format=json&safesearch=0&language=ko",
      "/searx/search?q=cats&format=json&safesearch=0",
    ]);
  });

  it("encodes spaces, ampersands and Korean in q", async () => {
    const { server, search } = await against(json({ results: [] }));
    await search("a&b=c d 한국어 #x");
    const target = server.targets[0] ?? "";
    const query = new URL(`http://x${target}`).searchParams;
    expect(query.get("q")).toBe("a&b=c d 한국어 #x");
    expect(query.get("format")).toBe("json");
    expect([...query.keys()]).toEqual(["q", "format", "safesearch"]);
  });
});

describe("normalise", () => {
  it("keeps http(s) results once per address and drops the rest", () => {
    const result = normalise(
      {
        results: [
          { url: "https://a.example.test/x", title: "A" },
          { url: "https://a.example.test/x", title: "A again" },
          { url: "ftp://a.example.test/f", title: "ftp" },
          { url: "javascript:alert(1)", title: "js" },
          { url: "not a url" },
          { url: "http://b.example.test", title: "B" },
          { url: "HTTPS://A.EXAMPLE.TEST/x", title: "A upper" },
        ],
      },
      undefined,
    );
    expect(result.sources.map((source) => source.url)).toEqual([
      "https://a.example.test/x",
      "http://b.example.test/",
    ]);
    expect(result.sources[0]?.title).toBe("A");
    expect(result.truncated).toBe(false);
    expect(result.content).toBeUndefined();
  });

  it("makes titles and snippets one short line", () => {
    const long = "a".repeat(600);
    const result = normalise(
      {
        results: [
          {
            url: "https://a.example.test",
            title: "  Two\n\nlines\tand\u0000 ctrl‮  ",
            content: long,
          },
          { url: "https://b.example.test", title: "t".repeat(300), content: "  \n " },
          { url: "https://c.example.test", title: "\n\u0001", content: "short\nsnippet" },
        ],
      },
      undefined,
    );
    const [one, second, third] = result.sources;
    expect(one?.title).toBe("Two lines and ctrl");
    expect(one?.snippet).toHaveLength(500);
    expect(one?.snippet?.endsWith("…")).toBe(true);
    expect(second?.title).toHaveLength(200);
    expect(second).not.toHaveProperty("snippet");
    expect(third).not.toHaveProperty("title");
    expect(third?.snippet).toBe("short snippet");
  });

  it("reads dates in several shapes as YYYY-MM-DD", () => {
    const dates = [
      "2024-05-03",
      "2024-05-03T10:00:00",
      "2024-05-03 10:00:00",
      "2024-05-03T23:30:00-05:00",
      "Fri, 03 May 2024 10:00:00 GMT",
      "May 3, 2024 12:00 UTC",
      "not a date",
      "2024-13-45",
      "2024-02-30",
      "",
      12345,
      null,
      { y: 2024 },
    ];
    const result = normalise(
      {
        results: dates.map((publishedDate, index) => ({
          url: `https://a.example.test/${String(index)}`,
          publishedDate,
        })),
      },
      20,
    );
    expect(result.sources.map((source) => source.publishedAt)).toEqual([
      "2024-05-03",
      "2024-05-03",
      "2024-05-03",
      "2024-05-03",
      "2024-05-03",
      "2024-05-03",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("limits the sources and says when it did", () => {
    const results = Array.from({ length: 30 }, (_, index) => ({
      url: `https://a.example.test/${String(index)}`,
    }));
    expect(normalise({ results }, undefined).sources).toHaveLength(8);
    expect(normalise({ results }, undefined).truncated).toBe(true);
    expect(normalise({ results }, 3).sources).toHaveLength(3);
    expect(normalise({ results }, 100).sources).toHaveLength(20);
    expect(normalise({ results }, 100).truncated).toBe(true);
    expect(normalise({ results }, 30).truncated).toBe(true);
    const few = normalise({ results: results.slice(0, 5) }, 5);
    expect(few.sources).toHaveLength(5);
    expect(few.truncated).toBe(false);
    expect(normalise({ results }, Number.NaN).sources).toHaveLength(8);
    expect(normalise({ results }, 0).sources).toHaveLength(8);
    expect(normalise({ results }, 2.9).sources).toHaveLength(2);
  });

  it("does not count duplicates and dropped entries as truncation", () => {
    const result = normalise(
      {
        results: [
          { url: "https://a.example.test" },
          { url: "https://a.example.test" },
          { url: "ftp://x.example.test" },
        ],
      },
      1,
    );
    expect(result.sources).toHaveLength(1);
    expect(result.truncated).toBe(false);
  });

  it("writes answers, the first infobox and related searches as the content text", () => {
    const result = normalise(
      {
        results: [],
        answers: ["one\nline", { answer: "second" }, 42, { answer: 7 }, "  ", "third", "fourth"],
        infoboxes: [
          { infobox: "No content here", urls: [{ url: "https://skip.example.test" }] },
          {
            infobox: "Moon",
            content: "m".repeat(900),
            urls: [
              { url: "https://one.example.test" },
              { url: "ftp://two.example.test" },
              { url: "https://one.example.test" },
              "nope",
              { url: "https://three.example.test" },
              { url: "https://four.example.test" },
              { url: "https://five.example.test" },
            ],
          },
          { infobox: "Later", content: "ignored" },
        ],
        suggestions: ["s1", "s2\n", 3, "s3", "s4", "s5", "s6", "x".repeat(150)],
      },
      undefined,
    );
    const lines = (result.content ?? "").split("\n");
    expect(lines).toContain("Answers:");
    expect(lines).toContain("- one line");
    expect(lines).toContain("- second");
    expect(lines).toContain("- third");
    expect(lines).not.toContain("- fourth");
    const head = lines.indexOf("Infobox (Moon):");
    expect(head).toBeGreaterThan(0);
    expect(lines[head + 1]).toHaveLength(800);
    expect(lines[head + 1]?.endsWith("…")).toBe(true);
    expect(lines.slice(head + 2, head + 5)).toEqual([
      "- https://one.example.test/",
      "- https://three.example.test/",
      "- https://four.example.test/",
    ]);
    expect(result.content).not.toContain("five.example");
    expect(result.content).not.toContain("Later");
    expect(result.content).not.toContain("skip.example");
    const related = lines.slice(lines.indexOf("Related searches:") + 1);
    expect(related).toEqual(["- s1", "- s2", "- s3", "- s4", "- s5"]);
  });

  it("gives only the sections that have something", () => {
    expect(normalise({ suggestions: ["a"] }, undefined).content).toBe("Related searches:\n- a");
    expect(normalise({ answers: ["x"] }, undefined).content).toBe("Answers:\n- x");
    expect(normalise({ infoboxes: [{ content: "text" }] }, undefined).content).toBe(
      "Infobox:\ntext",
    );
    expect(
      normalise({ answers: [], suggestions: [], infoboxes: [] }, undefined).content,
    ).toBeUndefined();
  });

  it("cuts a suggestion at 100 characters", () => {
    const content = normalise({ suggestions: ["x".repeat(150)] }, undefined).content ?? "";
    expect(content.split("\n")[1]).toHaveLength(102);
  });

  it("survives hostile shapes", () => {
    const hostile: unknown[] = [
      null,
      undefined,
      "text",
      42,
      [],
      [1, 2],
      {},
      { results: "no" },
      { results: { 0: { url: "https://a.example.test" } } },
      { results: [1, null, "x", [], true] },
      { results: [{ url: { href: "https://a.example.test" }, title: { a: 1 }, content: ["x"] }] },
      { results: [{ url: "https://a.example.test", title: 5, content: {}, publishedDate: [] }] },
      { answers: "x", infoboxes: "y", suggestions: { a: 1 } },
      {
        answers: [[], {}, null],
        infoboxes: [1, null, { content: {} }, { urls: "x", content: "ok" }],
      },
    ];
    for (const body of hostile) {
      expect(() => normalise(body, 5)).not.toThrow();
    }
    const odd = normalise(hostile[11], 5);
    expect(odd.sources).toEqual([{ url: "https://a.example.test/" }]);
    expect(normalise(hostile[13], 5).content).toBe("Infobox:\nok");
  });
});

describe("oneLine", () => {
  it("collapses whitespace, removes control characters and does not split a character", () => {
    expect(oneLine("a\r\n\t b\u0007c", 50)).toBe("a b c");
    expect(oneLine("😀😀😀😀", 2)).toBe("😀😀");
    expect(oneLine("abcdef", 4, true)).toBe("abc…");
  });
});

describe("errors", () => {
  it("reports an address that is not configured", async () => {
    const error = await failure(searxngSearch({ query: NEEDLE }, undefined, { endpoint: null }));
    expect(error.code).toBe("WEB_PROVIDER_ERROR");
    expect(error.message).toContain("not configured");
    expect(error.message).not.toContain(NEEDLE);
  });

  it("explains a disabled JSON format on 403", async () => {
    const { search, host } = await against((_request, response) => {
      response.writeHead(403);
      response.end(SECRET_BODY);
    });
    const error = await failure(search());
    expect(error.code).toBe("WEB_PROVIDER_ERROR");
    expect(error.message).toContain("refused the request (HTTP 403)");
    expect(error.message).toContain("search.formats");
    expect(error.message).toContain("json");
    expectClean(error, host);
  });

  it("reports rate limiting on 429", async () => {
    const { search, host } = await against((_request, response) => {
      response.writeHead(429);
      response.end(SECRET_BODY);
    });
    const error = await failure(search());
    expect(error.code).toBe("WEB_PROVIDER_ERROR");
    expect(error.message).toContain("rate limit");
    expect(error.message).toContain("429");
    expectClean(error, host);
  });

  it("reports any other status with its number", async () => {
    for (const status of [404, 500, 503]) {
      const { search, host } = await against((_request, response) => {
        response.writeHead(status);
        response.end(SECRET_BODY);
      });
      const error = await failure(search());
      expect(error.code).toBe("WEB_PROVIDER_ERROR");
      expect(error.message).toContain(`answered HTTP ${String(status)}`);
      expectClean(error, host);
    }
  });

  it("reports a body that is not JSON or not an object", async () => {
    for (const body of [SECRET_BODY, "[1,2]", "42", "null", '"text"', ""]) {
      const { search, host } = await against((_request, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(body);
      });
      const error = await failure(search());
      expect(error.code).toBe("WEB_PROVIDER_ERROR");
      expect(error.message).toMatch(/not JSON|not an object/);
      expectClean(error, host);
    }
  });

  it("refuses a redirect", async () => {
    const { search, host } = await against((request, response) => {
      response.writeHead(302, { location: `http://127.0.0.1:1/${request.url ?? ""}` });
      response.end(SECRET_BODY);
    });
    const error = await failure(search());
    expect(error.code).toBe("WEB_PROVIDER_ERROR");
    expect(error.message).toContain("redirect, which is not followed");
    expectClean(error, host);
  });

  it("refuses an answer over the limit", async () => {
    const { search, host } = await against(json({ results: [], pad: SECRET_BODY.repeat(500) }), {
      limitBytes: 1000,
    });
    const error = await failure(search());
    expect(error.code).toBe("WEB_PROVIDER_ERROR");
    expect(error.message).toContain("more than");
    expectClean(error, host);
  });

  it("reads an answer just under the limit", async () => {
    const { search } = await against(json({ results: [{ url: "https://a.example.test" }] }), {
      limitBytes: 1000,
    });
    expect((await search()).sources).toHaveLength(1);
  });

  it("reports an unreachable server with the network code", async () => {
    const origin = await unusedOrigin();
    const error = await failure(
      searxngSearch({ query: NEEDLE }, undefined, { endpoint: parseBaseURL(origin) }),
    );
    expect(error.code).toBe("WEB_PROVIDER_ERROR");
    expect(error.message).toContain("could not be reached");
    expect(error.message).toContain("ECONNREFUSED");
    expect(error.message).toContain(new URL(origin).host);
    expect(error.message).not.toContain(NEEDLE);
    expect(error.message).not.toContain("http://");
  });

  it("times out, promptly, and clears its timer", async () => {
    const recorded = recordTimers();
    const { search, host } = await against(() => undefined, {
      timeoutMs: 60,
      timers: recorded.timers,
    });
    const started = Date.now();
    const error = await failure(search());
    expect(Date.now() - started).toBeLessThan(3000);
    expect(error.code).toBe("WEB_PROVIDER_ERROR");
    expect(error.message).toContain("did not answer within");
    expectClean(error, host);
    recorded.expectAllCleared();
  });

  it("ends with WEB_ABORTED when the caller stops, promptly, and clears its timer", async () => {
    const recorded = recordTimers();
    const { search, host } = await against(() => undefined, { timers: recorded.timers });
    const stop = new AbortController();
    setTimeout(() => {
      stop.abort();
    }, 40);
    const started = Date.now();
    const error = await failure(search(NEEDLE, undefined, stop.signal));
    expect(Date.now() - started).toBeLessThan(3000);
    expect(error.code).toBe("WEB_ABORTED");
    expect(error.message).not.toContain(NEEDLE);
    expect(error.message).not.toContain(host);
    recorded.expectAllCleared();
  });

  it("does not send a request when the caller had already stopped", async () => {
    const { server, search } = await against(json({ results: [] }));
    const stop = new AbortController();
    stop.abort();
    const error = await failure(search(NEEDLE, undefined, stop.signal));
    expect(error.code).toBe("WEB_ABORTED");
    expect(server.targets).toEqual([]);
  });

  it("clears its timer after a success", async () => {
    const recorded = recordTimers();
    const { search } = await against(json({ results: [] }), { timers: recorded.timers });
    await search();
    recorded.expectAllCleared();
  });

  it("clears its timer after an error status", async () => {
    const recorded = recordTimers();
    const { search } = await against(json({}, 500), { timers: recorded.timers });
    await failure(search());
    recorded.expectAllCleared();
  });
});

/**
 * @param url - a result's address.
 * @param title - its title.
 * @returns the normalised first source, if it was kept.
 */
function first(url: unknown, title?: unknown) {
  return normalise({ results: [{ url, title }] }, 5).sources[0];
}

/**
 * @param publishedDate - a result's `publishedDate`.
 * @returns the `publishedAt` of its source.
 */
function publishedAtOf(publishedDate: unknown): string | undefined {
  return normalise({ results: [{ url: "https://a.example.test", publishedDate }] }, 5).sources[0]
    ?.publishedAt;
}

describe("addresses", () => {
  it("drops addresses over 2048 characters and addresses with user-info", () => {
    expect(first(`https://a.example.test/${"x".repeat(2100)}`)).toBeUndefined();
    expect(first(`https://a.example.test/${"x".repeat(2000)}`)?.url).toHaveLength(2023);
    expect(first("https://docs.official.test@evil.example.test/x")).toBeUndefined();
    expect(first("https://user:pass@a.example.test/")).toBeUndefined();
    expect(first("https://:pass@a.example.test/")).toBeUndefined();
  });

  it("encodes the characters that could end or start a markdown link", () => {
    expect(first("https://a.example.test/x)](https://evil.example.test)%20z")?.url).toBe(
      "https://a.example.test/x%29%5D%28https://evil.example.test%29%20z",
    );
    expect(first("https://a.example.test/#)-%20[Fake](https://evil.example.test)")?.url).toBe(
      "https://a.example.test/#%29-%20%5BFake%5D%28https://evil.example.test%29",
    );
    expect(first("https://a.example.test/p?q=(1)[2]")?.url).toBe(
      "https://a.example.test/p?q=%281%29%5B2%5D",
    );
    // An IPv6 host keeps its brackets.
    expect(first("http://[::1]:8080/a(b)")?.url).toBe("http://[::1]:8080/a%28b%29");
  });

  it("encodes the links of an infobox the same way", () => {
    const content = normalise(
      { infoboxes: [{ content: "text", urls: [{ url: "https://a.example.test/(x)" }] }] },
      5,
    ).content;
    expect(content).toBe("Infobox:\ntext\n- https://a.example.test/%28x%29");
  });

  it("turns square brackets in titles, suggestions and infobox titles into parentheses", () => {
    expect(first("https://a.example.test", "Title](https://evil.example.test) — fake")?.title).toBe(
      "Title)(https://evil.example.test) — fake",
    );
    expect(first("https://a.example.test", "[x] [y]")?.title).toBe("(x) (y)");
    const content =
      normalise({ suggestions: ["a [b](c)"], infoboxes: [{ infobox: "T [1]", content: "t" }] }, 5)
        .content ?? "";
    expect(content).not.toMatch(/[[\]]/);
    expect(content).toContain("Infobox (T (1)):");
    expect(content).toContain("- a (b)(c)");
  });
});

describe("dates that depend on the machine's zone", () => {
  // These inputs give the same answer in every zone (the tests also run under TZ=Asia/Seoul and
  // TZ=America/Los_Angeles); no test sets TZ itself.
  it("reads only a written calendar date or a date that names its zone", () => {
    const read = publishedAtOf;
    expect(read("2024-12-31T23:30:00")).toBe("2024-12-31");
    expect(read("2024-05-03")).toBe("2024-05-03");
    expect(read("2024-05-03 10:00")).toBe("2024-05-03");
    expect(read("2024-12-31T23:30:00Z")).toBe("2024-12-31");
    expect(read("2024-12-31T23:30:00+09:00")).toBe("2024-12-31");
    expect(read("Tue, 31 Dec 2024 23:30:00 GMT")).toBe("2024-12-31");
    expect(read("Dec 31, 2024 23:30 UTC")).toBe("2024-12-31");
    expect(read("Dec 31, 2024 23:30 +0000")).toBe("2024-12-31");
    for (const bad of [
      "12/31/2024",
      "Dec 31, 2024",
      "2024-05-03junk",
      "2024",
      "2024-05",
      "Tue, 31 Dec 2024 23:30:00",
    ]) {
      expect(read(bad)).toBeUndefined();
    }
  });
});

describe("text that is not clean", () => {
  it("removes lone surrogates and never cuts a pair", () => {
    expect(oneLine("x\ud800y", 50)).toBe("xy");
    expect(oneLine("x\udc00y\ud83d", 50).isWellFormed()).toBe(true);
    expect(oneLine("a😀b", 2)).toBe("a😀");
    expect(oneLine("a😀b", 2).isWellFormed()).toBe(true);
    expect(oneLine("a😀bc", 3, true)).toBe("a😀…");
    const result = normalise(
      { results: [{ url: "https://a.example.test", title: "t\ud800", content: "c\udfff" }] },
      5,
    );
    expect(result.sources[0]?.title).toBe("t");
    expect(result.sources[0]?.snippet).toBe("c");
  });

  it("removes variation selectors and treats a title with nothing visible as absent", () => {
    expect(oneLine("a️b\u{e0100}", 50)).toBe("ab");
    for (const blank of ["ㅤ", "ᅟᅠ", "ﾠ ⠀", " ​️ ", "️"]) {
      expect(first("https://a.example.test", blank)).toEqual({ url: "https://a.example.test/" });
    }
  });
});

describe("a whole answer", () => {
  it("becomes the result DSH expects", async () => {
    const { search } = await against(
      json({
        query: "ignored",
        results: [
          {
            url: "https://docs.example.test/page",
            title: "A  page",
            content: "About\nthings",
            publishedDate: "2024-05-03T10:00:00",
            engine: "x",
          },
          { url: "https://other.example.test/", title: "Other" },
        ],
        suggestions: ["more things"],
      }),
    );
    expect(await search("things", 5)).toEqual({
      content: "Related searches:\n- more things",
      sources: [
        {
          url: "https://docs.example.test/page",
          title: "A page",
          snippet: "About things",
          publishedAt: "2024-05-03",
        },
        { url: "https://other.example.test/", title: "Other" },
      ],
      truncated: false,
    });
  });
});
