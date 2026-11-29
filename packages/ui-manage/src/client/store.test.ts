import type { StorageCheck, StorageStatus } from "@cs/storage/types";
import type { ProjectFeed } from "@cs/ui-shell/service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { job } from "./fixtures.ts";
import { BACKOFF_MAX_MS, POLL_MS, createStorageStore, type StorageShell } from "./store.ts";

/** A hand-made shell face: the answers are queued by the test. */
function fakeShell() {
  const gets: { path: string }[] = [];
  const posts: { path: string; body: unknown }[] = [];
  const failures: unknown[] = [];
  let status: StorageStatus = { configured: true, target: null, jobs: [] };
  let check: StorageCheck = { ok: true, failed: null, message: "" };
  let failNextGet: Error | null = null;
  let failAllGets: Error | null = null;
  const feed: ProjectFeed = {
    projectId: "p",
    sessionId: null,
    phase: "ready",
    state: null,
    error: null,
    revision: 1,
  };
  const shell: StorageShell = {
    project: { getSnapshot: () => feed, subscribe: () => () => undefined },
    api: {
      run: () => Promise.reject(new Error("unused")),
      check: () => Promise.resolve([]),
      undo: () => Promise.resolve(),
      redo: () => Promise.resolve(),
      cancelRecord: () => Promise.reject(new Error("unused")),
      acceptStale: () => Promise.reject(new Error("unused")),
      decideProposal: () => Promise.reject(new Error("unused")),
      history: () => Promise.reject(new Error("unused")),
      get(path) {
        gets.push({ path });
        if (failAllGets !== null) return Promise.reject(failAllGets);
        if (failNextGet !== null) {
          const error = failNextGet;
          failNextGet = null;
          return Promise.reject(error);
        }
        return Promise.resolve(status);
      },
      text: () => Promise.resolve(""),
      post(path, body) {
        posts.push({ path, body });
        return Promise.resolve(path.endsWith("/check") ? check : job({ status: "running" }));
      },
      upload: () => Promise.resolve({}),
    },
    reportFailure: (failure) => {
      failures.push(failure);
    },
  };
  return {
    shell,
    gets,
    posts,
    failures,
    setStatus(next: StorageStatus) {
      status = next;
    },
    setCheck(next: StorageCheck) {
      check = next;
    },
    failAllGets(error: Error | null) {
      failAllGets = error;
    },
    failGet(error: Error) {
      failNextGet = error;
    },
  };
}

describe("createStorageStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the status when watched", async () => {
    const fake = fakeShell();
    fake.setStatus({ configured: false, target: null, jobs: [] });
    const store = createStorageStore(fake.shell);
    expect(store.state.getSnapshot().phase).toBe("loading");
    store.control.watch();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.gets).toEqual([{ path: "/api/cs/storage" }]);
    expect(store.state.getSnapshot()).toMatchObject({
      phase: "ready",
      status: { configured: false },
    });
  });

  it("polls every two seconds while a copy of the open project runs, and stops when it ends", async () => {
    const fake = fakeShell();
    fake.setStatus({ configured: true, target: null, jobs: [job({ status: "running" })] });
    const store = createStorageStore(fake.shell);
    store.control.watch();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.gets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fake.gets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fake.gets).toHaveLength(3);
    // The copy ends: the next read is the last.
    fake.setStatus({ configured: true, target: null, jobs: [job({ status: "done" })] });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fake.gets).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(POLL_MS * 5);
    expect(fake.gets).toHaveLength(4);
    expect(store.state.getSnapshot().status?.jobs[0]?.status).toBe("done");
  });

  it("stops polling when the view leaves", async () => {
    const fake = fakeShell();
    fake.setStatus({ configured: true, target: null, jobs: [job({ status: "running" })] });
    const store = createStorageStore(fake.shell);
    const stop = store.control.watch();
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(POLL_MS * 5);
    expect(fake.gets).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts a copy for the open project and then reads the status", async () => {
    const fake = fakeShell();
    const store = createStorageStore(fake.shell);
    store.control.watch();
    await vi.advanceTimersByTimeAsync(0);
    fake.setStatus({ configured: true, target: null, jobs: [job({ status: "running" })] });
    await store.control.mirror();
    expect(fake.posts).toEqual([{ path: "/api/cs/storage/mirror", body: { project: "p" } }]);
    expect(store.state.getSnapshot().starting).toBe(false);
    expect(store.state.getSnapshot().status?.jobs[0]?.status).toBe("running");
    // The running copy is followed.
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fake.gets).toHaveLength(3);
  });

  it("keeps the answer of a connection check", async () => {
    const fake = fakeShell();
    fake.setCheck({ ok: false, failed: "put", message: "denied" });
    const store = createStorageStore(fake.shell);
    store.control.watch();
    await vi.advanceTimersByTimeAsync(0);
    await store.control.check();
    expect(store.state.getSnapshot().check).toEqual({
      running: false,
      result: { ok: false, failed: "put", message: "denied" },
    });
  });

  it("shows a failed first read and recovers on reload", async () => {
    const fake = fakeShell();
    fake.failGet(new Error("down"));
    const store = createStorageStore(fake.shell);
    store.control.watch();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.state.getSnapshot()).toMatchObject({ phase: "failed", error: "down" });
    store.control.reload();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.state.getSnapshot()).toMatchObject({ phase: "ready", error: null });
  });

  it("keeps polling a running copy after a failed read, with a growing wait, and resumes", async () => {
    const fake = fakeShell();
    fake.setStatus({ configured: true, target: null, jobs: [job({ status: "running" })] });
    const store = createStorageStore(fake.shell);
    store.control.watch();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.gets).toHaveLength(1);
    fake.failAllGets(new Error("down"));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fake.gets).toHaveLength(2);
    expect(store.state.getSnapshot().error).toBe("down");
    // The waits double: 2 s, 4 s, 8 s.
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(fake.gets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.gets).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(POLL_MS * 2 - 1);
    expect(fake.gets).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.gets).toHaveLength(4);
    // The service comes back: the next read lands, clears the error and the wait resets.
    fake.failAllGets(null);
    await vi.advanceTimersByTimeAsync(POLL_MS * 4);
    expect(fake.gets).toHaveLength(5);
    expect(store.state.getSnapshot().error).toBeNull();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fake.gets).toHaveLength(6);
  });

  it("caps the wait and stops the timer when the view leaves", async () => {
    const fake = fakeShell();
    fake.setStatus({ configured: true, target: null, jobs: [job({ status: "running" })] });
    const store = createStorageStore(fake.shell);
    const stop = store.control.watch();
    await vi.advanceTimersByTimeAsync(0);
    fake.failAllGets(new Error("down"));
    // The first poll comes after 2 s; the waits after failures are 2, 4, 8, 16, then 30 s each.
    await vi.advanceTimersByTimeAsync(POLL_MS * 8);
    expect(fake.gets).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(POLL_MS * 8 - 1);
    expect(fake.gets).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.gets).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(BACKOFF_MAX_MS - 1);
    expect(fake.gets).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.gets).toHaveLength(7);
    await vi.advanceTimersByTimeAsync(BACKOFF_MAX_MS);
    expect(fake.gets).toHaveLength(8);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(BACKOFF_MAX_MS * 3);
    expect(fake.gets).toHaveLength(8);
  });

  it("does not retry on its own when no copy is running", async () => {
    const fake = fakeShell();
    const store = createStorageStore(fake.shell);
    store.control.watch();
    await vi.advanceTimersByTimeAsync(0);
    fake.failAllGets(new Error("down"));
    store.control.reload();
    await vi.advanceTimersByTimeAsync(BACKOFF_MAX_MS * 2);
    expect(fake.gets).toHaveLength(2);
  });
});
