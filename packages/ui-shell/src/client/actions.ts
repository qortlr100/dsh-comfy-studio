// What the shell's React components may do, done through dsh's services. The shell's open
// project decides the center, and the dsh main session follows it: opening a project moves the
// main session to one of the project's chat sessions, or to the blank session of the project's
// workspace when it has none, so the right panel's chat always belongs to the project shown.
// Every action returns at once; a failure lands in `ShellState.failure` (docs/archive/PLAN_3-0.md).

import type { Context } from "@deepseek-ai/cordis";
import type { WireProject } from "@cs/api/wire";
import { ApiError } from "./api.ts";
import type { ShellActions, ShellClient, ShellState, ShellStore } from "./contract.ts";
import { hostOf } from "./host.ts";
import type { HostSource, ShellHost } from "./host.ts";
import { CHAT_TAB_KIND } from "./ids.ts";
import { formatCitation } from "./citation.ts";
import type { WorkspaceRow } from "./navigation.ts";
import {
  csPresetsOf,
  pickSession,
  projectOfSession,
  projectSessions,
  sessionOfProject,
} from "./navigation.ts";
import type { ViewApi } from "./service.ts";
import { strings } from "./strings.ts";
import { applyViewFieldsPatch, type ParsedUrlHash } from "./url-hash.ts";

/** Milliseconds to wait for dsh's workspace and session lists before choosing from them anyway. */
export const LIST_READY_TIMEOUT_MS = 5000;

/** Milliseconds to wait for a project's workspace to reach dsh's workspace list. */
export const WORKSPACE_WAIT_MS = 5000;

/** Milliseconds to wait for the session a navigation opened to get its right-panel seat. */
export const SEAT_WAIT_MS = 5000;

/** The shell actions, and the switch that turns them off when the plugin goes down. */
export type DisposableShellActions = ShellActions & {
  /** Stop: pending navigations end at their next step and later calls do nothing. */
  dispose(this: void): void;
  /**
   * Show a failure in the toast, as a failed action shows (`ShellService.reportFailure`). An
   * `Error` shows its message. Does nothing once disposed.
   */
  reportFailure(this: void, failure: unknown): void;
  /** Show a non-error confirmation message in the shell's toast. */
  reportNotice(this: void, message: string): void;
  /** Apply a parsed URL hash target (from initial load or Back/Forward) without pushing a new entry. */
  applyHashTarget(this: void, target: ParsedUrlHash | null): void;
};

/** The history moves the undo and redo actions make: the view API's (`ShellService.api`). */
export type HistoryMoves = Pick<ViewApi, "undo" | "redo">;

/** The codes of a move refused because there is no step that way: the button was stale. */
const QUIET_REFUSALS: readonly string[] = ["nothing_to_undo", "nothing_to_redo"];

const NO_HISTORY: HistoryMoves = {
  undo: () => Promise.reject(new Error(strings.noOpenProject)),
  redo: () => Promise.reject(new Error(strings.noOpenProject)),
};

/** Reads the project list into the store; see {@link projectReader}. */
export type ProjectReader = () => Promise<void>;

/**
 * The project-list read of a store: `client.listProjects()` into `projects`. A read that answers
 * after a later-started read already answered is dropped, so an old list never replaces a newer
 * one. `apply` makes ONE reader and hands it to both the actions and the subscriptions: only a
 * shared counter keeps a feed read that started before `newProject`'s read from answering last
 * and taking the new project off the list (which would send the center home).
 * @param store - the shell store.
 * @param client - the view API client.
 * @returns a function that reads once; it rejects when the read fails.
 */
export function projectReader(store: ShellStore, client: ShellClient): ProjectReader {
  let started = 0;
  let applied = 0;
  const read: ProjectReader = async () => {
    started += 1;
    const mine = started;
    const [projects, summaries] = await Promise.all([
      client.listProjects(),
      client.listProjectSummaries === undefined
        ? Promise.resolve(null)
        : client.listProjectSummaries().catch(() => null),
    ]);
    if (mine < applied) return;
    applied = mine;
    if (summaries === null) {
      store.set({ projects });
      return;
    }
    const byProject = Object.fromEntries(summaries.map((summary) => [summary.project, summary]));
    store.set({ projects, projectSummaries: Object.freeze(byProject) });
  };
  return read;
}

/**
 * Wait until `probe` answers, re-asking whenever one of `sources` changes.
 * @param sources - what the answer depends on.
 * @param probe - the answer, or undefined while there is none.
 * @param timeoutMs - how long to wait.
 * @returns the answer, or undefined when the time ran out.
 */
function waitFor<T>(
  sources: readonly HostSource<unknown>[],
  probe: () => T | undefined,
  timeoutMs: number,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    const now = probe();
    if (now !== undefined) {
      resolve(now);
      return;
    }
    let settled = false;
    const stops: (() => void)[] = [];
    const finish = (value: T | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const stop of stops) stop();
      resolve(value);
    };
    const timer = setTimeout(() => {
      finish(undefined);
    }, timeoutMs);
    const check = (): void => {
      const value = probe();
      if (value !== undefined) finish(value);
    };
    for (const source of sources) stops.push(source.subscribe(check));
  });
}

/**
 * Resolve once dsh's workspace and session lists have both arrived, or after the timeout.
 * @param host - the dsh face.
 * @returns completion; never rejects.
 */
export async function whenListsReady(host: ShellHost): Promise<void> {
  await waitFor(
    [host.workspaces, host.sessions],
    () =>
      host.workspaces.getSnapshot().phase === "ready" &&
      host.sessions.getSnapshot().phase === "ready"
        ? true
        : undefined,
    LIST_READY_TIMEOUT_MS,
  );
}

/**
 * The workspace row of a project. A project created a moment ago reaches the client's list
 * through dsh's workspace feed, so the row is waited for.
 * @param host - the dsh face.
 * @param projectId - the project, which is its workspace id.
 * @returns the row; rejects with `strings.workspaceNotReady` when it does not appear in time.
 */
async function projectWorkspace(host: ShellHost, projectId: string): Promise<WorkspaceRow> {
  const row = await waitFor(
    [host.workspaces],
    () => host.workspaces.getSnapshot().items.find((item) => item.workspaceId === projectId),
    WORKSPACE_WAIT_MS,
  );
  if (row === undefined) throw new Error(strings.workspaceNotReady);
  return row;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The shell actions over a dsh face. `createActions` is this with the real services.
 * @param host - the dsh face.
 * @param store - the shell store.
 * @param client - the view API client.
 * @param refreshProjects - the store's project-list read; pass the one the subscriptions use.
 * @param history - the view API's undo and redo for the open project.
 * @returns the actions.
 */
export function createShellActions(
  host: ShellHost,
  store: ShellStore,
  client: ShellClient,
  refreshProjects: ProjectReader = projectReader(store, client),
  history: HistoryMoves = NO_HISTORY,
): DisposableShellActions {
  let failures = 0;
  // Grows with every shell navigation; an async navigation stops when another one started.
  let navigation = 0;
  let collapseRequest = 0;
  let viewReqSeq = 0;
  let creating = false;
  let disposed = false;

  const reportFailure = (error: unknown): void => {
    if (disposed) return;
    console.warn("cs-shell: action failed", error);
    failures += 1;
    store.set({ failure: { seq: failures, message: strings.actionFailed(messageOf(error)) } });
  };

  const reportNotice = (message: string): void => {
    if (disposed) return;
    failures += 1;
    store.set({ failure: { seq: failures, message, tone: "success" } });
  };

  /** Run an action; a rejection becomes the shown failure, also from a superseded navigation. */
  const run = (work: () => Promise<void> | void): void => {
    if (disposed) return;
    const invoke = async (): Promise<void> => {
      await work();
    };
    invoke().catch(reportFailure);
  };

  /** Move the history; a refusal for want of a step is the stale button's, not news. */
  const move = (step: () => Promise<void>): void => {
    run(async () => {
      try {
        await step();
      } catch (error) {
        if (error instanceof ApiError && QUIET_REFUSALS.includes(error.code)) return;
        throw error;
      }
    });
  };

  /**
   * The session dsh's startup restore opened, for the navigation that began last and no later
   * one: a blank chat the user opens afterwards is theirs and is kept like any other.
   */
  let restored: string | undefined;

  /**
   * Start a navigation; the returned check is false once a later one started. `leavePage`
   * also cancels what dsh still had pending for the navigation before (see `ShellHost`).
   */
  const begin = (): (() => boolean) => {
    host.leavePage();
    navigation += 1;
    const { navigations, restoredSession } = store.getSnapshot();
    // Only the first navigation after the startup restore sees the session it opened.
    restored = restoredSession;
    store.set({
      navigations: navigations + 1,
      restoredSession: undefined,
      chatCollapseRequest: null,
    });
    const mine = navigation;
    return () => !disposed && navigation === mine;
  };

  /** Start a navigation to `projectId`, shown in the center at once. */
  const beginProject = (
    projectId: string | null,
    extra: Partial<ShellState> = {},
  ): (() => boolean) => {
    const current = begin();
    store.set({ projectId, ...extra });
    return () => current() && store.getSnapshot().projectId === projectId;
  };

  /**
   * Leave a dsh page for a view switch inside the open project, without cancelling the project's
   * chat session that may still be opening (`ShellHost.leaveOpenPage`).
   */
  const leaveOpenPage = (): void => {
    if (host.leaveOpenPage !== undefined) host.leaveOpenPage();
    else host.leavePage();
  };

  /** Ask for a right-panel tab of the main session; follow.ts opens it, retrying while the seat binds. */
  const requestChat = (kind: string = CHAT_TAB_KIND): void => {
    store.set({
      chatRequest: store.getSnapshot().chatRequest + 1,
      chatCollapseRequest: null,
      rightTabKind: kind,
    });
  };

  /** Ask follow.ts to keep the fullscreen right panel collapsed once the session seats. */
  const requestCollapse = (): void => {
    collapseRequest += 1;
    store.set({ chatCollapseRequest: collapseRequest });
  };

  /**
   * Settle the chat panel once the session the navigation opened has its seat on screen. Acting
   * earlier would touch the session being left.
   * @param current - whether the navigation is still the latest.
   * @param arrived - whether the mounted session is the one the navigation opened.
   * @param openChat - true to open the chat tab, false to keep the panel collapsed.
   */
  const settleChatWhenSeated = async (
    current: () => boolean,
    arrived: (mounted: string) => boolean,
    openChat: boolean,
    rightTabKind: string = CHAT_TAB_KIND,
  ): Promise<void> => {
    const seated = await waitFor(
      [host.mounted, host.workspaces],
      () => {
        const mounted = host.mounted.getSnapshot();
        return mounted !== undefined && arrived(mounted) ? mounted : undefined;
      },
      SEAT_WAIT_MS,
    );
    if (seated === undefined || !current()) return;
    if (openChat) requestChat(rightTabKind);
    else requestCollapse();
  };

  /** Whether dsh lists the session in the project's workspace (read fresh: dsh may just have made it). */
  const inProject = (projectId: string, sessionId: string): boolean =>
    host.workspaces
      .getSnapshot()
      .items.some((item) => item.workspaceId === projectId && item.sessionIds.includes(sessionId));

  /** The project the main session sits in, if any. */
  const mainProject = (): string | null => {
    const { projects, sessionId } = store.getSnapshot();
    return projectOfSession(projects, host.workspaces.getSnapshot().items, sessionId);
  };

  /** Move the main session into the project, on the session `pickSession` names. */
  const enterProject = async (
    projectId: string,
    current: () => boolean,
    options: {
      sessionId?: string;
      forceChat?: boolean;
      collapseOnNarrow?: boolean;
      rightTabKind?: string;
    } = {},
  ): Promise<void> => {
    const {
      sessionId,
      forceChat = false,
      collapseOnNarrow = false,
      rightTabKind = CHAT_TAB_KIND,
    } = options;
    await whenListsReady(host);
    if (!current()) return;
    const workspace = await projectWorkspace(host, projectId);
    if (!current()) return;
    const rows = projectSessions(
      workspace,
      host.sessions.getSnapshot().byId,
      host.workspaces.getSnapshot().archivedSessionIds,
    );
    const main = store.getSnapshot().sessionId;
    // The blank chat dsh's startup restore opened was never the user's: it does not outrank the
    // project's latest written chat.
    const pick = pickSession(rows, main === restored ? undefined : main, sessionId);
    // On mobile (< 768 px) the right panel covers 100vw, so opening a project or restoring from
    // URL hash lands on the project frame unless a specific chat session was clicked or chat asked.
    const openChat =
      forceChat || (!collapseOnNarrow && sessionId !== undefined) || !host.isNarrowViewport();
    if (pick === undefined) {
      // dsh reuses the workspace's blank session or creates one, and makes it the main session.
      await host.openWorkspace(projectId);
      await settleChatWhenSeated(
        current,
        (mounted) => inProject(projectId, mounted),
        openChat,
        rightTabKind,
      );
      return;
    }
    if (pick.id !== main) {
      // Cancels dsh's pending startup restore, which would otherwise replace this session.
      host.beginNavigation();
      host.openSession(pick.id);
    }
    await settleChatWhenSeated(current, (mounted) => mounted === pick.id, openChat, rightTabKind);
  };

  const showProject = async (
    projectId: string,
    sessionId?: string,
    forceChat = false,
    rightTabKind: string = CHAT_TAB_KIND,
    historyMode: "push" | "replace" = "push",
  ): Promise<void> => {
    const current = beginProject(projectId, { hashHistoryMode: historyMode });
    try {
      await enterProject(projectId, current, { sessionId, forceChat, rightTabKind });
    } catch (error) {
      // The main session did not move. The center returns to the project that session belongs
      // to, so it never shows one project beside the chat of another.
      if (current()) store.set({ projectId: mainProject() });
      throw error;
    }
  };

  const showHome = (historyMode: "push" | "replace" = "push"): void => {
    const wasProject = store.getSnapshot().projectId !== null;
    beginProject(null, { hashHistoryMode: historyMode });
    host.collapseRightPanel();
    if (wasProject) {
      // Refresh project cover thumbnails & last-edited timestamps when returning to Home.
      void refreshProjects().catch(() => undefined);
    }
  };

  const openRightTabNow = (kind: string): void => {
    store.set({ chatCollapseRequest: null, rightTabKind: kind });
    try {
      if (host.openRightTab !== undefined) host.openRightTab(kind);
      else host.openChatTab();
    } catch {
      // No seat is on screen: dsh has no main session (the last one was archived, say), or
      // the seat is binding. Entering the open project again brings a session and its panel.
      const open = store.getSnapshot().projectId;
      if (open !== null) {
        run(() => showProject(open, undefined, true, kind));
      }
    }
  };

  return {
    newProject() {
      // A second press while the first project is being made would make a second one.
      if (creating) return;
      creating = true;
      run(async () => {
        const before = navigation;
        let created: WireProject;
        try {
          created = await client.createProject(strings.newProjectTitle);
          await refreshProjects();
        } finally {
          // Only the creation is guarded; opening the project may wait on dsh for seconds.
          creating = false;
        }
        // The user went elsewhere while the project was made; it stays listed, unopened.
        if (navigation !== before) return;
        await showProject(created.id);
      });
    },
    async openExistingProject(folder) {
      if (disposed) return { ok: false, error: strings.unexpectedAnswer };
      const trimmed = folder.trim();
      if (trimmed.length === 0) return { ok: false, error: strings.openExistingEmptyError };
      if (client.openProjectFolder === undefined) {
        return { ok: false, error: strings.unexpectedAnswer };
      }
      const before = navigation;
      let opened: WireProject;
      try {
        opened = await client.openProjectFolder(trimmed);
        await refreshProjects();
      } catch (error) {
        return { ok: false, error: messageOf(error) };
      }
      if (navigation === before && !disposed) {
        await showProject(opened.id).catch(reportFailure);
      }
      return { ok: true };
    },
    openProject(projectId, sessionId) {
      run(() => showProject(projectId, sessionId));
    },
    openSession(sessionId) {
      run(async () => {
        const current = begin();
        if (!host.knowsSession(sessionId)) throw new Error(strings.unknownSession);
        host.beginNavigation();
        host.openSession(sessionId);
        await settleChatWhenSeated(current, (mounted) => mounted === sessionId, true);
      });
    },
    newChat(projectId, presetId) {
      run(async () => {
        const current = beginProject(projectId);
        try {
          await projectWorkspace(host, projectId);
          if (!current()) return;
          await host.openWorkspace(projectId, presetId);
          await settleChatWhenSeated(current, (mounted) => inProject(projectId, mounted), true);
        } catch (error) {
          if (current()) store.set({ projectId: mainProject() });
          throw error;
        }
      });
    },
    async presets() {
      if (host.agentPresets === undefined) return [];
      try {
        return csPresetsOf(await host.agentPresets());
      } catch (error) {
        console.warn("cs-shell: reading the agent preset roster failed", error);
        return [];
      }
    },
    goHome() {
      run(() => showHome("push"));
    },
    selectView(viewId) {
      if (disposed || store.getSnapshot().projectId === null) return;
      leaveOpenPage();
      store.set({ view: viewId, hashHistoryMode: "push" });
    },
    openView(viewId, target) {
      if (disposed || store.getSnapshot().projectId === null) return;
      leaveOpenPage();
      if (host.isNarrowViewport()) host.collapseRightPanel();
      const seq = target === undefined ? 0 : ++viewReqSeq;
      store.set({
        view: viewId,
        viewRequest: target === undefined ? null : { seq, viewId, target },
        hashHistoryMode: "push",
      });
    },
    takeViewRequest(seq) {
      if (store.getSnapshot().viewRequest?.seq === seq) {
        store.set({ viewRequest: null });
      }
    },
    setViewFields(patch, options) {
      if (disposed || store.getSnapshot().projectId === null) return;
      const next = applyViewFieldsPatch(store.getSnapshot().viewFields, patch);
      const historyMode = options?.history ?? "replace";
      if (next === store.getSnapshot().viewFields) return;
      store.set({ viewFields: next, hashHistoryMode: historyMode });
    },
    renameProject(projectId, title) {
      const next = title.trim();
      const listed = store.getSnapshot().projects?.find((project) => project.id === projectId);
      if (next === "" || next === listed?.title) return;
      run(async () => {
        await client.renameProject(projectId, next);
        await refreshProjects();
      });
    },
    removeProject(projectId) {
      run(async () => {
        const wasOpen = store.getSnapshot().projectId === projectId;
        // The removal writes and ends records; the feed must not read the project meanwhile.
        store.set({ removing: projectId });
        const done = (): void => {
          if (store.getSnapshot().removing === projectId) store.set({ removing: null });
        };
        try {
          await client.removeProject(projectId);
          await refreshProjects();
        } catch (error) {
          // The project stays: the feed reads it again.
          done();
          throw error;
        }
        // The list read may already have sent the center home; the panel still has to fold.
        const open = store.getSnapshot().projectId;
        if (wasOpen && (open === projectId || open === null)) showHome("replace");
        // Only now: the center has left the removed project, so nothing reads it again.
        done();
      });
    },
    showChat() {
      openRightTabNow(CHAT_TAB_KIND);
    },
    showRightTab(kind) {
      openRightTabNow(kind);
    },
    cite(citation) {
      const openProject = store.getSnapshot().projectId;
      if (disposed || openProject === null) return;
      const formatted = formatCitation(citation.label, citation.kind, citation.id);
      openRightTabNow(CHAT_TAB_KIND);
      const deliver = async (): Promise<void> => {
        const seated = await waitFor(
          [host.mounted, host.workspaces],
          () => {
            const mounted = host.mounted.getSnapshot();
            return mounted !== undefined && inProject(openProject, mounted) ? mounted : undefined;
          },
          SEAT_WAIT_MS,
        );
        if (disposed || store.getSnapshot().projectId !== openProject) return;
        const outcome: "inserted" | "blocked" =
          seated !== undefined && host.insertChatDraft !== undefined
            ? await host.insertChatDraft(seated, formatted).catch((): "blocked" => "blocked")
            : "blocked";
        if (outcome === "inserted") return;
        const copied =
          host.copyToClipboard !== undefined &&
          (await host.copyToClipboard(`${formatted} `).catch(() => false));
        if (copied) reportNotice(strings.citationCopied);
        else reportFailure(new Error(strings.citationCopyFailed(formatted)));
      };
      void deliver();
    },
    applyHashTarget(target) {
      run(async () => {
        if (target === null) {
          const hadProject = store.getSnapshot().projectId !== null;
          showHome("replace");
          if (!hadProject) host.leavePage();
          return;
        }
        const snapshot = store.getSnapshot();
        const sessionInTarget = sessionOfProject(
          snapshot.projects,
          host.workspaces.getSnapshot().items,
          snapshot.sessionId,
          target.projectId,
        );
        const sessionMatches = target.sessionId === null || sessionInTarget === target.sessionId;
        if (snapshot.projectId === target.projectId && sessionMatches) {
          host.leavePage();
          store.set({
            view: target.view,
            viewFields: target.viewFields,
            viewRequest: null,
            hashHistoryMode: "replace",
          });
          return;
        }
        const current = beginProject(target.projectId, {
          view: target.view,
          viewFields: target.viewFields,
          viewRequest: null,
          hashHistoryMode: "replace",
        });
        try {
          await enterProject(target.projectId, current, {
            sessionId: target.sessionId ?? undefined,
            collapseOnNarrow: true,
          });
        } catch (error) {
          if (current()) store.set({ projectId: mainProject(), hashHistoryMode: "replace" });
          throw error;
        }
      });
    },
    noteMainSession(sessionId) {
      store.set({ sessionId });
    },
    dismissFailure(seq) {
      if (store.getSnapshot().failure?.seq === seq) store.set({ failure: null });
    },
    undo() {
      move(() => history.undo());
    },
    redo() {
      move(() => history.redo());
    },
    renameSession(sessionId, title) {
      const next = title.trim();
      if (next === "") return;
      run(() => host.renameSession(sessionId, next));
    },
    async archiveSession(sessionId, options) {
      if (disposed) return "failed";
      try {
        return await host.archiveSession(sessionId, options?.stopActivity === true);
      } catch (error) {
        reportFailure(error);
        return "failed";
      }
    },
    reportFailure,
    reportNotice,
    dispose() {
      disposed = true;
      navigation += 1;
    },
  };
}

/**
 * The shell actions over the client services.
 * @param ctx - the client context with the services `index.ts` injects.
 * @param store - the shell store.
 * @param client - the view API client.
 * @param readProjects - the store's project-list read, shared with `followShell`.
 * @param history - the view API's undo and redo.
 * @returns the actions handed to every shell registration, with the failure reporter the
 *   service hands on.
 */
export function createActions(
  ctx: Context,
  store: ShellStore,
  client: ShellClient,
  readProjects: ProjectReader,
  history: HistoryMoves,
): ShellActions &
  Pick<DisposableShellActions, "reportFailure" | "reportNotice" | "applyHashTarget"> {
  const actions = createShellActions(hostOf(ctx), store, client, readProjects, history);
  // A navigation still waiting when the plugin goes down must not call into dead services.
  ctx.effect(() => actions.dispose);
  return actions;
}
