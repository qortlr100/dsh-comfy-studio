// Types only: what the shell's modules share with each other, the slot the shell declares for
// the views other packages draw in the center, and the label of the shell's session references
// (a declaration merge into dsh's session controller). Spec: docs/archive/PLAN_3-0.md "만들 것".

import type { WireProject, WireProjectSummary } from "@cs/api/wire";
import type {} from "@deepseek-ai/dsh-api-session-controller/client";
import type { ViewFields } from "./center-view.ts";
import type { CitationInput, ProjectFeed } from "./service.ts";
import type { SearchState } from "./search.ts";

declare module "@deepseek-ai/dsh-api-session-controller/client" {
  interface SessionReferenceSourceMap {
    /**
     * The navigator's short-lived session references (`host.ts` `SESSION_SOURCE`): a rename
     * holds one for its call. Every plugin declares its own label this way; dsh's sidebar uses
     * `workspaceOperation`.
     */
    csNavigator: unknown;
  }
}

/** A value with the two members the slot renderer turns into a `use<Name>(selector)` hook. */
export interface Observable<T> {
  /** The same reference until the next change. */
  getSnapshot(this: void): T;
  subscribe(this: void, listener: () => void): () => void;
}

/** A toast notification on display. `seq` grows with every report, so a repeat shows again. */
export interface ShellFailure {
  readonly seq: number;
  readonly message: string;
  readonly tone?: "warning" | "success";
}

/** Pending one-shot target for a specific center view (`csShell.openView`). */
export interface PendingViewRequest {
  readonly seq: number;
  readonly viewId: string;
  readonly target: Readonly<Record<string, unknown>>;
}

/** What the navigator, the center and the toast share. One object per change. */
export interface ShellState {
  /** Every project, as `GET /api/cs/projects` lists them; null before the first read. */
  readonly projects: readonly WireProject[] | null;
  /** Cover and last-edited summaries by project ID (`GET /api/cs/projects/summary`). */
  readonly projectSummaries: Readonly<Record<string, WireProjectSummary>>;
  /** The project open in the center; null on the home page. A project id is a dsh workspace id. */
  readonly projectId: string | null;
  /** The dsh main session as the center last reported it. */
  readonly sessionId: string | undefined;
  /** The chosen center view tab id of the open project, or null for the first registered view. */
  readonly view: string | null;
  /** Custom URL-hash fields beyond `project`, `view` and `session`. */
  readonly viewFields: ViewFields;
  /** Pending one-shot navigation target for a center view, cleared when consumed or on view/project change. */
  readonly viewRequest: PendingViewRequest | null;
  /**
   * Grows each time a navigation the user started has brought the session it ends on to the
   * screen. The chat tab opens once for every request, and once for a session's first mount.
   */
  readonly chatRequest: number;
  /**
   * Non-null sequence token when a narrow-viewport project open asked to keep the fullscreen right
   * panel collapsed once its session seats; cleared to null on any explicit chat open.
   */
  readonly chatCollapseRequest: number | null;
  /** Right-panel tab kind requested by the latest explicit `showChat`/`showRightTab` or project open. */
  readonly rightTabKind: string;
  /**
   * Grows with every navigation the user started through the shell (opening a project, a chat,
   * going home, creating a project). The startup rule of `follow.ts` reads it to tell the user's
   * own move from dsh's restore.
   */
  readonly navigations: number;
  /**
   * The main session that dsh's startup restore opened on a first visit while the center stayed
   * home. It is not a chat the user chose, so opening its project shows the project's latest
   * written chat instead of it. The user's first navigation takes the value and clears it.
   */
  readonly restoredSession: string | undefined;
  readonly failure: ShellFailure | null;
  /**
   * The project a removal the user started is taking off the list, until the removal ends. The
   * project feed stops reading it meanwhile (project-feed.ts).
   */
  readonly removing: string | null;
  /** How the next URL-hash write should record history (`push` for user switches, `replace` for settle/init). */
  readonly hashHistoryMode: "push" | "replace";
}

/** The shell state store. `set` notifies only when a field changed (`Object.is`). */
export interface ShellStore extends Observable<ShellState> {
  set(this: void, patch: Partial<ShellState>): void;
}

/** The view API calls the shell makes. Rejects with `ApiError` (api.ts) on a non-2xx answer. */
export interface ShellClient {
  listProjects(): Promise<WireProject[]>;
  /** Cover and edit-time summaries per project (`GET /api/cs/projects/summary`). */
  listProjectSummaries?(): Promise<WireProjectSummary[]>;
  /** Creates a project folder and registers it; the server numbers a title that is taken. */
  createProject(title: string): Promise<WireProject>;
  /** Adopts an existing `.comfy-studio/` folder without creating new records. */
  openProjectFolder?(folder: string, title?: string): Promise<WireProject>;
  /** Resolves to the title the server stored. */
  renameProject(projectId: string, title: string): Promise<string>;
  /** Takes the project off the list; its folder stays on disk. */
  removeProject(projectId: string): Promise<void>;
}

/** Outcome of opening an existing project folder from the home dialog (inline errors stay in the dialog). */
export type OpenExistingOutcome =
  { readonly ok: true } | { readonly ok: false; readonly error: string };

/**
 * What the React components may do. Every action returns at once; a failure ends up in
 * `ShellState.failure` instead of a rejected promise, so a component never has to catch.
 */
export interface ShellActions {
  /** Create a project and open it. */
  newProject(this: void): void;
  /** Open an existing `.comfy-studio/` project folder, returning inline failure details if refused. */
  openExistingProject(this: void, folder: string): Promise<OpenExistingOutcome>;
  /** Open a project in the center and move the dsh main session into it. */
  openProject(this: void, projectId: string, sessionId?: string): void;
  /** Make one chat session the dsh main session. */
  openSession(this: void, sessionId: string): void;
  /**
   * Open the project's blank chat session, creating one when it has none. It runs under
   * `presetId` when that is one of our agent presets, else under the general preset.
   */
  newChat(this: void, projectId: string, presetId?: string): void;
  /**
   * The ids of our agent presets the host has, in the new-chat menu's order. Resolves to an empty
   * list when the host's roster cannot be read; never rejects.
   */
  presets(this: void): Promise<readonly string[]>;
  /** Show the home page. */
  goHome(this: void): void;
  /** Choose a center view tab for the open project. */
  selectView(this: void, viewId: string): void;
  /** Switch to a center view tab and hand it an optional one-shot focus target. */
  openView(this: void, viewId: string, target?: Readonly<Record<string, unknown>>): void;
  /** Mark a pending center-view request consumed if it matches `seq`. */
  takeViewRequest(this: void, seq: number): void;
  /** Update the active view's custom URL-hash fields. */
  setViewFields(
    this: void,
    patch: Readonly<Record<string, string | null | undefined>>,
    options?: { history?: "push" | "replace" },
  ): void;
  renameProject(this: void, projectId: string, title: string): void;
  removeProject(this: void, projectId: string): void;
  /** Expand the right panel on the chat tab of the main session, opening one when there is none. */
  showChat(this: void): void;
  /** Expand the right panel on the requested tab kind (`cs-chat`, `cs-right-assets`, `cs-right-history`). */
  showRightTab(this: void, kind: string): void;
  /** Open chat and insert `@[label](cs:<kind>/<id>)` into the composer draft (or clipboard fallback). */
  cite(this: void, citation: CitationInput): void;
  /** The center reports the dsh main session it was rendered for. */
  noteMainSession(this: void, sessionId: string | undefined): void;
  /** The toast reports that the failure with this `seq` has faded. */
  dismissFailure(this: void, seq: number): void;
  /** Move the open project's current position one step back (`POST /api/cs/undo`). */
  undo(this: void): void;
  /** Move the open project's current position one step forward (`POST /api/cs/redo`). */
  redo(this: void): void;
  /**
   * Give a chat session the user's title. A blank title does nothing; a refusal shows in the
   * toast. The row takes the new title from dsh's session list.
   */
  renameSession(this: void, sessionId: string, title: string): void;
  /**
   * Archive a chat session; it leaves the navigator with dsh's archive list. Never rejects:
   * `active` means dsh refused because the session has work running and nothing changed (ask
   * the user, then call again with `stopActivity`), `failed` that the toast shows why.
   */
  archiveSession(
    this: void,
    sessionId: string,
    options?: { stopActivity?: boolean },
  ): Promise<ArchiveOutcome>;
}

/** How an archive ended (see `ShellActions.archiveSession`). */
export type ArchiveOutcome = "archived" | "active" | "failed";

/** The navigator's conversation search box (search.ts). */
export interface SearchControls {
  /** The box's text changed; empty returns to the list. */
  setText(this: void, text: string): void;
}

/** One registered view of the open project, as the frame's view switch shows it. */
export interface CenterViewTab {
  /** The entry id; `renderSlot`'s `only` selects it. */
  readonly id: string;
  /** As registered; resolve it with `resolveSlotLabel` on every render (it may follow the locale). */
  readonly label: string | (() => string) | undefined;
}

/** What every shell registration's `inject` factory hands over. Built once in `apply`. */
export interface ShellInjected {
  actions: ShellActions;
  search: SearchControls;
  /**
   * Reach a component as `useShell(selector)`, `useViews(selector)`, `useProject(selector)` and
   * `useSearch(selector)`.
   */
  hooks: {
    shell: Observable<ShellState>;
    views: Observable<readonly CenterViewTab[]>;
    /** The open project's feed, the one `ctx.csShell.project` serves. */
    project: Observable<ProjectFeed>;
    /** The navigator's conversation search. */
    search: Observable<SearchState>;
  };
}

// The slot of the project views and its props live in center-view.ts, the module other
// packages import (`@cs/ui-shell/center-view`).
export type { CenterViewProps } from "./center-view.ts";
