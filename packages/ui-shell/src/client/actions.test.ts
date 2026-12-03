import type { WireProject } from "@cs/api/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SEAT_WAIT_MS, createShellActions, projectReader } from "./actions.ts";
import { ApiError } from "./api.ts";
import type { ShellClient } from "./contract.ts";
import type {
  ArchiveResult,
  HostSessionList,
  HostSource,
  HostWorkspaceList,
  ShellHost,
} from "./host.ts";
import { CHAT_TAB_KIND, RIGHT_ASSETS_TAB_KIND } from "./ids.ts";
import type { SessionInfo, WorkspaceRow } from "./navigation.ts";
import { createShellStore } from "./store.ts";
import { strings } from "./strings.ts";

interface FakeSource<T> extends HostSource<T> {
  set(next: T): void;
}

function source<T>(initial: T): FakeSource<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next) {
      value = next;
      for (const listener of Array.from(listeners)) listener();
    },
  };
}

function isWire(value: unknown): value is WireProject {
  return typeof value === "object" && value !== null && "id" in value;
}

function project(id: string, title = id): WireProject {
  const value: unknown = { id, title, created_at: "2026-11-28T00:00:00.000Z", path: `/p/${id}` };
  if (!isWire(value)) throw new Error("unreachable");
  return value;
}

const written = (id: string, updatedAt: number): SessionInfo => ({ id, updatedAt, blank: false });

interface FakeOptions {
  /** Default true: an opened session gets its right-panel seat at once. */
  seats?: boolean;
  ready?: boolean;
  workspaces?: WorkspaceRow[];
  sessions?: SessionInfo[];
  /** dsh's answer to a rename; default success. */
  rename?: (id: string, title: string) => Promise<void>;
  /** dsh's answer to an archive; default success. */
  archive?: (id: string, stopActivity: boolean) => Promise<ArchiveResult>;
  /** Default false: whether the viewport is narrower than 768 px. */
  narrow?: boolean;
}

/** A hand-made dsh face that records what the actions call. */
function fakeHost(options: FakeOptions = {}) {
  const phase = options.ready === false ? "pending" : "ready";
  const calls: string[] = [];
  const workspaces = source<HostWorkspaceList>({
    phase,
    items: options.workspaces ?? [],
    archivedSessionIds: [],
  });
  const sessions = source<HostSessionList>({
    phase,
    byId: Object.fromEntries((options.sessions ?? []).map((info) => [info.id, info])),
  });
  const chatTab = vi.fn<() => void>();
  const mounted = source<string | undefined>(undefined);
  const seat = (id: string): void => {
    if (options.seats !== false) mounted.set(id);
  };
  const host: ShellHost = {
    workspaces,
    sessions,
    mounted,
    knowsSession: (id) => sessions.getSnapshot().byId[id] !== undefined,
    openSession: (id) => {
      calls.push(`openSession ${id}`);
      seat(id);
    },
    openWorkspace: (id) => {
      calls.push(`openWorkspace ${id}`);
      // dsh opens the workspace's blank session, creating it when there is none.
      const blank = `blank-${id}`;
      const list = workspaces.getSnapshot();
      workspaces.set({
        ...list,
        items: list.items.map((item) =>
          item.workspaceId === id && !item.sessionIds.includes(blank)
            ? { ...item, sessionIds: [...item.sessionIds, blank] }
            : item,
        ),
      });
      seat(blank);
      return Promise.resolve();
    },
    sessionPreset: () => undefined,
    selectPreset: () => Promise.reject(new Error("not used by the actions")),
    beginNavigation: () => {
      calls.push("beginNavigation");
    },
    leavePage: () => {
      calls.push("leavePage");
    },
    openChatTab: () => {
      calls.push("openChatTab");
      chatTab();
    },
    collapseRightPanel: () => {
      calls.push("collapseRightPanel");
    },
    isNarrowViewport: () => options.narrow ?? false,
    claimFirstVisit: () => false,
    renameSession: (id, title) => {
      calls.push(`renameSession ${id} ${title}`);
      return options.rename?.(id, title) ?? Promise.resolve();
    },
    archiveSession: (id, stopActivity) => {
      calls.push(`archiveSession ${id}${stopActivity ? " stop" : ""}`);
      return options.archive?.(id, stopActivity) ?? Promise.resolve("archived");
    },
    searchSessions: () => Promise.reject(new Error("not used by the actions")),
    searchLimit: () => 20,
  };
  return { host, calls, workspaces, sessions, mounted, chatTab };
}

/** A view API fake over an in-memory project list. */
function fakeClient(initial: WireProject[]) {
  let list = initial;
  const client = {
    listProjects: vi.fn(() => Promise.resolve([...list])),
    listProjectSummaries: vi.fn(() =>
      Promise.resolve(
        list.map((row) => ({
          project: row.id,
          cover: null,
          edited_at: row.created_at,
        })),
      ),
    ),
    openProjectFolder: vi.fn((folder: string, title?: string) => {
      if (folder.includes("bad"))
        return Promise.reject(new ApiError(400, "invalid_params", "missing records"));
      const adopted = project("adopted", title ?? "adopted");
      list = [...list, adopted];
      return Promise.resolve(adopted);
    }),
    createProject: vi.fn((title: string) => {
      const created = project("new", title);
      list = [...list, created];
      return Promise.resolve(created);
    }),
    renameProject: vi.fn((projectId: string, title: string) => {
      list = list.map((row) => (row.id === projectId ? project(row.id, title) : row));
      return Promise.resolve(title);
    }),
    removeProject: vi.fn((projectId: string) => {
      list = list.filter((row) => row.id !== projectId);
      return Promise.resolve();
    }),
  } satisfies ShellClient;
  return client;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
}

/** Two projects: A with two written sessions, B with none. */
function setup(options: FakeOptions = {}) {
  const fake = fakeHost({
    workspaces: [
      { workspaceId: "A", sessionIds: ["s1", "s2"] },
      { workspaceId: "B", sessionIds: [] },
    ],
    sessions: [written("s1", 1), written("s2", 2)],
    ...options,
  });
  const projects = [project("A"), project("B")];
  const store = createShellStore({ projects });
  const client = fakeClient(projects);
  const actions = createShellActions(fake.host, store, client);
  return { ...fake, store, client, actions };
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("openProject", () => {
  it("opens the project at once and moves the main session to its latest written session", async () => {
    const { actions, store, calls } = setup();
    actions.openProject("A");
    expect(store.getSnapshot().projectId).toBe("A");
    expect(calls).toEqual(["leavePage"]);
    await settle();
    expect(calls).toEqual(["leavePage", "beginNavigation", "openSession s2"]);
  });

  it("counts a navigation of the user, and only those", async () => {
    const { actions, store } = setup();
    expect(store.getSnapshot().navigations).toBe(0);
    actions.openProject("A");
    actions.goHome();
    actions.openSession("s1");
    await settle();
    expect(store.getSnapshot().navigations).toBe(3);
    actions.noteMainSession("s1");
    expect(store.getSnapshot().navigations).toBe(3);
  });

  it("does not keep the blank chat dsh's startup restore opened, and shows the latest written one", async () => {
    const { actions, store, calls } = setup({
      workspaces: [{ workspaceId: "A", sessionIds: ["s1", "s2", "blank-A"] }],
      sessions: [written("s1", 1), written("s2", 2), { id: "blank-A", updatedAt: 3, blank: true }],
    });
    store.set({ sessionId: "blank-A", restoredSession: "blank-A" });
    actions.openProject("A");
    await settle();
    expect(calls).toEqual(["leavePage", "beginNavigation", "openSession s2"]);
    expect(store.getSnapshot().restoredSession).toBeUndefined();
  });

  it("keeps that blank chat once the user has navigated: only the first navigation skips it", async () => {
    const { actions, store, calls } = setup({
      workspaces: [{ workspaceId: "A", sessionIds: ["s1", "blank-A"] }],
      sessions: [written("s1", 1), { id: "blank-A", updatedAt: 3, blank: true }],
    });
    store.set({ sessionId: "blank-A", restoredSession: "blank-A" });
    actions.goHome();
    await settle();
    calls.length = 0;
    // The main session is still the blank chat; by now it counts as the project's current chat.
    actions.openProject("A");
    await settle();
    expect(calls).toEqual(["leavePage"]);
  });

  it("opens the session asked for", async () => {
    const { actions, calls } = setup();
    actions.openProject("A", "s1");
    await settle();
    expect(calls).toEqual(["leavePage", "beginNavigation", "openSession s1"]);
  });

  it("keeps a main session that already belongs to the project and asks for its chat", async () => {
    const { actions, store, calls, mounted } = setup();
    store.set({ sessionId: "s1" });
    mounted.set("s1");
    actions.openProject("A");
    await settle();
    // No session moves; the request makes the subscriptions open the tab `goHome` folded.
    expect(calls).toEqual(["leavePage"]);
    expect(store.getSnapshot().chatRequest).toBe(1);
  });

  it("asks for the chat only once the opened session has its seat", async () => {
    const { actions, store, calls, mounted } = setup({ seats: false });
    store.set({ sessionId: "s9" });
    mounted.set("s9");
    actions.openProject("A");
    await settle();
    expect(calls).toEqual(["leavePage", "beginNavigation", "openSession s2"]);
    // Asking now would open the tab of s9, the session being left.
    expect(store.getSnapshot().chatRequest).toBe(0);
    mounted.set("s2");
    await settle();
    expect(store.getSnapshot().chatRequest).toBe(1);
  });

  it("asks for the chat of the blank session dsh opened, once dsh lists it in the project", async () => {
    const { actions, store, calls } = setup();
    actions.openProject("B");
    await settle();
    expect(calls).toEqual(["leavePage", "openWorkspace B"]);
    expect(store.getSnapshot().chatRequest).toBe(1);
  });

  it("asks again on every return, so a panel folded by going home opens again", async () => {
    const { actions, store } = setup();
    actions.openProject("A");
    await settle();
    actions.goHome();
    actions.openProject("B");
    await settle();
    actions.goHome();
    actions.openProject("A");
    await settle();
    expect(store.getSnapshot().chatRequest).toBe(3);
  });

  it("returns the center to the main session's project when the open fails", async () => {
    const { actions, store, host } = setup();
    store.set({ sessionId: "s1", projectId: "A" });
    host.openWorkspace = () => Promise.reject(new Error("the host refused"));
    actions.openProject("B");
    expect(store.getSnapshot().projectId).toBe("B");
    await settle();
    // The main session is still s1 of A: the center must not show B beside A's chat.
    expect(store.getSnapshot().projectId).toBe("A");
    expect(store.getSnapshot().failure?.message).toBe(strings.actionFailed("the host refused"));
    expect(store.getSnapshot().chatRequest).toBe(0);
  });

  it("reports nothing while the session it keeps has no seat yet", async () => {
    vi.useFakeTimers();
    const { actions, store } = setup({ seats: false });
    store.set({ sessionId: "s1" });
    actions.openProject("A");
    await vi.advanceTimersByTimeAsync(SEAT_WAIT_MS + 1);
    expect(store.getSnapshot().failure).toBeNull();
    expect(store.getSnapshot().chatRequest).toBe(0);
  });

  it("opens the workspace when the project has no session", async () => {
    const { actions, calls } = setup();
    actions.openProject("B");
    await settle();
    expect(calls).toEqual(["leavePage", "openWorkspace B"]);
  });

  it("stops when a later navigation superseded it while the lists loaded", async () => {
    const { actions, store, calls, workspaces, sessions } = setup({ ready: false });
    actions.openProject("A");
    actions.goHome();
    workspaces.set({ ...workspaces.getSnapshot(), phase: "ready" });
    sessions.set({ ...sessions.getSnapshot(), phase: "ready" });
    await settle();
    expect(store.getSnapshot().projectId).toBeNull();
    expect(calls).toEqual(["leavePage", "leavePage", "collapseRightPanel"]);
  });

  it("chooses from the lists anyway when they do not arrive in time", async () => {
    vi.useFakeTimers();
    const { actions, calls } = setup({ ready: false });
    actions.openProject("B");
    await vi.advanceTimersByTimeAsync(4999);
    expect(calls).toEqual(["leavePage"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual(["leavePage", "openWorkspace B"]);
  });

  it("waits for a workspace that reaches the list late", async () => {
    vi.useFakeTimers();
    const { actions, calls, workspaces } = setup();
    actions.openProject("C");
    await vi.advanceTimersByTimeAsync(1000);
    const list = workspaces.getSnapshot();
    workspaces.set({ ...list, items: [...list.items, { workspaceId: "C", sessionIds: [] }] });
    await settle();
    expect(calls).toEqual(["leavePage", "openWorkspace C"]);
  });

  it("reports a workspace that never appears", async () => {
    vi.useFakeTimers();
    const { actions, store, calls } = setup();
    actions.openProject("C");
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.getSnapshot().failure).toEqual({
      seq: 1,
      message: strings.actionFailed(strings.workspaceNotReady),
    });
    expect(calls).toEqual(["leavePage"]);
  });
});

describe("newProject", () => {
  it("creates a project, lists it and opens a blank session in it", async () => {
    const { actions, store, client, calls, workspaces } = setup();
    const list = workspaces.getSnapshot();
    workspaces.set({ ...list, items: [...list.items, { workspaceId: "new", sessionIds: [] }] });
    actions.newProject();
    await settle();
    expect(client.createProject).toHaveBeenCalledWith(strings.newProjectTitle);
    expect(store.getSnapshot().projects?.map((row) => row.id)).toEqual(["A", "B", "new"]);
    expect(store.getSnapshot().projectId).toBe("new");
    expect(calls).toEqual(["leavePage", "openWorkspace new"]);
  });

  it("does not open the project when the user went elsewhere meanwhile", async () => {
    const { actions, store, calls } = setup();
    actions.newProject();
    actions.openProject("B");
    await settle();
    expect(store.getSnapshot().projectId).toBe("B");
    expect(calls).toEqual(["leavePage", "openWorkspace B"]);
  });
});

describe("newChat, openSession, goHome", () => {
  it("opens the workspace's blank session in the project", async () => {
    const { actions, store, calls } = setup();
    actions.newChat("A");
    expect(store.getSnapshot().projectId).toBe("A");
    await settle();
    expect(calls).toEqual(["leavePage", "openWorkspace A"]);
  });

  it("opens the blank chat under the preset the menu picked", async () => {
    const { actions, host } = setup();
    const opened: (string | undefined)[] = [];
    host.openWorkspace = (_id, presetId) => {
      opened.push(presetId);
      return Promise.resolve();
    };
    actions.newChat("A", "cs-director");
    await settle();
    expect(opened).toEqual(["cs-director"]);
  });

  it("reads the roster as ours in the menu's order, and as empty when it cannot be read", async () => {
    const { actions, host } = setup();
    expect(await actions.presets()).toEqual([]);
    host.agentPresets = () => Promise.resolve(["standard", "cs-writer", "comfy-studio"]);
    expect(await actions.presets()).toEqual(["comfy-studio", "cs-writer"]);
    host.agentPresets = () => Promise.reject(new Error("no roster"));
    expect(await actions.presets()).toEqual([]);
  });

  it("opens a listed session after cancelling dsh's pending navigation", async () => {
    const { actions, store, calls } = setup();
    actions.openSession("s1");
    await settle();
    expect(calls).toEqual(["leavePage", "beginNavigation", "openSession s1"]);
    expect(store.getSnapshot().failure).toBeNull();
  });

  it("reports a session dsh does not list", async () => {
    const { actions, store, calls } = setup();
    actions.openSession("nope");
    await settle();
    expect(calls).toEqual(["leavePage"]);
    expect(store.getSnapshot().failure?.message).toBe(strings.actionFailed(strings.unknownSession));
  });

  it("goes home and folds the right panel", () => {
    const { actions, store, calls } = setup();
    store.set({ projectId: "A" });
    actions.goHome();
    expect(store.getSnapshot().projectId).toBeNull();
    expect(calls).toEqual(["leavePage", "collapseRightPanel"]);
  });
});

describe("renameProject and removeProject", () => {
  it("does nothing for an empty or unchanged title", async () => {
    const { actions, client } = setup();
    actions.renameProject("A", "   ");
    actions.renameProject("A", " A ");
    await settle();
    expect(client.renameProject).not.toHaveBeenCalled();
  });

  it("renames with the trimmed title and reads the list again", async () => {
    const { actions, client, store } = setup();
    actions.renameProject("A", "  Next ");
    await settle();
    expect(client.renameProject).toHaveBeenCalledWith("A", "Next");
    expect(store.getSnapshot().projects?.[0]?.title).toBe("Next");
  });

  it("goes home after removing the open project", async () => {
    const { actions, store, calls } = setup();
    store.set({ projectId: "A" });
    actions.removeProject("A");
    await settle();
    expect(store.getSnapshot().projects?.map((row) => row.id)).toEqual(["B"]);
    expect(store.getSnapshot().projectId).toBeNull();
    expect(calls).toEqual(["leavePage", "collapseRightPanel"]);
  });

  it("marks the project as being removed until the center has left it", async () => {
    const { actions, store, client } = setup();
    store.set({ projectId: "A" });
    const seen: (string | null)[] = [];
    client.removeProject.mockImplementation(() => {
      seen.push(store.getSnapshot().removing);
      return Promise.resolve();
    });
    store.subscribe(() => {
      const { projectId, removing } = store.getSnapshot();
      // Never back on the removed project with the mark gone.
      if (projectId === "A" && removing === null && seen.length > 0) seen.push("resumed");
    });
    actions.removeProject("A");
    await settle();
    expect(seen).toEqual(["A"]);
    expect(store.getSnapshot()).toMatchObject({ projectId: null, removing: null });
  });

  it("clears the mark when the removal fails", async () => {
    const { actions, store, client } = setup();
    store.set({ projectId: "A" });
    client.removeProject.mockRejectedValue(new Error("busy"));
    actions.removeProject("A");
    await settle();
    expect(store.getSnapshot()).toMatchObject({ projectId: "A", removing: null });
    expect(store.getSnapshot().failure?.message).toBe(strings.actionFailed("busy"));
  });

  it("stays on the open project after removing another", async () => {
    const { actions, store, calls } = setup();
    store.set({ projectId: "B" });
    actions.removeProject("A");
    await settle();
    expect(store.getSnapshot().projectId).toBe("B");
    expect(calls).toEqual([]);
  });
});

describe("failures", () => {
  it("shows each failure with a growing seq and dismisses only the shown one", async () => {
    const { actions, store, client } = setup();
    client.renameProject.mockRejectedValue(new Error("boom"));
    actions.renameProject("A", "X");
    await settle();
    expect(store.getSnapshot().failure).toEqual({ seq: 1, message: strings.actionFailed("boom") });
    actions.renameProject("A", "Y");
    await settle();
    expect(store.getSnapshot().failure?.seq).toBe(2);
    actions.dismissFailure(1);
    expect(store.getSnapshot().failure?.seq).toBe(2);
    actions.dismissFailure(2);
    expect(store.getSnapshot().failure).toBeNull();
    expect(console.warn).toHaveBeenCalledTimes(2);
  });

  it("shows nothing when the chat tab cannot open for want of a seat", () => {
    const { actions, store, chatTab, calls } = setup();
    chatTab.mockImplementation(() => {
      throw new Error("sidebarRight: no session surface is mounted");
    });
    expect(() => {
      actions.showChat();
    }).not.toThrow();
    expect(calls).toEqual(["openChatTab"]);
    expect(store.getSnapshot().failure).toBeNull();
  });

  it("records the main session the center reports", () => {
    const { actions, store } = setup();
    actions.noteMainSession("s2");
    expect(store.getSnapshot().sessionId).toBe("s2");
  });
});

describe("newProject, pressed twice", () => {
  it("makes one project while the first creation is pending", async () => {
    const { actions, client } = setup();
    actions.newProject();
    actions.newProject();
    await settle();
    expect(client.createProject).toHaveBeenCalledTimes(1);
    actions.newProject();
    await settle();
    expect(client.createProject).toHaveBeenCalledTimes(2);
  });
});

describe("showChat", () => {
  it("opens the chat tab of the mounted seat", () => {
    const { actions, calls } = setup();
    actions.showChat();
    expect(calls).toEqual(["openChatTab"]);
  });

  it("enters the open project again when no seat is on screen", async () => {
    const { actions, store, calls, chatTab } = setup();
    store.set({ projectId: "B" });
    chatTab.mockImplementationOnce(() => {
      throw new Error("no session surface is mounted");
    });
    actions.showChat();
    await settle();
    expect(calls).toEqual(["openChatTab", "leavePage", "openWorkspace B"]);
    expect(store.getSnapshot().chatRequest).toBe(1);
    expect(store.getSnapshot().failure).toBeNull();
  });

  it("does nothing on the home page", async () => {
    const { actions, calls, chatTab } = setup();
    chatTab.mockImplementationOnce(() => {
      throw new Error("no session surface is mounted");
    });
    actions.showChat();
    await settle();
    expect(calls).toEqual(["openChatTab"]);
  });
});

describe("dispose", () => {
  it("ends a pending navigation at its next step and ignores later calls", async () => {
    const { actions, calls, workspaces, sessions } = setup({ ready: false });
    actions.openProject("A");
    actions.dispose();
    workspaces.set({ ...workspaces.getSnapshot(), phase: "ready" });
    sessions.set({ ...sessions.getSnapshot(), phase: "ready" });
    await settle();
    actions.openProject("B");
    actions.goHome();
    await settle();
    expect(calls).toEqual(["leavePage"]);
  });
});

describe("projectReader", () => {
  it("drops an older read that answers after a newer one", async () => {
    const store = createShellStore();
    const answers: ((projects: WireProject[]) => void)[] = [];
    const client: ShellClient = {
      listProjects: () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
      createProject: () => Promise.reject(new Error("unused")),
      renameProject: () => Promise.reject(new Error("unused")),
      removeProject: () => Promise.reject(new Error("unused")),
    };
    const read = projectReader(store, client);
    const first = read();
    const second = read();
    answers[1]?.([project("new")]);
    await second;
    answers[0]?.([project("old")]);
    await first;
    expect(store.getSnapshot().projects?.map((row) => row.id)).toEqual(["new"]);
  });
});

/** Actions over a hand-made history; the project list is not used. */
function withHistory(undo: () => Promise<void>, redo: () => Promise<void> = undo) {
  const fake = fakeHost();
  const store = createShellStore();
  const history = { undo: vi.fn(undo), redo: vi.fn(redo) };
  const actions = createShellActions(fake.host, store, fakeClient([]), undefined, history);
  return { store, history, actions };
}

describe("undo, redo and reportFailure", () => {
  it("moves through the history the actions were given", async () => {
    const { actions, history, store } = withHistory(() => Promise.resolve());
    actions.undo();
    actions.redo();
    await settle();
    expect(history.undo).toHaveBeenCalledTimes(1);
    expect(history.redo).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().failure).toBeNull();
  });

  it("shows a refused move in the toast", async () => {
    const { actions, store } = withHistory(() =>
      Promise.reject(new ApiError(409, "conflict", "the project is busy")),
    );
    actions.undo();
    await settle();
    expect(store.getSnapshot().failure?.message).toBe(strings.actionFailed("the project is busy"));
  });

  it("keeps quiet when there was no step that way (a stale button)", async () => {
    const { actions, store } = withHistory(
      () => Promise.reject(new ApiError(409, "nothing_to_undo", "no step")),
      () => Promise.reject(new ApiError(409, "nothing_to_redo", "no step")),
    );
    actions.undo();
    actions.redo();
    await settle();
    expect(store.getSnapshot().failure).toBeNull();
  });

  it("reports a failure the way a failed action does, and nothing once disposed", () => {
    const { actions, store } = withHistory(() => Promise.resolve());
    actions.reportFailure(new Error("upload refused"));
    expect(store.getSnapshot().failure).toEqual({
      seq: 1,
      message: strings.actionFailed("upload refused"),
    });
    actions.reportFailure("plain words");
    expect(store.getSnapshot().failure).toEqual({
      seq: 2,
      message: strings.actionFailed("plain words"),
    });
    actions.dispose();
    actions.reportFailure(new Error("late"));
    expect(store.getSnapshot().failure?.seq).toBe(2);
  });

  it("shows that no project is open when it was given no view API", async () => {
    const store = createShellStore();
    const actions = createShellActions(fakeHost().host, store, fakeClient([]));
    actions.undo();
    await settle();
    expect(store.getSnapshot().failure?.message).toBe(strings.actionFailed(strings.noOpenProject));
  });
});

describe("renameSession", () => {
  it("hands dsh the trimmed title, and nothing for a blank one", async () => {
    const { actions, calls, store } = setup();
    actions.renameSession("s1", "  Sketches  ");
    actions.renameSession("s2", "   ");
    await settle();
    expect(calls).toEqual(["renameSession s1 Sketches"]);
    expect(store.getSnapshot().failure).toBeNull();
  });

  it("shows dsh's refusal in the toast", async () => {
    const { actions, store } = setup({
      rename: () => Promise.reject(new Error("title too long")),
    });
    actions.renameSession("s1", "x");
    await settle();
    expect(store.getSnapshot().failure?.message).toBe(strings.actionFailed("title too long"));
  });
});

describe("archiveSession", () => {
  it("archives and resolves archived", async () => {
    const { actions, calls } = setup();
    await expect(actions.archiveSession("s1")).resolves.toBe("archived");
    expect(calls).toEqual(["archiveSession s1"]);
  });

  it("resolves active, without a toast, when dsh refuses for running work; the retry stops it", async () => {
    const { actions, calls, store } = setup({
      archive: (_id, stop) => Promise.resolve(stop ? "archived" : "active"),
    });
    await expect(actions.archiveSession("s1")).resolves.toBe("active");
    expect(store.getSnapshot().failure).toBeNull();
    await expect(actions.archiveSession("s1", { stopActivity: true })).resolves.toBe("archived");
    expect(calls).toEqual(["archiveSession s1", "archiveSession s1 stop"]);
  });

  it("shows another refusal in the toast and resolves failed", async () => {
    const { actions, store } = setup({
      archive: () => Promise.reject(new Error("host gone")),
    });
    await expect(actions.archiveSession("s1")).resolves.toBe("failed");
    expect(store.getSnapshot().failure?.message).toBe(strings.actionFailed("host gone"));
  });

  it("does nothing once disposed", async () => {
    const { actions, calls } = setup();
    actions.dispose();
    await expect(actions.archiveSession("s1")).resolves.toBe("failed");
    expect(calls).toEqual([]);
  });
});

describe("narrow viewport", () => {
  it("opens or creates a project without auto-opening fullscreen chat and requests collapse", async () => {
    const { actions, store } = setup({ narrow: true });
    actions.openProject("A");
    await settle();
    expect(store.getSnapshot().chatRequest).toBe(0);
    expect(store.getSnapshot().chatCollapseRequest).toBe(1);

    const { actions: newActions, store: newStore, workspaces } = setup({ narrow: true });
    const list = workspaces.getSnapshot();
    workspaces.set({ ...list, items: [...list.items, { workspaceId: "new", sessionIds: [] }] });
    newActions.newProject();
    await settle();
    expect(newStore.getSnapshot().projectId).toBe("new");
    expect(newStore.getSnapshot().chatRequest).toBe(0);
    expect(newStore.getSnapshot().chatCollapseRequest).toBe(1);
  });

  it("opens fullscreen chat for explicit session or new chat navigation", async () => {
    const { actions, store } = setup({ narrow: true });
    actions.openProject("A");
    await settle();
    expect(store.getSnapshot().chatCollapseRequest).toBe(1);

    actions.openProject("A", "s1");
    await settle();
    expect(store.getSnapshot().chatRequest).toBe(1);
    expect(store.getSnapshot().chatCollapseRequest).toBeNull();

    actions.openProject("A");
    await settle();
    expect(store.getSnapshot().chatCollapseRequest).toBe(2);

    actions.openSession("s2");
    await settle();
    expect(store.getSnapshot().chatRequest).toBe(2);
    expect(store.getSnapshot().chatCollapseRequest).toBeNull();

    actions.newChat("B");
    await settle();
    expect(store.getSnapshot().chatRequest).toBe(3);
    expect(store.getSnapshot().chatCollapseRequest).toBeNull();
  });

  it("clears pending collapse on showChat and opens chat on unmounted fallback", async () => {
    const { actions, store, chatTab, calls } = setup({ narrow: true });
    actions.openProject("A");
    await settle();
    expect(store.getSnapshot().chatCollapseRequest).toBe(1);

    actions.showChat();
    expect(store.getSnapshot().chatCollapseRequest).toBeNull();
    expect(calls.at(-1)).toBe("openChatTab");

    chatTab.mockImplementationOnce(() => {
      throw new Error("no session surface is mounted");
    });
    actions.showChat();
    await settle();
    expect(store.getSnapshot().chatRequest).toBe(1);
    expect(store.getSnapshot().chatCollapseRequest).toBeNull();
  });
});

describe("shell view navigation, viewFields, right tabs, and openExistingProject", () => {
  it("switches views cleanly, delivers one-shot requests, and clears viewFields selectively", () => {
    const { actions, store, calls } = setup();
    actions.openProject("A");
    actions.selectView("cs-history");
    expect(calls.includes("leavePage")).toBe(true);
    expect(store.getSnapshot()).toMatchObject({ view: "cs-history", hashHistoryMode: "push" });

    actions.openView("cs-gallery", { assetId: "a1" });
    const req = store.getSnapshot().viewRequest;
    expect(req).toMatchObject({ viewId: "cs-gallery", target: { assetId: "a1" } });
    if (req !== null) actions.takeViewRequest(req.seq);
    expect(store.getSnapshot().viewRequest).toBeNull();

    actions.setViewFields({ timeline: "t2" });
    expect(store.getSnapshot().viewFields).toEqual({ timeline: "t2" });
    expect(store.getSnapshot().hashHistoryMode).toBe("replace");
    actions.setViewFields({ timeline: null }, { history: "push" });
    expect(store.getSnapshot().viewFields).toEqual({});
    expect(store.getSnapshot().hashHistoryMode).toBe("push");
  });

  it("switches views with leaveOpenPage, never cancelling a project still opening", () => {
    const fake = fakeHost({ workspaces: [{ workspaceId: "A", sessionIds: [] }] });
    const projects = [project("A")];
    const store = createShellStore({ projects });
    const host: ShellHost = {
      ...fake.host,
      leaveOpenPage: () => {
        fake.calls.push("leaveOpenPage");
      },
    };
    const actions = createShellActions(host, store, fakeClient(projects));
    actions.openProject("A");
    fake.calls.length = 0;
    actions.selectView("cs-gallery");
    actions.openView("cs-history", { recordId: "r1" });
    expect(fake.calls).toEqual(["leaveOpenPage", "leaveOpenPage"]);
  });

  it("tracks rightTabKind on showRightTab and adopts existing folders inline", async () => {
    const fake = fakeHost({
      workspaces: [
        { workspaceId: "A", sessionIds: ["s1"] },
        { workspaceId: "adopted", sessionIds: [] },
      ],
      sessions: [written("s1", 1)],
    });
    const projects = [project("A")];
    const store = createShellStore({ projects });
    const client = fakeClient(projects);
    const openRightTab = vi.fn();
    const hostWithTab = { ...fake.host, openRightTab };
    const actions = createShellActions(hostWithTab, store, client);

    actions.openProject("A");
    await settle();
    actions.showRightTab(RIGHT_ASSETS_TAB_KIND);
    expect(store.getSnapshot().rightTabKind).toBe(RIGHT_ASSETS_TAB_KIND);
    expect(openRightTab).toHaveBeenLastCalledWith(RIGHT_ASSETS_TAB_KIND);

    openRightTab.mockImplementationOnce(() => {
      throw new Error("no seat");
    });
    actions.showRightTab(RIGHT_ASSETS_TAB_KIND);
    await settle();
    expect(store.getSnapshot().rightTabKind).toBe(RIGHT_ASSETS_TAB_KIND);

    await expect(actions.openExistingProject("  ")).resolves.toMatchObject({ ok: false });
    await expect(actions.openExistingProject("/bad/folder")).resolves.toEqual({
      ok: false,
      error: "missing records",
    });
    expect(store.getSnapshot().failure).toBeNull();

    await expect(actions.openExistingProject("/valid/adopted")).resolves.toEqual({ ok: true });
    await settle();
    expect(store.getSnapshot().projectId).toBe("adopted");
    expect(store.getSnapshot().projectSummaries["adopted"]?.edited_at).toBe(
      "2026-11-28T00:00:00.000Z",
    );

    actions.applyHashTarget({
      projectId: "adopted",
      view: "cs-history",
      sessionId: null,
      viewFields: { f: "v" },
    });
    expect(store.getSnapshot()).toMatchObject({
      projectId: "adopted",
      view: "cs-history",
      viewFields: { f: "v" },
      rightTabKind: CHAT_TAB_KIND,
    });
    actions.showRightTab(RIGHT_ASSETS_TAB_KIND);
    expect(openRightTab).toHaveBeenLastCalledWith(RIGHT_ASSETS_TAB_KIND);
    actions.showChat();
    expect(openRightTab).toHaveBeenLastCalledWith(CHAT_TAB_KIND);
  });

  it("cites references into chat draft, falls back to clipboard notice, and collapses mobile on openView", async () => {
    const fake = fakeHost({
      workspaces: [{ workspaceId: "A", sessionIds: ["s1"] }],
      sessions: [written("s1", 1)],
      narrow: true,
    });
    const projects = [project("A")];
    const store = createShellStore({ projects });
    const client = fakeClient(projects);
    const insertChatDraft = vi
      .fn<NonNullable<ShellHost["insertChatDraft"]>>()
      .mockResolvedValue("inserted");
    const copyToClipboard = vi
      .fn<NonNullable<ShellHost["copyToClipboard"]>>()
      .mockResolvedValue(true);
    const hostWithCite: ShellHost = { ...fake.host, insertChatDraft, copyToClipboard };
    const actions = createShellActions(hostWithCite, store, client);

    actions.openProject("A");
    await settle();
    fake.calls.length = 0;

    // Mobile narrow jump via openView collapses right panel while updating viewRequest.
    actions.openView("cs-workflow", { workflowId: "w1" });
    expect(fake.calls).toContain("collapseRightPanel");
    expect(store.getSnapshot().viewRequest).toMatchObject({
      viewId: "cs-workflow",
      target: { workflowId: "w1" },
    });

    // Cite inserts formatted cs: mention into seated session draft.
    actions.cite({ kind: "asset", id: "a(1)", label: "shot [red]" });
    await settle();
    expect(insertChatDraft).toHaveBeenCalledWith("s1", "@[shot [red](cs:asset/a%281%29)");
    expect(copyToClipboard).not.toHaveBeenCalled();

    // Blocked insert falls back to clipboard + success notice toast.
    insertChatDraft.mockResolvedValueOnce("blocked");
    actions.cite({ kind: "document", id: "d1", label: "brief" });
    await settle();
    expect(copyToClipboard).toHaveBeenCalledWith("@[brief](cs:document/d1) ");
    expect(store.getSnapshot().failure).toMatchObject({
      tone: "success",
      message: strings.citationCopied,
    });

    // Both blocked and clipboard refused reports failure toast without crashing.
    insertChatDraft.mockResolvedValueOnce("blocked");
    copyToClipboard.mockResolvedValueOnce(false);
    actions.cite({ kind: "character", id: "c1", label: "Mina" });
    await settle();
    expect(store.getSnapshot().failure?.tone).toBeUndefined();
    expect(store.getSnapshot().failure?.message).toContain("@[Mina](cs:character/c1)");
  });
});
