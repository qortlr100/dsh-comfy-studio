import type { WireCatalogEntry, WireProject, WireState } from "@cs/api/wire";
import type { RecordProgress } from "@cs/project/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenEvents, StreamEvent } from "./event-stream.ts";
import type { HostSource } from "./host.ts";
import type { WorkspaceRow } from "./navigation.ts";
import { FEED_DEBOUNCE_MS, canRedo, canUndo, createProjectFeed } from "./project-feed.ts";
import type { OperationInfo, ProjectFeed } from "./service.ts";
import { createShellStore } from "./store.ts";
import { strings } from "./strings.ts";
import type { FeedReads } from "./view-api.ts";

interface Deferred<T> {
  resolve(value: T): void;
  reject(error: unknown): void;
}

/** Reads that answer only when the test says so, in any order. */
function fakeReads() {
  const states: { projectId: string; answer: Deferred<WireState> }[] = [];
  const catalogs: Deferred<WireCatalogEntry[]>[] = [];
  const labels: Deferred<OperationInfo[]>[] = [];
  const pending = <T>(list: Deferred<T>[]): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      list.push({ resolve, reject });
    });
  const reads: FeedReads = {
    state: (projectId) =>
      new Promise<WireState>((resolve, reject) => {
        states.push({ projectId, answer: { resolve, reject } });
      }),
    catalog: () => pending(catalogs),
    operations: () => pending(labels),
  };
  return { reads, states, catalogs, labels };
}

/** A stream face that records every open and close and can send events. */
function fakeStreams() {
  const streams: { url: string; closed: boolean; send(event: StreamEvent, data?: string): void }[] =
    [];
  const open: OpenEvents = (url, onEvent) => {
    const stream = { url, closed: false, send: onEvent };
    streams.push(stream);
    return () => {
      stream.closed = true;
    };
  };
  return { open, streams };
}

function workspacesSource(items: WorkspaceRow[]) {
  let value = { items };
  const listeners = new Set<() => void>();
  const source: HostSource<{ readonly items: readonly WorkspaceRow[] }> = {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    source,
    set(next: WorkspaceRow[]) {
      value = { items: next };
      for (const listener of Array.from(listeners)) listener();
    },
    listeners,
  };
}

function isWireState(value: unknown): value is WireState {
  return typeof value === "object" && value !== null && "head" in value;
}

function state(
  head: string,
  records = 1,
  tip = head,
  progress: Record<string, RecordProgress> = {},
): WireState {
  const value: unknown = {
    progress,
    project: { id: "A" },
    head,
    tip,
    components: {
      proj: { records: Array.from({ length: records }, (_, i) => ({ id: `r${String(i)}` })) },
    },
    assets: [],
  };
  if (!isWireState(value)) throw new Error("unreachable");
  return value;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

function isWireProject(value: unknown): value is WireProject {
  return typeof value === "object" && value !== null && "id" in value;
}

function project(id: string): WireProject {
  const value: unknown = {
    id,
    title: id,
    created_at: "2026-11-29T00:00:00.000Z",
    path: `/p/${id}`,
  };
  if (!isWireProject(value)) throw new Error("unreachable");
  return value;
}

function entry(target: string): WireCatalogEntry {
  return {
    primitive: "image",
    provider: "comfy",
    target,
    description: "",
    abilities: [],
    facts: null,
    problem: null,
  };
}

function feedOf(value: WireState | null, projectId = "A"): ProjectFeed {
  return {
    projectId,
    sessionId: null,
    phase: value === null ? "loading" : "ready",
    state: value,
    error: null,
    revision: 1,
  };
}

function setup() {
  const store = createShellStore({ projects: [project("A"), project("B")] });
  const workspaces = workspacesSource([
    { workspaceId: "A", sessionIds: ["sA"] },
    { workspaceId: "B", sessionIds: ["sB"] },
  ]);
  const fake = fakeReads();
  const streams = fakeStreams();
  const feed = createProjectFeed(
    { shell: store, workspaces: workspaces.source },
    fake.reads,
    streams.open,
  );
  return { store, workspaces, feed, ...fake, ...streams };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createProjectFeed", () => {
  it("is none on the home page, with no read and no stream", () => {
    const { feed, states, streams } = setup();
    expect(feed.project.getSnapshot()).toEqual({
      projectId: null,
      sessionId: null,
      phase: "none",
      state: null,
      error: null,
      revision: 0,
    });
    expect(states).toEqual([]);
    expect(streams).toEqual([]);
  });

  it("opening a project loads its state and opens its stream", async () => {
    const { feed, store, states, streams } = setup();
    store.set({ projectId: "A" });
    expect(feed.project.getSnapshot()).toMatchObject({
      projectId: "A",
      phase: "loading",
      state: null,
    });
    expect(states.map((read) => read.projectId)).toEqual(["A"]);
    expect(streams.map((stream) => stream.url)).toEqual(["/cs/events?project=A"]);
    const first = state("r1");
    states[0]?.answer.resolve(first);
    await settle();
    expect(feed.project.getSnapshot()).toMatchObject({
      projectId: "A",
      phase: "ready",
      state: first,
      error: null,
      revision: 1,
    });
  });

  it("closes the old stream on a project switch and drops the old project's late answer", async () => {
    const { feed, store, states, streams } = setup();
    store.set({ projectId: "A" });
    store.set({ projectId: "B" });
    expect(streams[0]?.closed).toBe(true);
    expect(streams[1]).toMatchObject({ url: "/cs/events?project=B", closed: false });
    expect(feed.project.getSnapshot()).toMatchObject({
      projectId: "B",
      phase: "loading",
      state: null,
    });
    states[0]?.answer.resolve(state("a1"));
    await settle();
    expect(feed.project.getSnapshot()).toMatchObject({
      projectId: "B",
      phase: "loading",
      state: null,
    });
    // An event of the closed stream reads nothing.
    streams[0]?.send("record");
    vi.advanceTimersByTime(FEED_DEBOUNCE_MS);
    expect(states).toHaveLength(2);
    const b = state("b1");
    states[1]?.answer.resolve(b);
    await settle();
    expect(feed.project.getSnapshot().state).toBe(b);
  });

  it("drops an answer of the same project that a coming back reopened", async () => {
    const { feed, store, states } = setup();
    store.set({ projectId: "A" });
    store.set({ projectId: null });
    store.set({ projectId: "A" });
    states[0]?.answer.resolve(state("old"));
    await settle();
    expect(feed.project.getSnapshot().phase).toBe("loading");
    const fresh = state("new");
    states[1]?.answer.resolve(fresh);
    await settle();
    expect(feed.project.getSnapshot().state).toBe(fresh);
  });

  it("drops an older read that answers after a newer one", async () => {
    const { feed, store, states } = setup();
    store.set({ projectId: "A" });
    feed.refresh();
    const newer = state("r2");
    states[1]?.answer.resolve(newer);
    await settle();
    states[0]?.answer.resolve(state("r1"));
    await settle();
    expect(feed.project.getSnapshot()).toMatchObject({ state: newer, revision: 1 });
  });

  it("goes back to none on the home page and closes the stream", () => {
    const { feed, store, streams } = setup();
    store.set({ projectId: "A" });
    store.set({ projectId: null });
    expect(streams[0]?.closed).toBe(true);
    expect(feed.project.getSnapshot()).toMatchObject({
      projectId: null,
      phase: "none",
      state: null,
    });
  });

  it("collapses a burst of events into one read 150 ms later", async () => {
    const { store, states, streams } = setup();
    store.set({ projectId: "A" });
    states[0]?.answer.resolve(state("r1"));
    await settle();
    const stream = streams[0];
    stream?.send("record");
    stream?.send("update");
    vi.advanceTimersByTime(FEED_DEBOUNCE_MS - 1);
    stream?.send("line");
    expect(states).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(states).toHaveLength(2);
    vi.advanceTimersByTime(FEED_DEBOUNCE_MS * 4);
    expect(states).toHaveLength(2);
  });

  it("fills the progress from the state, updates it from an event without a read, and drops ended records", async () => {
    const { feed, store, states, streams } = setup();
    expect(feed.progress.getSnapshot()).toEqual({});
    store.set({ projectId: "A" });
    const one = { label: "KSampler", step: { value: 1, max: 4 }, part: null };
    states[0]?.answer.resolve(state("r1", 1, "r1", { r1: one, r2: one }));
    await settle();
    expect(feed.progress.getSnapshot()).toEqual({ r1: one, r2: one });

    // A tick changes the progress alone: no read, and the feed snapshot stays the same object.
    const held = feed.project.getSnapshot();
    const tick = { label: "KSampler", step: { value: 3, max: 4 }, part: { index: 1, count: 2 } };
    streams[0]?.send(
      "progress",
      JSON.stringify({ kind: "progress", record: "r1", progress: tick }),
    );
    vi.advanceTimersByTime(FEED_DEBOUNCE_MS * 4);
    expect(states).toHaveLength(1);
    expect(feed.project.getSnapshot()).toBe(held);
    expect(feed.progress.getSnapshot()).toEqual({ r1: tick, r2: one });

    // Malformed data changes nothing.
    const before = feed.progress.getSnapshot();
    streams[0]?.send("progress", "not json");
    streams[0]?.send("progress");
    expect(feed.progress.getSnapshot()).toBe(before);

    // The next state read holds the unfinished records only.
    streams[0]?.send("update");
    vi.advanceTimersByTime(FEED_DEBOUNCE_MS);
    states[1]?.answer.resolve(state("r2", 1, "r2", { r2: one }));
    await settle();
    expect(feed.progress.getSnapshot()).toEqual({ r2: one });
  });

  it("notifies the progress subscribers on a tick and not the project's", async () => {
    const { feed, store, states, streams } = setup();
    store.set({ projectId: "A" });
    states[0]?.answer.resolve(state("r1"));
    await settle();
    const onProject = vi.fn();
    const onProgress = vi.fn();
    feed.project.subscribe(onProject);
    feed.progress.subscribe(onProgress);
    const progress = { label: null, step: null, part: null };
    streams[0]?.send("progress", JSON.stringify({ kind: "progress", record: "r1", progress }));
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(onProject).not.toHaveBeenCalled();
  });

  it("clears the progress when another project opens or the home page does", async () => {
    const { feed, store, states, streams } = setup();
    store.set({ projectId: "A" });
    const one = { label: null, step: null, part: null };
    states[0]?.answer.resolve(state("r1", 1, "r1", { r1: one }));
    await settle();
    expect(feed.progress.getSnapshot()).toEqual({ r1: one });
    store.set({ projectId: "B" });
    expect(feed.progress.getSnapshot()).toEqual({});
    // A tick of the old stream is dropped.
    streams[0]?.send("progress", JSON.stringify({ kind: "progress", record: "r1", progress: one }));
    expect(feed.progress.getSnapshot()).toEqual({});
    states[1]?.answer.resolve(state("r9", 1, "r9", { r9: one }));
    await settle();
    expect(feed.progress.getSnapshot()).toEqual({ r9: one });
    store.set({ projectId: null });
    expect(feed.progress.getSnapshot()).toEqual({});
  });

  it("reads again on ready, which every (re)connection sends", () => {
    const { store, states, streams } = setup();
    store.set({ projectId: "A" });
    streams[0]?.send("ready");
    vi.advanceTimersByTime(FEED_DEBOUNCE_MS);
    expect(states.map((read) => read.projectId)).toEqual(["A", "A"]);
  });

  it("keeps the last good state on a failed read, then recovers on the next event", async () => {
    const { feed, store, states, streams } = setup();
    store.set({ projectId: "A" });
    const good = state("r1");
    states[0]?.answer.resolve(good);
    await settle();
    streams[0]?.send("record");
    vi.advanceTimersByTime(FEED_DEBOUNCE_MS);
    states[1]?.answer.reject(new Error("offline"));
    await settle();
    expect(feed.project.getSnapshot()).toMatchObject({
      phase: "failed",
      state: good,
      error: strings.stateReadFailed("offline"),
      revision: 1,
    });
    expect(console.warn).toHaveBeenCalledTimes(1);
    streams[0]?.send("line");
    vi.advanceTimersByTime(FEED_DEBOUNCE_MS);
    const next = state("r2");
    states[2]?.answer.resolve(next);
    await settle();
    expect(feed.project.getSnapshot()).toMatchObject({
      phase: "ready",
      state: next,
      error: null,
      revision: 2,
    });
  });

  it("fails with no state when the first read fails, and refresh reads again", async () => {
    const { feed, store, states } = setup();
    store.set({ projectId: "A" });
    states[0]?.answer.reject(new Error("down"));
    await settle();
    expect(feed.project.getSnapshot()).toMatchObject({ phase: "failed", state: null });
    feed.refresh();
    expect(states).toHaveLength(2);
  });

  it("stops reading a project the shell is removing, and reads it again when the removal fails", async () => {
    const { feed, store, states, streams } = setup();
    store.set({ projectId: "A" });
    const good = state("r1");
    states[0]?.answer.resolve(good);
    await settle();
    streams[0]?.send("record");
    store.set({ removing: "A" });
    expect(streams[0]?.closed).toBe(true);
    vi.advanceTimersByTime(FEED_DEBOUNCE_MS);
    feed.refresh();
    expect(states).toHaveLength(1);
    // The frame keeps the last state while the removal runs.
    expect(feed.project.getSnapshot()).toMatchObject({
      projectId: "A",
      phase: "ready",
      state: good,
    });
    store.set({ removing: null });
    expect(states).toHaveLength(2);
    expect(streams).toHaveLength(2);
    expect(streams[1]).toMatchObject({ url: "/cs/events?project=A", closed: false });
  });

  it("removing another project leaves the open one alone", () => {
    const { store, streams } = setup();
    store.set({ projectId: "A" });
    store.set({ removing: "B" });
    expect(streams).toHaveLength(1);
    expect(streams[0]?.closed).toBe(false);
  });

  it("refresh does nothing on the home page", () => {
    const { feed, states } = setup();
    feed.refresh();
    expect(states).toEqual([]);
  });

  it("carries the main session only while it belongs to the open project", () => {
    const { feed, store, workspaces } = setup();
    store.set({ projectId: "A", sessionId: "sA" });
    expect(feed.project.getSnapshot().sessionId).toBe("sA");
    store.set({ sessionId: "sB" });
    expect(feed.project.getSnapshot().sessionId).toBeNull();
    store.set({ sessionId: "sNew" });
    expect(feed.project.getSnapshot().sessionId).toBeNull();
    // dsh lists the new session in A a moment later.
    workspaces.set([
      { workspaceId: "A", sessionIds: ["sA", "sNew"] },
      { workspaceId: "B", sessionIds: ["sB"] },
    ]);
    expect(feed.project.getSnapshot().sessionId).toBe("sNew");
  });

  it("keeps one snapshot object until something changed, and notifies once per change", async () => {
    const { feed, store, workspaces, states } = setup();
    const listener = vi.fn();
    feed.project.subscribe(listener);
    store.set({ projectId: "A", sessionId: "sA" });
    expect(listener).toHaveBeenCalledTimes(1);
    const loading = feed.project.getSnapshot();
    // Shell and workspace changes that leave the feed as it was.
    store.set({ chatRequest: 5 });
    workspaces.set([
      { workspaceId: "A", sessionIds: ["sA"] },
      { workspaceId: "B", sessionIds: ["sB", "x"] },
    ]);
    expect(feed.project.getSnapshot()).toBe(loading);
    expect(listener).toHaveBeenCalledTimes(1);
    states[0]?.answer.resolve(state("r1"));
    await settle();
    expect(listener).toHaveBeenCalledTimes(2);
    const ready = feed.project.getSnapshot();
    expect(feed.project.getSnapshot()).toBe(ready);
  });

  it("dispose closes the stream, clears the timer and drops later answers", async () => {
    const { feed, store, states, streams, workspaces } = setup();
    store.set({ projectId: "A" });
    streams[0]?.send("record");
    feed.dispose();
    expect(streams[0]?.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(workspaces.listeners.size).toBe(0);
    states[0]?.answer.resolve(state("r1"));
    await settle();
    expect(feed.project.getSnapshot().phase).toBe("loading");
    store.set({ projectId: "B" });
    expect(streams).toHaveLength(1);
    feed.refresh();
    expect(states).toHaveLength(1);
  });
});

const tag: OperationInfo = { name: "asset.tag", label: "태그", agent: "run" };
const move: OperationInfo = { name: "asset.move", label: null, agent: "propose" };

describe("catalog and operation labels", () => {
  it("reads both when the first project opens, not before and not again on a switch", () => {
    const { store, catalogs, labels } = setup();
    expect(catalogs).toHaveLength(0);
    store.set({ projectId: "A" });
    store.set({ projectId: "B" });
    expect(catalogs).toHaveLength(1);
    expect(labels).toHaveLength(1);
  });

  it("holds the answers and reads both again on a catalog event", async () => {
    const { feed, store, catalogs, labels, streams, states } = setup();
    expect(feed.catalog.getSnapshot()).toBeNull();
    expect(feed.operationLabels.getSnapshot()).toEqual({});
    expect(feed.operations.getSnapshot()).toEqual([]);
    store.set({ projectId: "A" });
    catalogs[0]?.resolve([entry("one")]);
    labels[0]?.resolve([tag, move]);
    await settle();
    expect(feed.catalog.getSnapshot()).toEqual([entry("one")]);
    expect(feed.operationLabels.getSnapshot()).toEqual({ "asset.tag": "태그" });
    expect(feed.operations.getSnapshot()).toEqual([tag, move]);
    streams[0]?.send("catalog");
    expect(catalogs).toHaveLength(2);
    expect(labels).toHaveLength(2);
    // A catalog event is not a state change.
    vi.advanceTimersByTime(FEED_DEBOUNCE_MS);
    expect(states).toHaveLength(1);
    catalogs[1]?.resolve([entry("two")]);
    await settle();
    expect(feed.catalog.getSnapshot()).toEqual([entry("two")]);
  });

  it("keeps the last value on a failure and the same object for an equal answer", async () => {
    const { feed, store, catalogs, labels, streams } = setup();
    store.set({ projectId: "A" });
    catalogs[0]?.resolve([entry("one")]);
    labels[0]?.resolve([tag]);
    await settle();
    const held = feed.catalog.getSnapshot();
    const heldLabels = feed.operationLabels.getSnapshot();
    const heldOperations = feed.operations.getSnapshot();
    streams[0]?.send("catalog");
    catalogs[1]?.reject(new Error("down"));
    labels[1]?.resolve([{ ...tag }]);
    await settle();
    expect(feed.catalog.getSnapshot()).toBe(held);
    expect(feed.operationLabels.getSnapshot()).toBe(heldLabels);
    expect(feed.operations.getSnapshot()).toBe(heldOperations);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("keeps the operation list on a failed read and takes a changed one", async () => {
    const { feed, store, labels, streams } = setup();
    store.set({ projectId: "A" });
    labels[0]?.resolve([tag]);
    await settle();
    const held = feed.operations.getSnapshot();
    const notified = vi.fn();
    feed.operations.subscribe(notified);
    streams[0]?.send("catalog");
    labels[1]?.reject(new Error("down"));
    await settle();
    expect(feed.operations.getSnapshot()).toBe(held);
    expect(notified).not.toHaveBeenCalled();
    streams[0]?.send("catalog");
    labels[2]?.resolve([tag, move]);
    await settle();
    expect(feed.operations.getSnapshot()).toEqual([tag, move]);
    expect(notified).toHaveBeenCalledTimes(1);
    // The labels did not change: `asset.move` has none.
    expect(feed.operationLabels.getSnapshot()).toEqual({ "asset.tag": "태그" });
  });

  it("delivers custom canvas_read stream events to subscribeStream without scheduling state reads", async () => {
    const { feed, store, streams, states } = setup();
    store.set({ projectId: "A" });
    await settle();
    expect(states).toHaveLength(1);

    const seen: Array<string | undefined> = [];
    const unsubscribe = feed.subscribeStream("canvas_read", (data) => {
      seen.push(data);
    });
    streams[0]?.send("canvas_read", '{"id":"r1","session":"s1"}');
    vi.advanceTimersByTime(FEED_DEBOUNCE_MS);
    expect(seen).toEqual(['{"id":"r1","session":"s1"}']);
    expect(states).toHaveLength(1);

    unsubscribe();
    streams[0]?.send("canvas_read", '{"id":"r2","session":"s1"}');
    expect(seen).toEqual(['{"id":"r1","session":"s1"}']);
  });
});

describe("canUndo and canRedo", () => {
  it("undo needs a step before the current position", () => {
    expect(canUndo(feedOf(null), "A")).toBe(false);
    expect(canUndo(feedOf(state("r0", 1)), "A")).toBe(false);
    expect(canUndo(feedOf(state("r1", 2)), "A")).toBe(true);
    expect(canUndo(feedOf(state("r1", 2), "B"), "A")).toBe(false);
  });

  it("redo needs the current position before the last step", () => {
    expect(canRedo(feedOf(null), "A")).toBe(false);
    expect(canRedo(feedOf(state("r1", 2, "r1")), "A")).toBe(false);
    expect(canRedo(feedOf(state("r1", 2, "r2")), "A")).toBe(true);
    expect(canRedo(feedOf(state("r1", 2, "r2"), "B"), "A")).toBe(false);
  });
});
