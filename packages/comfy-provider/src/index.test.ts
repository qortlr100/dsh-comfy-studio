/**
 * The provider plugin on a Cordis context with the real catalog and a stand-in server registry: one entry per runnable
 * server, kept in step with the registry one reconciliation at a time, and gone with the plugin.
 */
import CsCatalog from "@cs/catalog";
import type { OpenedServer, ServerView } from "@cs/comfy-servers";
import { RUNNABLE_SERVER_KINDS } from "@cs/comfy-servers/types";
import { Context } from "@deepseek-ai/cordis";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as provider from "./index.ts";
import { FakeBackend } from "./testing/fake-backend.ts";
import { defined, standIn } from "./testing/support.ts";

const contexts: Context[] = [];
afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose();
});

/** @returns a stored server. */
function serverOf(id: string, fields: Partial<ServerView> = {}): ServerView {
  return {
    id,
    name: `Server ${id}`,
    kind: "local",
    base_url: `http://${id}.test:8188`,
    created_at: "2026-11-30T00:00:00.000Z",
    updated_at: "2026-11-30T00:00:00.000Z",
    secrets: {},
    ...fields,
  };
}

/** A registry that the test changes by hand. */
function standInRegistry(initial: ServerView[]) {
  let servers = initial;
  const listeners = new Set<() => void>();
  const backend = new FakeBackend();
  let active = 0;
  let most = 0;
  let calls = 0;
  let gate: Promise<void> | null = null;
  const declared = new Map<string, string>();
  const registry = {
    async list(): Promise<ServerView[]> {
      calls += 1;
      active += 1;
      most = Math.max(most, active);
      try {
        if (gate !== null) await gate;
        return servers;
      } finally {
        active -= 1;
      }
    },
    onChanged(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open(id: string): Promise<OpenedServer> {
      const server = defined(servers.find((candidate) => candidate.id === id));
      return Promise.resolve({ server, backend, scrub: (text: string) => text });
    },
    declaredFamily(id: string, folder: string, file: string): Promise<string | null> {
      return Promise.resolve(declared.get(JSON.stringify([id, folder, file])) ?? null);
    },
    declareFamily(id: string, folder: string, file: string, family: string | null): Promise<void> {
      if (family === null) declared.delete(JSON.stringify([id, folder, file]));
      else declared.set(JSON.stringify([id, folder, file]), family);
      return Promise.resolve();
    },
  };
  return {
    registry,
    backend,
    declared,
    /** Replace the list and tell the listeners. */
    change(next: ServerView[]): void {
      servers = next;
      for (const listener of listeners) listener();
    },
    hold(promise: Promise<void> | null): void {
      gate = promise;
    },
    listeners: () => listeners.size,
    stats: () => ({ calls, most }),
  };
}

async function mount(initial: ServerView[]) {
  const context = new Context();
  contexts.push(context);
  const registry = standInRegistry(initial);
  context.provide("csComfyServers", standIn(registry.registry));
  await context.plugin(CsCatalog, { factsTimeoutMs: 1000 }).await();
  const fiber = context.plugin(provider, {});
  await fiber.await();
  const targets = (): string[] =>
    context.csCatalog.list({ primitive: "graph", provider: "comfy" }).map((entry) => entry.target);
  return { context, fiber, registry, targets };
}

describe("the Comfy provider plugin", () => {
  it("registers one graph entry per server of a runnable kind", async () => {
    const f = await mount([
      serverOf("aaaaaaaaaa"),
      serverOf("bbbbbbbbbb", { kind: "cloud" }),
      serverOf("cccccccccc", { kind: "runpod" }),
      serverOf("dddddddddd", { kind: "modal" }),
    ]);
    // RunPod is no place to run (the user chose so, 2026-11-30); the settings screen reads the same list.
    expect(provider.RUNNABLE_KINDS).toEqual(["local", "cloud", "modal"]);
    expect(provider.RUNNABLE_KINDS).toBe(RUNNABLE_SERVER_KINDS);
    await vi.waitFor(() => {
      expect(f.targets()).toEqual(["aaaaaaaaaa", "bbbbbbbbbb", "dddddddddd"]);
    });
    const entry = defined(
      f.context.csCatalog.get({ primitive: "graph", provider: "comfy", target: "aaaaaaaaaa" }),
    );
    expect(entry.description).toContain('"Server aaaaaaaaaa"');
    // The declared families go to the registry under the entry's server.
    await entry.declareModelFamily?.("loras", "a.safetensors", "sdxl");
    expect([...f.registry.declared.keys()]).toEqual([
      JSON.stringify(["aaaaaaaaaa", "loras", "a.safetensors"]),
    ]);
    expect(await entry.declaredModelFamily?.("loras", "a.safetensors")).toBe("sdxl");
  });

  it("adds, removes and replaces entries as the registry changes", async () => {
    const f = await mount([serverOf("aaaaaaaaaa"), serverOf("bbbbbbbbbb")]);
    await vi.waitFor(() => {
      expect(f.targets()).toEqual(["aaaaaaaaaa", "bbbbbbbbbb"]);
    });
    const key = { primitive: "graph", provider: "comfy", target: "aaaaaaaaaa" } as const;
    const first = defined(f.context.csCatalog.get(key));

    // A new time only (a secret changed): the same entry, which reads its facts again.
    const stats = vi.spyOn(f.registry.backend, "systemStats");
    await first.facts();
    await first.facts();
    expect(stats).toHaveBeenCalledTimes(1);
    f.registry.change([
      serverOf("aaaaaaaaaa", { updated_at: "2026-11-30T01:00:00.000Z" }),
      serverOf("bbbbbbbbbb"),
    ]);
    await vi.waitFor(() => {
      expect(f.registry.stats().calls).toBe(2);
    });
    // The reconciliation goes on after its read; let it finish.
    await new Promise((done) => setTimeout(done, 10));
    expect(f.context.csCatalog.get(key)).toBe(first);
    await first.facts();
    expect(stats).toHaveBeenCalledTimes(2);

    // A new name: a new entry with the new description. A server gone: its entry gone. A new server: an entry.
    f.registry.change([serverOf("aaaaaaaaaa", { name: "Renamed" }), serverOf("dddddddddd")]);
    await vi.waitFor(() => {
      expect(f.targets().toSorted()).toEqual(["aaaaaaaaaa", "dddddddddd"]);
      expect(f.context.csCatalog.get(key)).not.toBe(first);
    });
    expect(defined(f.context.csCatalog.get(key)).description).toContain('"Renamed"');

    // A server whose kind is no longer runnable leaves the catalog.
    f.registry.change([serverOf("aaaaaaaaaa", { name: "Renamed", kind: "runpod" })]);
    await vi.waitFor(() => {
      expect(f.targets()).toEqual([]);
    });
  });

  it("reconciles one change at a time and catches up with the last", async () => {
    const f = await mount([serverOf("aaaaaaaaaa")]);
    await vi.waitFor(() => {
      expect(f.targets()).toEqual(["aaaaaaaaaa"]);
    });
    const { promise, resolve } = Promise.withResolvers<void>();
    f.registry.hold(promise);
    f.registry.change([serverOf("bbbbbbbbbb")]);
    f.registry.change([serverOf("cccccccccc")]);
    f.registry.change([serverOf("dddddddddd")]);
    f.registry.hold(null);
    resolve();
    await vi.waitFor(() => {
      expect(f.targets()).toEqual(["dddddddddd"]);
    });
    expect(f.registry.stats().most).toBe(1);
    // The first read, the held one, and one more for the changes that came while it was held.
    expect(f.registry.stats().calls).toBe(3);
  });

  it("removes every entry and stops listening when the plugin stops", async () => {
    const f = await mount([serverOf("aaaaaaaaaa"), serverOf("bbbbbbbbbb")]);
    await vi.waitFor(() => {
      expect(f.targets()).toHaveLength(2);
    });
    const { promise, resolve } = Promise.withResolvers<void>();
    f.registry.hold(promise);
    f.registry.change([serverOf("cccccccccc")]);
    await f.fiber.dispose();
    resolve();
    await new Promise((done) => setTimeout(done, 10));
    // The read that was in flight registers nothing after the stop.
    expect(f.targets()).toEqual([]);
    expect(f.registry.listeners()).toBe(0);
  });

  it("logs a registry it cannot read and keeps the entries it has", async () => {
    const f = await mount([serverOf("aaaaaaaaaa")]);
    await vi.waitFor(() => {
      expect(f.targets()).toEqual(["aaaaaaaaaa"]);
    });
    f.registry.registry.list = () => Promise.reject(new Error("storage closed"));
    f.registry.change([]);
    await new Promise((done) => setTimeout(done, 10));
    expect(f.targets()).toEqual(["aaaaaaaaaa"]);
  });
});
