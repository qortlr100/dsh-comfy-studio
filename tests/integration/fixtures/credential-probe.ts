// A throwaway probe for the credential store (stage 3-5 groundwork). It registers four test-only
// routes on dsh's connection that write, describe, resolve (only a digest and a length come back,
// never the value) and unset one secret under a reference name. dsh's Node loads this file
// directly through a patch row, so it takes its services from `ctx`.

import { createHash } from "node:crypto";
import type { Context } from "@deepseek-ai/cordis";

// `@deepseek-ai/dsh-credentials` does not resolve from tests/ (only packages that list it can
// import it), so the service's surface is declared here. A reference is a branded string at
// runtime (`credentialRef` only checks this pattern), so a string passes as one.
const REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
interface Credentials {
  set(ref: string, value: string): Promise<void>;
  unset(ref: string): Promise<void>;
  describe(ref: string): Promise<unknown>;
  resolve(ref: string): Promise<{ value: string; source: string } | undefined>;
}

interface Route {
  path: string;
  methods: string[];
  requestBody: "buffered";
  fetch: (request: Request) => Promise<Response>;
}

// The services this fixture reads, declared for the root program (see above).
declare module "@deepseek-ai/cordis" {
  interface Context {
    credentials: Credentials;
    connection: { fetch: { register(route: Route): () => Promise<void> | void } };
  }
}

export const PROBE_ROUTES = {
  set: "/api/cs-probe/credential/set",
  describe: "/api/cs-probe/credential/describe",
  resolve: "/api/cs-probe/credential/resolve",
  unset: "/api/cs-probe/credential/unset",
} as const;

export const inject = ["credentials"];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** What a failure looks like on the wire: its class and message, which never hold the value. */
function failure(error: unknown): Response {
  const name = error instanceof Error ? error.constructor.name : "unknown";
  const message = error instanceof Error ? error.message : String(error);
  return json(500, { error: name, message });
}

function route(
  path: string,
  methods: string[],
  run: (url: URL, request: Request) => Promise<Response>,
): Route {
  return {
    path,
    methods,
    requestBody: "buffered",
    fetch: async (request) => {
      try {
        return await run(new URL(request.url), request);
      } catch (error) {
        return failure(error);
      }
    },
  };
}

function refOf(url: URL): string {
  const name = url.searchParams.get("name") ?? "";
  if (!REF_PATTERN.test(name)) throw new TypeError("not a reference name");
  return name;
}

export function apply(ctx: Context): void {
  const credentials = (): Credentials => ctx.credentials;
  ctx.inject(["connection"], (connected) => {
    const routes = [
      route(PROBE_ROUTES.set, ["POST"], async (url, request) => {
        await credentials().set(refOf(url), await request.text());
        return json(200, { ok: true });
      }),
      route(PROBE_ROUTES.describe, ["GET"], async (url) =>
        json(200, await credentials().describe(refOf(url))),
      ),
      route(PROBE_ROUTES.resolve, ["GET"], async (url) => {
        const found = await credentials().resolve(refOf(url));
        if (found === undefined) return json(200, { found: false });
        return json(200, {
          found: true,
          source: found.source,
          length: found.value.length,
          sha256: createHash("sha256").update(found.value).digest("hex"),
        });
      }),
      route(PROBE_ROUTES.unset, ["POST"], async (url) => {
        await credentials().unset(refOf(url));
        return json(200, { ok: true });
      }),
    ];
    for (const entry of routes) {
      connected.effect(() => {
        const dispose = connected.connection.fetch.register(entry);
        return async () => {
          await dispose();
        };
      }, `csProbe ${entry.path}`);
    }
  });
}
