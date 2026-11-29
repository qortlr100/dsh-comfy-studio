import type { WireHistory } from "@cs/api/wire";
import type { ProjectFeed } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import { entries, wireAsset } from "./fixtures.ts";
import { createHistoryStore, type HistoryShell } from "./store.ts";

interface Call {
  query: Readonly<Record<string, unknown>>;
  answer(history: WireHistory): void;
  fail(error: Error): void;
}

/** A hand-made shell face: the feed can be set and every history read waits to be answered. */
function fakeShell() {
  const calls: Call[] = [];
  let feed: ProjectFeed = {
    projectId: "p",
    sessionId: null,
    phase: "ready",
    state: null,
    error: null,
    revision: 1,
  };
  const listeners = new Set<() => void>();
  const shell: HistoryShell = {
    project: {
      getSnapshot: () => feed,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    api: {
      run: () => Promise.reject(new Error("unused")),
      check: () => Promise.resolve([]),
      undo: () => Promise.resolve(),
      redo: () => Promise.resolve(),
      cancelRecord: () => Promise.reject(new Error("unused")),
      acceptStale: () => Promise.reject(new Error("unused")),
      decideProposal: () => Promise.reject(new Error("unused")),
      history(query = {}) {
        return new Promise<WireHistory>((resolve, reject) => {
          calls.push({
            query,
            answer: resolve,
            fail: reject,
          });
        });
      },
      get: () => Promise.resolve({}),
      text: () => Promise.resolve(""),
      post: () => Promise.resolve({}),
      upload: () => Promise.resolve({}),
    },
  };
  const setFeed = (change: Partial<ProjectFeed>): void => {
    feed = { ...feed, ...change };
    for (const listener of listeners) listener();
  };
  return { shell, calls, setFeed, listeners };
}

/** Let the store's awaited continuations run. */
async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function page(ids: string[], current = ids[0] ?? "x"): WireHistory {
  return { entries: entries(ids, current), assets: [] };
}

describe("createHistoryStore", () => {
  it("reads the first page when watched and shows it", async () => {
    const { shell, calls } = fakeShell();
    const store = createHistoryStore(shell, 3);
    expect(store.state.getSnapshot().phase).toBe("idle");
    const stop = store.control.watch();
    expect(store.state.getSnapshot().phase).toBe("loading");
    expect(calls[0]?.query).toEqual({ limit: 3 });
    calls[0]?.answer({ entries: entries(["c", "b", "a"], "c"), assets: [wireAsset("x")] });
    await settle();
    const state = store.state.getSnapshot();
    expect(state.phase).toBe("ready");
    expect(state.entries.map((e) => e.record.id)).toEqual(["c", "b", "a"]);
    expect(state.hasMore).toBe(true);
    expect(Object.keys(state.assets)).toEqual(["x"]);
    stop();
  });

  it("pages older records with the oldest id as the cursor", async () => {
    const { shell, calls } = fakeShell();
    const store = createHistoryStore(shell, 2);
    store.control.watch();
    calls[0]?.answer(page(["d", "c"]));
    await settle();
    const more = store.control.loadMore();
    expect(store.state.getSnapshot().loadingMore).toBe(true);
    expect(calls[1]?.query).toEqual({ limit: 2, before: "c" });
    calls[1]?.answer(page(["b"], "d"));
    await more;
    const state = store.state.getSnapshot();
    expect(state.entries.map((e) => e.record.id)).toEqual(["d", "c", "b"]);
    expect(state.hasMore).toBe(false);
    expect(state.loadingMore).toBe(false);
  });

  it("re-reads the first page on a new revision and keeps the older pages", async () => {
    const { shell, calls, setFeed } = fakeShell();
    const store = createHistoryStore(shell, 2);
    store.control.watch();
    calls[0]?.answer(page(["c", "b"]));
    await settle();
    const more = store.control.loadMore();
    calls[1]?.answer(page(["a"], "c"));
    await more;
    setFeed({ revision: 2 });
    expect(calls[2]?.query).toEqual({ limit: 2 });
    calls[2]?.answer(page(["d", "c"], "d"));
    await settle();
    expect(store.state.getSnapshot().entries.map((e) => e.record.id)).toEqual(["d", "c", "b", "a"]);
  });

  it("drops a first-page answer that a newer read overtook", async () => {
    const { shell, calls, setFeed } = fakeShell();
    const store = createHistoryStore(shell, 5);
    store.control.watch();
    setFeed({ revision: 2 });
    // The second read answers first; the first one arrives late with older news.
    calls[1]?.answer(page(["b", "a"]));
    await settle();
    calls[0]?.answer(page(["a"]));
    await settle();
    expect(store.state.getSnapshot().entries.map((e) => e.record.id)).toEqual(["b", "a"]);
  });

  it("drops an older page when the list changed under it", async () => {
    const { shell, calls, setFeed } = fakeShell();
    const store = createHistoryStore(shell, 2);
    store.control.watch();
    calls[0]?.answer(page(["d", "c"]));
    await settle();
    const more = store.control.loadMore();
    setFeed({ revision: 2 });
    // The re-read does not reach the old tail: the list no longer ends at the cursor.
    calls[2]?.answer(page(["f", "e"], "f"));
    await settle();
    calls[1]?.answer(page(["b"], "d"));
    await more;
    expect(store.state.getSnapshot().entries.map((e) => e.record.id)).toEqual(["f", "e"]);
  });

  it("restarts for another filter and for another project, and ignores answers of the old list", async () => {
    const { shell, calls, setFeed } = fakeShell();
    const store = createHistoryStore(shell, 5);
    store.control.watch();
    calls[0]?.answer(page(["b", "a"]));
    await settle();
    store.control.setFilter({ actor: "agent", status: "all" });
    expect(store.state.getSnapshot().entries).toEqual([]);
    expect(calls[1]?.query).toEqual({ limit: 5, actor: "agent" });
    setFeed({ projectId: "q", revision: 2 });
    expect(store.state.getSnapshot().projectId).toBe("q");
    calls[1]?.answer(page(["old"]));
    await settle();
    expect(store.state.getSnapshot().entries).toEqual([]);
    calls[2]?.answer(page(["n"]));
    await settle();
    expect(store.state.getSnapshot().entries.map((e) => e.record.id)).toEqual(["n"]);
    // The filter survives the project change.
    expect(calls[2]?.query).toEqual({ limit: 5, actor: "agent" });
  });

  it("reports a failed first read and recovers on reload", async () => {
    const { shell, calls } = fakeShell();
    const store = createHistoryStore(shell, 5);
    store.control.watch();
    calls[0]?.fail(new Error("boom"));
    await settle();
    expect(store.state.getSnapshot()).toMatchObject({ phase: "failed", error: "boom" });
    store.control.reload();
    calls[1]?.answer(page(["a"]));
    await settle();
    expect(store.state.getSnapshot()).toMatchObject({ phase: "ready", error: null });
  });

  it("stops following the feed when the last watcher leaves", async () => {
    const { shell, calls, setFeed, listeners } = fakeShell();
    const store = createHistoryStore(shell, 5);
    const stop = store.control.watch();
    expect(listeners.size).toBe(1);
    stop();
    expect(listeners.size).toBe(0);
    setFeed({ revision: 2 });
    expect(calls).toHaveLength(1);
  });
});
