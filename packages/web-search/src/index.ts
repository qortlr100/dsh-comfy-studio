/**
 * The web search backend as the `csWebSearch` Cordis service. It registers one search provider, SearXNG, at DSH's
 * search-provider slot (`ctx.web.registerSearchProvider`), so DSH's own `web_search` tool searches through the
 * configured instance. It is not a feature component: it owns no project state and no operations. Stage plan:
 * `docs/archive/PLAN_2-3h.md`.
 *
 * @module @cs/web-search
 */
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import type {} from "@deepseek-ai/dsh-web";
import { parseBaseURL, parseLanguage, searxngSearch } from "./searxng.ts";

export { SEARCH_TIMEOUT_MS, ANSWER_LIMIT_BYTES } from "./searxng.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The web search backend: registers SearXNG at DSH's search-provider slot. */
    csWebSearch: CsWebSearch;
  }
}

/** The id of the search provider, the value of `searchProvider` in the `web` row. */
export const SEARCH_PROVIDER_ID = "cs-searxng";

/** `csWebSearch` plugin configuration. */
export interface Config {
  /** The SearXNG instance's address, such as `https://search.example.test` (a base path is allowed). */
  baseURL?: string;
  /** A language code such as `ko` or `pt-BR`, sent with every search. */
  language?: string;
}

/** Loader validation. */
export const Config: z<Config> = z.object({
  baseURL: z.string(),
  language: z.string(),
});

/** The web search backend. */
export default class CsWebSearch extends Service {
  static inject = ["web"];
  static Config = Config;

  constructor(ctx: Context, config: Config) {
    super(ctx, "csWebSearch");
    const endpoint = parseBaseURL(config.baseURL);
    const language = parseLanguage(config.language);
    if (config.language !== undefined && config.language !== "" && language === undefined) {
      ctx
        .logger("csWebSearch")
        .warn(
          "The configured search language is not a code such as `ko` or `pt-BR`; it is ignored.",
        );
    }
    if (config.baseURL !== undefined && config.baseURL.trim() !== "" && endpoint === null) {
      ctx
        .logger("csWebSearch")
        .warn(
          "The configured search address is not an http(s) address without user-info, query or fragment.",
        );
    }
    ctx.effect(
      () =>
        ctx.web.registerSearchProvider({
          id: SEARCH_PROVIDER_ID,
          title: "SearXNG",
          description:
            "Searches the web through the configured SearXNG instance. Returns titles, links and excerpts; no API key.",
          // A local check: whether a server is configured is `ready()`'s question.
          available: () => true,
          ready: () => Promise.resolve(endpoint !== null),
          search: (request, signal) => searxngSearch(request, signal, { endpoint, language }),
        }),
      "csWebSearch provider",
    );
  }
}
