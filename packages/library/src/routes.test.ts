import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import { describe, expect, it } from "vitest";
import { libraryRoutes } from "./routes.ts";
import { createMemoryLibrary } from "./testing/memory.ts";
import { LIBRARY_ROUTES } from "./types.ts";
import { defined, standIn } from "./testing/support.ts";

function setup() {
  const lib = createMemoryLibrary();
  lib.store.registerProvider({
    kind: "location",
    extract: (_project, item, addBlob) => {
      const sha = addBlob(new TextEncoder().encode("loc-img"), {
        mime: "image/png",
        name: "cafe.png",
      });
      return {
        sourceItemId: item,
        name: "Night Cafe",
        summary: "Rainy neon corner cafe",
        payload: { portrait: sha },
      };
    },
  });
  const errors: unknown[] = [];
  const routes = new Map<string, ConnectionFetchRoute>(
    libraryRoutes({ store: lib.store, onInternalError: (e) => errors.push(e) }).map((r) => [
      r.path,
      r,
    ]),
  );
  const call = async (path: string, method = "GET", body?: unknown) => {
    const pathname = path.split("?")[0] ?? path;
    const route = defined(routes.get(pathname), pathname);
    const response = await route.fetch(
      new Request(`http://localhost${path}`, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return {
      status: response.status,
      body: standIn<Record<string, unknown>>(await response.json()),
    };
  };
  return { call, errors };
}

describe("libraryRoutes", () => {
  it("handles list, detail, publish, rename, delete and HTTP error codes", async () => {
    const { call, errors } = setup();
    expect((await call(LIBRARY_ROUTES.list)).body["items"]).toEqual([]);

    const badKind = await call(`${LIBRARY_ROUTES.list}?kind=bad`);
    expect(badKind.status).toBe(400);
    expect(badKind.body["code"]).toBe("invalid_params");

    const missing = await call(`${LIBRARY_ROUTES.item}?id=lib-nope`);
    expect(missing.status).toBe(404);
    expect(missing.body["code"]).toBe("unknown_item");

    const published = await call(LIBRARY_ROUTES.publish, "POST", {
      kind: "location",
      project: "ep01",
      item: "loc_1",
    });
    expect(published.status).toBe(200);
    const id = standIn<{ id: string; rev: number }>(published.body["item"]).id;

    const detail = await call(`${LIBRARY_ROUTES.item}?id=${encodeURIComponent(id)}`);
    expect(detail.status).toBe(200);
    expect(standIn<{ name: string }>(detail.body["item"]).name).toBe("Night Cafe");

    const renamed = await call(LIBRARY_ROUTES.rename, "POST", { id, name: "Day Cafe" });
    expect(renamed.status).toBe(200);
    expect(standIn<{ rev: number; name: string }>(renamed.body["item"]).rev).toBe(2);

    const listed = await call(`${LIBRARY_ROUTES.list}?kind=location&query=day`);
    expect(listed.status).toBe(200);
    expect(standIn<unknown[]>(listed.body["items"])).toHaveLength(1);

    const del = await call(LIBRARY_ROUTES.delete, "POST", { id });
    expect(del.status).toBe(200);
    expect(del.body["deleted"]).toBe(id);
    expect(errors).toEqual([]);
  });
});
