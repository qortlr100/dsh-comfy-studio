import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SEARCH_DEBOUNCE_MS,
  SEARCH_MAX_LENGTH,
  boundQuery,
  createConversationSearch,
  mergeSearchResults,
} from "./search.ts";
import type { ContentPage, SearchSessionInfo } from "./search.ts";

/** A content search whose calls the test answers by hand. */
function fakeSearch() {
  const calls: {
    query: string;
    signal: AbortSignal;
    resolve(page: ContentPage): void;
    reject(error: unknown): void;
  }[] = [];
  const search = (query: string, signal: AbortSignal): Promise<ContentPage> =>
    new Promise<ContentPage>((resolve, reject) => {
      calls.push({ query, signal, resolve, reject });
    });
  return { search, calls };
}

const page = (...ids: string[]): ContentPage => ({
  items: ids.map((sessionId) => ({ sessionId, snippet: `…${sessionId}…` })),
  hasMore: false,
});

const info = (id: string, displayTitle: string, updatedAt: number, blank = false) =>
  ({ id, displayTitle, updatedAt, blank }) satisfies SearchSessionInfo;

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe("createConversationSearch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("matches at once and asks the host after the pause", async () => {
    const { search, calls } = fakeSearch();
    const store = createConversationSearch(search, { limit: 20 });
    store.setText("  cat ");
    expect(store.getSnapshot()).toMatchObject({ text: "  cat ", query: "cat", content: "pending" });
    vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS - 1);
    expect(calls).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(calls.map((call) => call.query)).toEqual(["cat"]);
    calls[0]?.resolve(page("s1", "s2"));
    await settle();
    expect(store.getSnapshot()).toMatchObject({ content: "ready", hasMore: false });
    expect(store.getSnapshot().hits.map((hit) => hit.sessionId)).toEqual(["s1", "s2"]);
  });

  it("waits for the typing to stop: only the last text reaches the host", () => {
    const { search, calls } = fakeSearch();
    const store = createConversationSearch(search, { limit: 20 });
    store.setText("c");
    vi.advanceTimersByTime(100);
    store.setText("ca");
    vi.advanceTimersByTime(100);
    store.setText("cat");
    vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    expect(calls.map((call) => call.query)).toEqual(["cat"]);
  });

  it("aborts the call under way and drops its late answer", async () => {
    const { search, calls } = fakeSearch();
    const store = createConversationSearch(search, { limit: 20 });
    store.setText("cat");
    vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    store.setText("dog");
    expect(calls[0]?.signal.aborted).toBe(true);
    vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    // The old call answers last; it must not replace the new query's hits.
    calls[1]?.resolve(page("d1"));
    calls[0]?.resolve(page("c1"));
    await settle();
    expect(store.getSnapshot().query).toBe("dog");
    expect(store.getSnapshot().hits.map((hit) => hit.sessionId)).toEqual(["d1"]);
  });

  it("drops an answer that comes after the box was cleared", async () => {
    const { search, calls } = fakeSearch();
    const store = createConversationSearch(search, { limit: 20 });
    store.setText("cat");
    vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    store.setText("   ");
    expect(store.getSnapshot()).toMatchObject({ query: "", content: "idle", hits: [] });
    calls[0]?.resolve(page("c1"));
    await settle();
    expect(store.getSnapshot()).toMatchObject({ text: "   ", content: "idle", hits: [] });
  });

  it("keeps the pending call when only spaces around the query change", () => {
    const { search, calls } = fakeSearch();
    const store = createConversationSearch(search, { limit: 20 });
    store.setText("cat");
    vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    store.setText("cat ");
    expect(store.getSnapshot().text).toBe("cat ");
    expect(calls[0]?.signal.aborted).toBe(false);
    vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    expect(calls).toHaveLength(1);
  });

  it("keeps at most the limit and says there is more", async () => {
    const { search, calls } = fakeSearch();
    const store = createConversationSearch(search, { limit: 2 });
    store.setText("cat");
    vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    calls[0]?.resolve(page("a", "b", "c"));
    await settle();
    expect(store.getSnapshot().hits.map((hit) => hit.sessionId)).toEqual(["a", "b"]);
    expect(store.getSnapshot().hasMore).toBe(true);
  });

  it("reports unavailable, quietly, when the host cannot search", async () => {
    const warn = vi.spyOn(console, "warn");
    const error = vi.spyOn(console, "error");
    const { search, calls } = fakeSearch();
    const store = createConversationSearch(search, { limit: 20 });
    store.setText("cat");
    vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    calls[0]?.reject(new Error("no session query"));
    await settle();
    expect(store.getSnapshot()).toMatchObject({ query: "cat", content: "unavailable", hits: [] });
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    warn.mockRestore();
    error.mockRestore();
  });

  it("notifies on every change and stops when disposed", async () => {
    const { search, calls } = fakeSearch();
    const store = createConversationSearch(search, { limit: 20 });
    const listener = vi.fn<() => void>();
    store.subscribe(listener);
    store.setText("cat");
    expect(listener).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    store.dispose();
    expect(calls[0]?.signal.aborted).toBe(true);
    calls[0]?.resolve(page("a"));
    await settle();
    store.setText("dog");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().query).toBe("cat");
  });
});

describe("boundQuery", () => {
  it("drops NUL and cuts at dsh's bound without splitting a surrogate pair", () => {
    expect(boundQuery("a\0b")).toBe("ab");
    expect(boundQuery("x".repeat(SEARCH_MAX_LENGTH + 5))).toHaveLength(SEARCH_MAX_LENGTH);
    const paired = `${"x".repeat(SEARCH_MAX_LENGTH - 1)}😀`;
    expect(boundQuery(paired)).toBe("x".repeat(SEARCH_MAX_LENGTH - 1));
  });
});

describe("mergeSearchResults", () => {
  const projects = [
    { id: "p1", title: "Cat posters" },
    { id: "p2", title: "Dogs" },
  ];
  const workspaces = [
    { workspaceId: "p1", sessionIds: ["a", "b", "blank"] },
    { workspaceId: "p2", sessionIds: ["c", "old"] },
    { workspaceId: "elsewhere", sessionIds: ["x"] },
  ];
  const sessions = {
    a: info("a", "Cat sketch", 1),
    b: info("b", "Lighting", 3),
    c: info("c", "A cat again", 2),
    old: info("old", "Cat archive", 5),
    blank: info("blank", "New chat", 9, true),
    x: info("x", "Cat outside", 9),
  };
  const merge = (query: string, hits: { sessionId: string; snippet: string }[] = []) =>
    mergeSearchResults({ query, projects, workspaces, sessions, archived: ["old"], hits });

  it("matches project and session titles without regard to case, newest session first", () => {
    const results = merge("CAT");
    expect(results.projects.map((project) => project.id)).toEqual(["p1"]);
    expect(results.sessions).toEqual([
      { id: "c", title: "A cat again", projectId: "p2", projectTitle: "Dogs" },
      { id: "a", title: "Cat sketch", projectId: "p1", projectTitle: "Cat posters" },
    ]);
  });

  it("adds content hits after the title matches, a title match taking its snippet", () => {
    const results = merge("cat", [
      { sessionId: "b", snippet: "the cat sat" },
      { sessionId: "a", snippet: "cat in a sketch" },
      { sessionId: "b", snippet: "a second piece" },
    ]);
    expect(results.sessions.map((row) => [row.id, row.snippet])).toEqual([
      ["c", undefined],
      ["a", "cat in a sketch"],
      ["b", "the cat sat"],
    ]);
  });

  it("drops hits outside our projects, archived and blank sessions, and unknown ones", () => {
    const results = merge("zzz", [
      { sessionId: "x", snippet: "outside" },
      { sessionId: "old", snippet: "archived" },
      { sessionId: "blank", snippet: "blank" },
      { sessionId: "gone", snippet: "unknown" },
    ]);
    expect(results.sessions).toEqual([]);
  });

  it("gives nothing for a blank query or an unread project list", () => {
    expect(merge("  ")).toEqual({ projects: [], sessions: [] });
    expect(
      mergeSearchResults({
        query: "cat",
        projects: null,
        workspaces,
        sessions,
        archived: [],
        hits: [],
      }),
    ).toEqual({ projects: [], sessions: [] });
  });
});
