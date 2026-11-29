import { Context } from "@deepseek-ai/cordis";
import type { WebSearchProvider } from "@deepseek-ai/dsh-web";
import { describe, expect, it, onTestFinished } from "vitest";
import CsWebSearch, { SEARCH_PROVIDER_ID, type Config } from "./index.ts";
import { json, startServer } from "./testing/server.ts";

/**
 * @param value - an object that has the shape of the type it is used as.
 * @returns it, typed.
 */
function standIn<T>(value: unknown, ..._witness: T[]): T {
  // The test builds the value so that it has the shape `T` names; nothing here can check that.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return value as T;
}

/**
 * Mount the plugin on a context with a stand-in `web` service that records the registrations.
 * @param config - the plugin's configuration.
 * @returns the context, the registered providers and the number of disposals.
 */
async function mount(config: Config) {
  const context = new Context();
  onTestFinished(async () => {
    await context.fiber.dispose();
  });
  const registered: WebSearchProvider[] = [];
  const disposed: string[] = [];
  context.provide(
    "web",
    standIn({
      registerSearchProvider(provider: WebSearchProvider) {
        registered.push(provider);
        return () => {
          disposed.push(provider.id);
        };
      },
    }),
  );
  const plugin = context.plugin(CsWebSearch, config);
  await plugin.await();
  return { context, registered, disposed, plugin };
}

describe("csWebSearch", () => {
  it("registers one provider, available without a server and not ready", async () => {
    const { registered } = await mount({});
    expect(registered).toHaveLength(1);
    const [provider] = registered;
    expect(provider?.id).toBe(SEARCH_PROVIDER_ID);
    expect(SEARCH_PROVIDER_ID).toBe("cs-searxng");
    expect(provider?.title).toBe("SearXNG");
    expect(provider?.available()).toBe(true);
    expect(await provider?.ready?.(undefined)).toBe(false);
    await expect(provider?.search({ query: "x" })).rejects.toMatchObject({
      code: "WEB_PROVIDER_ERROR",
      message: expect.stringContaining("not configured"),
    });
  });

  it("is not ready for an unusable address", async () => {
    for (const baseURL of [
      "",
      "search.example.test",
      "ftp://search.example.test",
      "https://u:p@search.example.test",
    ]) {
      const { registered } = await mount({ baseURL });
      expect(await registered[0]?.ready?.(undefined)).toBe(false);
    }
  });

  it("is ready for a usable address and searches through to the server", async () => {
    const server = await startServer(
      json({ results: [{ url: "https://a.example.test/", title: "A" }] }),
    );
    const { registered } = await mount({ baseURL: `${server.origin}/searx/`, language: "ko" });
    const [provider] = registered;
    expect(provider?.available()).toBe(true);
    expect(await provider?.ready?.(undefined)).toBe(true);
    const result = await provider?.search({ query: "고양이 & cats", maxResults: 3 });
    expect(result).toEqual({
      sources: [{ url: "https://a.example.test/", title: "A" }],
      truncated: false,
    });
    expect(server.targets).toHaveLength(1);
    const query = new URL(`http://x${server.targets[0] ?? ""}`);
    expect(query.pathname).toBe("/searx/search");
    expect(query.searchParams.get("q")).toBe("고양이 & cats");
    expect(query.searchParams.get("language")).toBe("ko");
  });

  it("ignores a language that is not a code", async () => {
    const server = await startServer(json({ results: [] }));
    const { registered } = await mount({ baseURL: server.origin, language: "korean!" });
    await registered[0]?.search({ query: "x" });
    expect(server.targets[0]).not.toContain("language");
  });

  it("removes the provider with the plugin", async () => {
    const { registered, disposed, plugin } = await mount({});
    expect(disposed).toEqual([]);
    await plugin.dispose();
    expect(disposed).toEqual([registered[0]?.id]);
  });
});
