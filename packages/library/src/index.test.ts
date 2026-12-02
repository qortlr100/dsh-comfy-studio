import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import type { ToolDefinition, ToolRunContext } from "@deepseek-ai/dsh-tools";
import { afterEach, describe, expect, it } from "vitest";
import CsLibrary, { libraryDomain } from "./index.ts";
import { memoryLibraryTable } from "./testing/memory.ts";
import { defined, standIn } from "./testing/support.ts";
import { LIBRARY_DOMAIN, LIBRARY_ROUTES, LIBRARY_TOOLS } from "./types.ts";

const contexts: Context[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("csLibrary service", () => {
  it("opens domain, exposes cs_library_list and HTTP routes, and closes on dispose", async () => {
    const context = new Context();
    contexts.push(context);
    const blobsDir = mkdtempSync(join(tmpdir(), "cs-lib-svc-"));
    tempDirs.push(blobsDir);
    const table = memoryLibraryTable();
    let domainOpen = 0;
    const routes = new Map<string, ConnectionFetchRoute>();
    const tools = new Map<string, ToolDefinition>();

    context.provide(
      "storageDomain",
      standIn({
        open: (spec: { name: string }) => {
          if (spec.name !== LIBRARY_DOMAIN) throw new Error(`unexpected domain ${spec.name}`);
          domainOpen += 1;
          return Promise.resolve({
            name: spec.name,
            table: () => table,
            close: () => {
              domainOpen -= 1;
              return Promise.resolve();
            },
          });
        },
      }),
    );
    context.provide(
      "connection",
      standIn({
        fetch: {
          register: (route: ConnectionFetchRoute) => {
            routes.set(route.path, route);
            return () => {
              routes.delete(route.path);
              return Promise.resolve();
            };
          },
        },
      }),
    );
    context.provide(
      "tools",
      standIn({
        register: (def: ToolDefinition) => {
          tools.set(def.name, def);
          return () => tools.delete(def.name);
        },
      }),
    );

    await context.plugin(CsLibrary, { blobsDir }).await();
    expect(libraryDomain.name).toBe(LIBRARY_DOMAIN);
    expect(domainOpen).toBe(1);
    expect([...routes.keys()].toSorted()).toEqual(Object.values(LIBRARY_ROUTES).toSorted());
    expect([...tools.keys()]).toEqual([LIBRARY_TOOLS.list]);

    const lib = defined(context.get("csLibrary"), "csLibrary");
    lib.registerProvider({
      kind: "workflow",
      extract: (_project, item, addBlob) => {
        const sha = addBlob(new TextEncoder().encode("{}"), {
          mime: "application/json",
          name: "base.workflow.json",
        });
        return {
          sourceItemId: item,
          name: "Shared Flux",
          summary: "Base shot flow",
          payload: { graph_blob: sha },
        };
      },
    });
    const item = await lib.publish({ kind: "workflow", project: "ep01", item: "wf_1" });
    expect(lib.hasBlob(Object.keys(item.blobs)[0] ?? "")).toBe(true);

    const listTool = defined(tools.get(LIBRARY_TOOLS.list), LIBRARY_TOOLS.list);
    const toolResult = standIn<{ total: number; items: Array<{ id: string }>; summary: string }>(
      await listTool.execute(
        { kind: "workflow" },
        standIn<ToolRunContext>({ callId: "t1", signal: new AbortController().signal }),
      ),
    );
    expect(toolResult.total).toBe(1);
    expect(toolResult.items[0]?.id).toBe(item.id);
    expect(toolResult.summary).toContain("Shared Flux");

    await context.fiber.dispose();
    contexts.length = 0;
    expect(domainOpen).toBe(0);
    expect(routes.size).toBe(0);
    expect(tools.size).toBe(0);
  });
});
