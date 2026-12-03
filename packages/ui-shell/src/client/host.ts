// The narrow face of dsh that the shell's actions and subscriptions use. `hostOf` is the only
// place that reads dsh services for them, and the only place that turns a plain id into dsh's
// branded one (by finding it in a dsh snapshot, never by a cast). Tests hand-make a `ShellHost`.

import type { Context } from "@deepseek-ai/cordis";
import type { SessionListState } from "@deepseek-ai/dsh-api-session-controller/client";
import type {} from "@deepseek-ai/dsh-api-workspace-controller/client";
import type {} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type {} from "@deepseek-ai/dsh-client-ui-layout/client";
import type {} from "@deepseek-ai/dsh-client-ui-sidebar-right/client";
import type {} from "@deepseek-ai/dsh-client-ui-workspace/client";
import { CS_AGENT_PRESETS, GENERAL_PRESET } from "@cs/roles/types";
import { CHAT_TAB_KIND, RIGHT_ASSETS_TAB_KIND, RIGHT_HISTORY_TAB_KIND } from "./ids.ts";
import { presetOfProjection, type SessionInfo, type WorkspaceRow } from "./navigation.ts";
import type { ContentPage } from "./search.ts";
import { strings } from "./strings.ts";
import { claimFirstVisit, pageStorage } from "./visit.ts";

/** A value that changes; call the members as methods (dsh's stores need their `this`). */
export interface HostSource<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

/** Arrival lifecycle of a dsh list: `ready` once the first full list arrived. */
export type HostListPhase = "pending" | "ready";

/** What the shell reads of dsh's workspace list (`ctx.workspaces.list`). */
export interface HostWorkspaceList {
  readonly phase: HostListPhase;
  readonly items: readonly WorkspaceRow[];
  readonly archivedSessionIds: readonly string[];
}

/** What the shell reads of dsh's session list (`ctx.sessions.list`). */
export interface HostSessionList {
  readonly phase: HostListPhase;
  readonly byId: Readonly<Record<string, SessionInfo | undefined>>;
}

/** How `ShellHost.selectPreset` ended. */
export type PresetOutcome = "selected" | "declined";

/**
 * How `ShellHost.archiveSession` ended: `archived`, or `active` when dsh refused because the
 * session has work running (`workspace/session-active`) and nothing changed.
 */
export type ArchiveResult = "archived" | "active";

/** Right-sidebar tab kinds seeded together when a session first mounts our tabs. */
const SEED_RIGHT_TABS = [CHAT_TAB_KIND, RIGHT_ASSETS_TAB_KIND, RIGHT_HISTORY_TAB_KIND] as const;
/** The `source` the shell's session references carry (declared in contract.ts). */
export const SESSION_SOURCE = "csNavigator";

/** The dsh services the shell's actions and subscriptions call, reduced to what they use. */
export interface ShellHost {
  readonly workspaces: HostSource<HostWorkspaceList>;
  readonly sessions: HostSource<HostSessionList>;
  /** The session whose right-panel seat is on screen (`sidebarRight.mounted`). */
  readonly mounted: HostSource<string | undefined>;
  /** Whether dsh lists this session (so `openSession` can open it). */
  knowsSession(sessionId: string): boolean;
  /** Make a listed session the main session. Throws `strings.unknownSession` for an unlisted one. */
  openSession(sessionId: string): void;
  /**
   * Make the workspace's blank session (reused or created by dsh) the main session. The call
   * names one of our agent presets (`presetId` when it is one of `CS_AGENT_PRESETS`, else the
   * general preset), so the session runs it whatever default the user picked in dsh's settings.
   * Rejects with `strings.workspaceNotReady` when the workspace is not listed.
   */
  openWorkspace(workspaceId: string, presetId?: string): Promise<void>;
  /**
   * The ids of the agent presets the host can compose sessions from (its roster, minus presets
   * it reports broken). Rejects when the roster cannot be read.
   */
  agentPresets?(): Promise<readonly string[]>;
  /**
   * The agent preset a session runs, as dsh's session list reports it. Undefined when the
   * session is unlisted or its row reports no preset yet. Never throws.
   */
  sessionPreset(sessionId: string): string | undefined;
  /**
   * Ask dsh to run a blank session of a workspace under a preset, keeping the session.
   * @returns `selected` when dsh reused the session under the preset; `declined` when dsh found
   *   it no longer reusable (its conversation had started) and left it as it was. dsh then
   *   made another blank session in the workspace, which stays unopened.
   * Rejects with `strings.workspaceNotReady` or `strings.unknownSession` for an unlisted one,
   * and with dsh's error when dsh refuses the request.
   */
  selectPreset(workspaceId: string, sessionId: string, preset: string): Promise<PresetOutcome>;
  /** Cancel dsh's pending navigation, such as the startup restore of the saved session. */
  beginNavigation(): void;
  /**
   * Leave a dsh page (Plugins and the like) for the conversation column. This also cancels
   * dsh's pending navigation: `layout.selectPanel` aborts it, and an `openWorkspace` still in
   * flight then ends without moving the main session (upstream ui-layout `service.ts`,
   * ui-workspace `navigation.ts`). Every shell navigation starts with this call, which is how
   * going home stops a project that was still opening from taking the center back.
   */
  leavePage(): void;
  /**
   * Leave a dsh page only when one is selected. Unlike `leavePage`, it does not cancel a pending
   * navigation while the conversation column already shows, so switching the project's views
   * while its chat session is still opening keeps that opening alive.
   */
  leaveOpenPage?(): void;
  /** Open the chat tab in the mounted seat, expanding the panel. Throws while no seat is bound. */
  openChatTab(): void;
  /** Open one of the registered right-panel tabs (`cs-chat`, `cs-right-assets`, `cs-right-history`). */
  openRightTab?(kind: string): void;
  /** Collapse the right panel when it is expanded. Never throws. */
  collapseRightPanel(): void;
  /**
   * Append a `cs:` citation into the open session's composer draft and focus it.
   * Returns `"blocked"` when no session/draft input is editable or the session is sending.
   */
  insertChatDraft?(sessionId: string, citation: string): Promise<"inserted" | "blocked">;
  /** Copy text to the system clipboard, returning whether the clipboard accepted it. */
  copyToClipboard?(text: string): Promise<boolean>;
  /** Current browser URL hash (including leading `#`, or `""`). */
  readHash?(): string;
  /** Update the browser URL hash via `pushState` or `replaceState` without emitting `popstate`. */
  writeHash?(hash: string, mode: "push" | "replace"): void;
  /** Subscribe to browser `popstate` and `hashchange` navigations. */
  onHashPop?(listener: () => void): () => void;
  /**
   * Whether the viewport is narrower than dsh's mobile breakpoint (768 px), where the left sidebar
   * is an overlay drawer and the right panel expands fullscreen.
   */
  isNarrowViewport(): boolean;
  /**
   * Whether this is the browser's first visit, by the shell's own marker (never dsh's saved
   * state). It marks the browser as visited, so call it once per page load. Never throws.
   */
  claimFirstVisit(): boolean;
  /**
   * Give a session the user's title (dsh pins it against its automatic titles). Rejects with
   * `strings.unknownSession` for an unlisted session and with dsh's message when dsh refuses.
   */
  renameSession(sessionId: string, title: string): Promise<void>;
  /**
   * Archive a session; dsh then lists it in `archivedSessionIds`. `stopActivity` stops what the
   * session is running first. Rejects with `strings.unknownSession` for an unlisted session and
   * with dsh's error for any refusal other than running work.
   */
  archiveSession(sessionId: string, stopActivity: boolean): Promise<ArchiveResult>;
  /**
   * Search the messages of the host's sessions (`sessions.search`). Rejects when the host
   * answers an error or cannot search at all.
   */
  searchSessions(query: string, signal: AbortSignal): Promise<ContentPage>;
  /** The most content hits the host answers (`sessions.searchResultLimit`). */
  searchLimit(): number;
}

/**
 * Whether dsh refused to archive because the session has work running. dsh's own sidebar tells
 * it the same way: by the error's name and its `rpcError.code` (upstream ui-workspace
 * src/client/index.ts `activeSessionRefusal`; client bundles share no error classes).
 */
function isActiveRefusal(error: unknown): boolean {
  if (!(error instanceof Error) || error.name !== "WorkspaceArchiveError") return false;
  const rpcError: unknown = Reflect.get(error, "rpcError");
  return (
    typeof rpcError === "object" &&
    rpcError !== null &&
    Reflect.get(rpcError, "code") === "workspace/session-active"
  );
}

/**
 * The shell's host over the client services. Every dsh call here is a declared member of a
 * public client service; the devices that lean on dsh internals live in chrome.ts.
 * @param ctx - the client context with `workspaces`, `sessions`, `uiWorkspace`, `layout`, `sidebarRight`.
 * @returns the host; it reads the services on every call, so it stays current.
 */
export function hostOf(ctx: Context): ShellHost {
  const workspaces = ctx.workspaces.list;
  const sessions = ctx.sessions.list;

  const typedSession = (sessionId: string): SessionListState["ids"][number] | undefined => {
    const listed = sessions.getSnapshot().ids.find((id) => id === sessionId);
    if (listed !== undefined) return listed;
    for (const item of workspaces.getSnapshot().items) {
      const member = item.sessionIds.find((id) => id === sessionId);
      if (member !== undefined) return member;
    }
    return undefined;
  };

  return {
    workspaces,
    sessions,
    mounted: ctx.sidebarRight.mounted,
    knowsSession: (sessionId) => typedSession(sessionId) !== undefined,
    openSession(sessionId) {
      const typed = typedSession(sessionId);
      if (typed === undefined) throw new Error(strings.unknownSession);
      ctx.uiWorkspace.openSession(typed);
    },
    async openWorkspace(workspaceId, presetId) {
      const typed = workspaces
        .getSnapshot()
        .items.find((item) => item.workspaceId === workspaceId)?.workspaceId;
      if (typed === undefined) throw new Error(strings.workspaceNotReady);
      // dsh reuses a blank that lists no preset or this one, or creates one under this preset
      // (upstream packages/client/ui-workspace/src/client/navigation.ts `createInWorkspace`).
      // dsh's own entry points name no preset and follow the registry default instead; the
      // shell's `followAgentPreset` (follow.ts) puts a blank project chat back on ours.
      const agentPreset =
        presetId !== undefined && CS_AGENT_PRESETS.includes(presetId) ? presetId : GENERAL_PRESET;
      await ctx.uiWorkspace.openWorkspace(typed, undefined, { agentPreset });
    },
    async agentPresets() {
      // `ctx.remote.agentPresets.list()` is dsh's own roster read (upstream ui-agent-preset
      // `section-store.ts`). `@deepseek-ai/dsh-api-remotes` is not one of our type packages, so
      // the service is reached by guards instead of its declaration. The shell does not inject
      // `remote` (it must load without it), and reading an uninjected service off `ctx` throws, so
      // the namespace is read with `ctx.get`: the mounted namespace service `remote.agentPresets`
      // (what upstream ui-agent-preset injects), else the `agentPresets` member of `remote`.
      const mounted: unknown = ctx.get("remote.agentPresets");
      const remote: unknown = mounted === undefined ? ctx.get("remote") : undefined;
      const presets: unknown =
        mounted !== undefined
          ? mounted
          : typeof remote === "object" && remote !== null
            ? Reflect.get(remote, "agentPresets")
            : null;
      const list: unknown =
        typeof presets === "object" && presets !== null ? Reflect.get(presets, "list") : null;
      if (typeof list !== "function") throw new Error(strings.unexpectedAnswer);
      const result: unknown = await Reflect.apply(list, presets, []);
      if (typeof result !== "object" || result === null || Reflect.get(result, "ok") !== true) {
        throw new Error(strings.unexpectedAnswer);
      }
      const value: unknown = Reflect.get(result, "value");
      const rows: unknown =
        typeof value === "object" && value !== null ? Reflect.get(value, "presets") : null;
      if (!Array.isArray(rows)) throw new Error(strings.unexpectedAnswer);
      const ids: string[] = [];
      const items: unknown[] = rows;
      for (const row of items) {
        if (typeof row !== "object" || row === null) continue;
        const id: unknown = Reflect.get(row, "id");
        if (typeof id === "string" && Reflect.get(row, "broken") === undefined) ids.push(id);
      }
      return ids;
    },
    sessionPreset(sessionId) {
      const typed = typedSession(sessionId);
      const values = typed === undefined ? undefined : sessions.getSnapshot().byId[typed];
      // `agentPreset` is the preset registry's session projection, carried on every list row
      // (declared in @deepseek-ai/dsh-agent-preset-registry/types; dsh's ui-workspace and
      // ui-agent-preset read it the same way). That package is not one of our type packages,
      // so the key is read by a guard instead of its declaration.
      return presetOfProjection(values?.projectionValues);
    },
    async selectPreset(workspaceId, sessionId, preset) {
      const workspace = workspaces
        .getSnapshot()
        .items.find((item) => item.workspaceId === workspaceId)?.workspaceId;
      if (workspace === undefined) throw new Error(strings.workspaceNotReady);
      const typed = typedSession(sessionId);
      if (typed === undefined) throw new Error(strings.unknownSession);
      // The documented reuse of `sessions.create`: the host reuses the named blank session while
      // it is reusable and runs it under the named preset, logging the change; a session that
      // has started a turn stays unchanged and the host makes another one instead (upstream
      // packages/api/session-controller/src/client/contract/sessions.ts `create`, host side
      // src/agent.ts `reuseLive`). dsh's own navigation names blanks this way.
      const created = await ctx.sessions.create({
        workspaceId: workspace,
        sessionId: typed,
        agentPreset: preset,
      });
      if (created === typed) return "selected";
      // As dsh does for a declined blank: its row may still read blank from cached metadata
      // (upstream ui-workspace navigation.ts `createNamed`).
      ctx.sessions.refreshProjections(typed).catch((error: unknown) => {
        console.warn("cs-shell: session projection reload failed", error);
      });
      return "declined";
    },
    beginNavigation() {
      ctx.layout.beginNavigation();
    },
    leavePage() {
      ctx.layout.selectPanel(null);
    },
    leaveOpenPage() {
      if (ctx.layout.panelInfo.getSnapshot().activePanelId !== null) ctx.layout.selectPanel(null);
    },
    openChatTab() {
      this.openRightTab?.(CHAT_TAB_KIND);
    },
    openRightTab(kind) {
      const mounted = ctx.sidebarRight.mounted.getSnapshot();
      if (mounted !== undefined) {
        const seedKinds = SEED_RIGHT_TABS.filter(
          (candidate) => ctx.sidebarRightTabs.get(candidate) !== undefined,
        );
        const currentTabs = ctx.sidebarRight.tabsIn(mounted);
        const openKinds = currentTabs.map((tab) => tab.kind);
        if (seedKinds.length > 0 && !seedKinds.some((candidate) => openKinds.includes(candidate))) {
          const guide = currentTabs.find((tab) => tab.kind === "guide");
          let replacedGuide = false;
          for (const seed of seedKinds) {
            if (!replacedGuide && guide !== undefined) {
              replacedGuide = true;
              ctx.sidebarRight.openTab(seed, { replaceTab: guide.id });
            } else {
              ctx.sidebarRight.openTab(seed);
            }
          }
          if (seedKinds.at(-1) !== kind) ctx.sidebarRight.openTab(kind);
          return;
        }
      }
      ctx.sidebarRight.openTab(kind);
    },
    readHash: () => (typeof window === "undefined" ? "" : window.location.hash),
    writeHash: (hash, mode) => {
      if (typeof window === "undefined" || window.location.hash === hash) return;
      const url = `${window.location.pathname}${window.location.search}${hash}`;
      if (mode === "push") window.history.pushState(null, "", url);
      else window.history.replaceState(null, "", url);
    },
    onHashPop: (listener) => {
      if (typeof window === "undefined") return () => {};
      window.addEventListener("popstate", listener);
      window.addEventListener("hashchange", listener);
      return () => {
        window.removeEventListener("popstate", listener);
        window.removeEventListener("hashchange", listener);
      };
    },
    claimFirstVisit: () => claimFirstVisit(pageStorage()),
    async renameSession(sessionId, title) {
      const typed = typedSession(sessionId);
      if (typed === undefined) throw new Error(strings.unknownSession);
      // As dsh's sidebar renames (upstream ui-workspace src/client/index.ts `renameSession`):
      // hold a reference for the call, under a source of our own.
      const result = await ctx.sessions.using(typed, { source: SESSION_SOURCE }, (reference) =>
        reference.binding.session.rename(title),
      );
      if (!result.ok) throw new Error(result.error.message);
    },
    async archiveSession(sessionId, stopActivity) {
      const typed = typedSession(sessionId);
      if (typed === undefined) throw new Error(strings.unknownSession);
      try {
        await ctx.uiWorkspace.archiveSession(typed, { stopActivity });
        return "archived";
      } catch (error) {
        if (isActiveRefusal(error)) return "active";
        throw error;
      }
    },
    async searchSessions(query, signal) {
      const result = await ctx.sessions.search(query, signal);
      if (!result.ok) throw new Error(result.error.message);
      return {
        items: result.value.items.map((item) => ({
          sessionId: item.sessionId,
          snippet: item.snippet,
        })),
        hasMore: result.value.hasMore,
      };
    },
    searchLimit: () => ctx.sessions.searchResultLimit,
    collapseRightPanel() {
      try {
        if (ctx.sidebarRight.isExpanded()) ctx.sidebarRight.toggleExpanded();
      } catch (error) {
        // A seat that unmounted between the two calls has nothing left to collapse.
        console.warn("cs-shell: right panel collapse failed", error);
      }
    },
    isNarrowViewport: () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(width < 768px)").matches,
    async insertChatDraft(sessionId, citation) {
      const typed = typedSession(sessionId);
      const conversation = ctx.get("conversation");
      if (typed === undefined || conversation === undefined) return "blocked";
      return await ctx.sessions.using(typed, { source: SESSION_SOURCE }, async (reference) => {
        await reference.ready;
        const actx = ctx.sessions.scope(typed);
        if (actx === undefined) return "blocked";
        const sessionInput = conversation.input.for(actx);
        const { draft, draftRev, phase, occurrences, claim } = sessionInput.state.getSnapshot();
        if (phase === "adjudicating" || phase === "submitting" || phase === "sending") {
          return "blocked";
        }
        const piece = `${draft.length > 0 && !/\s$/u.test(draft) ? " " : ""}${citation} `;
        const insertedPlain =
          occurrences.length === 0 &&
          claim === undefined &&
          actx.bail(actx, "slash/input-insert-text", {
            text: piece,
            span: { start: draft.length, end: draft.length, draftRev },
          }) === true;
        if (insertedPlain) {
          sessionInput.focus();
          queueMicrotask(() => {
            sessionInput.focus();
          });
          return "inserted";
        }
        const init = conversation.input.requestDraftInitialization(reference.binding, {
          prompt: `${citation} `,
          whenDraftExists: "append",
        });
        if (init === "applied") {
          sessionInput.focus();
          queueMicrotask(() => {
            sessionInput.focus();
          });
          return "inserted";
        }
        return "blocked";
      });
    },
    async copyToClipboard(text) {
      if (typeof navigator === "undefined" || navigator.clipboard === undefined) return false;
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
  };
}
