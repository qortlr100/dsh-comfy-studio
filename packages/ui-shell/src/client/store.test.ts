import { describe, expect, it, vi } from "vitest";
import { CHAT_TAB_KIND } from "./ids.ts";
import { NO_PROJECT_SUMMARIES, createShellStore } from "./store.ts";
import { NO_VIEW_FIELDS } from "./url-hash.ts";

describe("createShellStore", () => {
  it("starts with defaults merged with the initial patch", () => {
    expect(createShellStore().getSnapshot()).toEqual({
      projects: null,
      projectSummaries: NO_PROJECT_SUMMARIES,
      projectId: null,
      sessionId: undefined,
      view: null,
      viewFields: NO_VIEW_FIELDS,
      viewRequest: null,
      chatRequest: 0,
      chatCollapseRequest: null,
      rightTabKind: CHAT_TAB_KIND,
      navigations: 0,
      restoredSession: undefined,
      failure: null,
      removing: null,
      hashHistoryMode: "replace",
    });
    expect(createShellStore({ projectId: "p" }).getSnapshot().projectId).toBe("p");
  });

  it("resets view, viewFields, and viewRequest on projectId or view change unless provided", () => {
    const store = createShellStore({
      projectId: "a",
      view: "cs-history",
      viewFields: { filter: "agent" },
      viewRequest: { seq: 1, viewId: "cs-history", target: { id: "r1" } },
    });
    store.set({ view: "cs-gallery" });
    expect(store.getSnapshot().viewFields).toBe(NO_VIEW_FIELDS);
    expect(store.getSnapshot().viewRequest).toBeNull();

    store.set({
      projectId: "b",
      view: "cs-timeline",
      viewFields: { timeline: "t2" },
    });
    expect(store.getSnapshot().view).toBe("cs-timeline");
    expect(store.getSnapshot().viewFields).toEqual({ timeline: "t2" });

    store.set({ projectId: "c" });
    expect(store.getSnapshot().view).toBeNull();
    expect(store.getSnapshot().viewFields).toBe(NO_VIEW_FIELDS);
  });

  it("keeps the snapshot and stays silent when nothing changed", () => {
    const store = createShellStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const before = store.getSnapshot();
    store.set({});
    store.set({ projectId: null, sessionId: undefined });
    expect(store.getSnapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it("replaces the snapshot and notifies once per effective change", () => {
    const store = createShellStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const before = store.getSnapshot();
    store.set({ projectId: "p", sessionId: "s" });
    expect(store.getSnapshot()).not.toBe(before);
    expect(store.getSnapshot()).toMatchObject({ projectId: "p", sessionId: "s" });
    expect(listener).toHaveBeenCalledTimes(1);
    const after = store.getSnapshot();
    expect(store.getSnapshot()).toBe(after);
  });

  it("compares with Object.is, so a new list object is a change", () => {
    const store = createShellStore({ projects: [] });
    const listener = vi.fn();
    store.subscribe(listener);
    store.set({ projects: [] });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("stops notifying after unsubscribe and survives removal during notification", () => {
    const store = createShellStore();
    const calls: string[] = [];
    const offFirst = store.subscribe(() => {
      calls.push("first");
      offFirst();
    });
    store.subscribe(() => calls.push("second"));
    store.set({ projectId: "a" });
    store.set({ projectId: "b" });
    expect(calls).toEqual(["first", "second", "second"]);
  });

  it("keeps no state between stores", () => {
    const a = createShellStore();
    const b = createShellStore();
    a.set({ projectId: "p" });
    expect(b.getSnapshot().projectId).toBeNull();
  });
});
