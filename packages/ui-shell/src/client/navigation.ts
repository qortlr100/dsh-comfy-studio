// Pure navigation rules of the shell: which project follows the main session, which chat
// session opening a project shows, when a blank project chat goes back on our agent preset, and
// what the navigator's rows show (state dots, pending proposal counts).
// No React and no dsh types, so tests need no fixtures.

import { CS_AGENT_PRESETS, isCsAgentPreset } from "@cs/roles/types";

export interface WorkspaceRow {
  readonly workspaceId: string;
  readonly sessionIds: readonly string[];
}

/** What the rules read of a session; a dsh `SessionSummary` fits and passes through as is. */
export interface SessionInfo {
  readonly id: string;
  readonly updatedAt: number;
  readonly blank: boolean;
}

/**
 * The project a session belongs to.
 * @param projects - the project list; null before it is read.
 * @param workspaces - dsh workspaces with their session ids (a project id is a workspace id).
 * @param sessionId - the session to place.
 * @returns the project id, or null when the session is unknown or sits in a non-project workspace.
 */
export function projectOfSession(
  projects: readonly { id: string }[] | null,
  workspaces: readonly WorkspaceRow[],
  sessionId: string | undefined,
): string | null {
  if (projects === null || sessionId === undefined) return null;
  for (const project of projects) {
    const workspace = workspaces.find((row) => row.workspaceId === project.id);
    if (workspace?.sessionIds.includes(sessionId)) return project.id;
  }
  return null;
}

/**
 * The main session as the views of the open project see it: the session when it belongs to the
 * project, else none (a chat of another project must not carry this project's calls).
 * @param projects - the project list; null before it is read.
 * @param workspaces - dsh workspaces with their session ids.
 * @param sessionId - the dsh main session.
 * @param projectId - the open project; null on the home page.
 * @returns the session id, or null.
 */
export function sessionOfProject(
  projects: readonly { id: string }[] | null,
  workspaces: readonly WorkspaceRow[],
  sessionId: string | undefined,
  projectId: string | null,
): string | null {
  if (projectId === null || sessionId === undefined) return null;
  return projectOfSession(projects, workspaces, sessionId) === projectId ? sessionId : null;
}

/**
 * Decide the open project when the main session's project may have moved.
 * @param input.previous - the session's project as last seen; undefined on the first call.
 * @param input.sessionProject - the session's project now.
 * @param input.open - the project open in the center.
 * @returns the next open project.
 */
export function followMainSession(input: {
  previous: string | null | undefined;
  sessionProject: string | null;
  open: string | null;
}): string | null {
  const { previous, sessionProject, open } = input;
  if (previous === undefined) return open !== null ? open : sessionProject;
  if (sessionProject === null || sessionProject === previous || sessionProject === open) {
    return open;
  }
  // A navigation the user started is in flight; a late session move must not steal the center.
  if (open !== null && open !== previous) return open;
  return sessionProject;
}

/**
 * Decide whether the main session's first move into a project is dsh's startup restore of a
 * browser the shell has never seen, which must leave the center on the home page. Any
 * resolution to a project uses the arming up, whether or not it is swallowed.
 * @param input.armed - the browser is on its first visit and the user has not navigated yet.
 * @param input.sessionProject - the main session's project now.
 * @param input.open - the project open in the center.
 * @returns `swallow` to leave the center as it is, and the `armed` state for the next call.
 */
export function startupRestore(input: {
  armed: boolean;
  sessionProject: string | null;
  open: string | null;
}): { swallow: boolean; armed: boolean } {
  const { armed, sessionProject, open } = input;
  if (!armed || sessionProject === null) return { swallow: false, armed };
  return { swallow: open === null, armed: false };
}

/**
 * Decide whether the shell puts the main session back on our agent preset. dsh's own entry
 * points (the sidebar brand by keyboard, the `session.new` shortcut, the startup restore,
 * Automation's "New task", settings' "Set as new task default") name no preset or another one,
 * and dsh then reuses a project's blank chat under the default the user picked, so a blank chat
 * our shell made can end up on `standard`. Only a blank session is put back: once a
 * conversation has started its composition is fixed, by decision (2026-11-28) and by dsh (the
 * host refuses the swap), so such a chat keeps whatever preset it began with.
 * @param input.project - the session's project; null outside every project.
 * @param input.session - the session as dsh lists it; undefined while unlisted.
 * @param input.archived - dsh lists the session as archived (dsh never reuses those).
 * @param input.listed - the preset dsh's session list reports; undefined while it reports none,
 *   which waits for the next list update rather than guessing.
 * @param input.wanted - our preset.
 * @returns true when the shell should select `wanted` on the session.
 */
export function presetToRestore(input: {
  project: string | null;
  session: SessionInfo | undefined;
  archived: boolean;
  listed: string | undefined;
  wanted: string;
}): boolean {
  const { project, session, archived, listed, wanted } = input;
  if (project === null || session === undefined || !session.blank || archived) return false;
  // A blank chat on any of our presets is the user's pick (the new-chat menu): leave it alone.
  return listed !== undefined && listed !== wanted && !isCsAgentPreset(listed);
}

/**
 * Our agent presets among a host roster, in the new-chat menu's order.
 * @param roster - the preset ids the host has.
 * @returns the ids of `CS_AGENT_PRESETS` the roster holds; empty when the roster holds none.
 */
export function csPresetsOf(roster: readonly string[]): string[] {
  return CS_AGENT_PRESETS.filter((id) => roster.includes(id));
}

/**
 * The preset a session's list row reports, read from dsh's `projectionValues`.
 * @param projected - the row's projection values.
 * @returns the preset id, or undefined when the row reports none.
 */
export function presetOfProjection(projected: unknown): string | undefined {
  if (typeof projected !== "object" || projected === null) return undefined;
  const value: unknown = Reflect.get(projected, "agentPreset");
  return typeof value === "string" ? value : undefined;
}

/**
 * Send the center home when the open project left the list.
 * @param projects - the project list; null while unread.
 * @param open - the open project.
 * @returns `open`, or null when it is no longer listed.
 */
export function listedOrHome(
  projects: readonly { id: string }[] | null,
  open: string | null,
): string | null {
  if (projects === null || open === null) return open;
  return projects.some((project) => project.id === open) ? open : null;
}

/**
 * A project's chat sessions, newest first.
 * @param workspace - the project's workspace, if dsh has it.
 * @param sessions - session info by id.
 * @param archived - archived session ids, left out.
 * @returns the sessions; ties keep the workspace's order.
 */
export function projectSessions<S extends SessionInfo>(
  workspace: WorkspaceRow | undefined,
  sessions: Readonly<Record<string, S | undefined>>,
  archived: readonly string[],
): S[] {
  const rows: S[] = [];
  for (const id of workspace?.sessionIds ?? []) {
    const info = sessions[id];
    if (info !== undefined && !archived.includes(id)) rows.push(info);
  }
  return rows.toSorted((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * Pick the session that opening a project shows.
 * @param rows - the project's sessions, newest first.
 * @param current - the current main session.
 * @param wanted - a session the caller asked for.
 * @returns the session, or undefined when the caller must open a blank one.
 */
export function pickSession<S extends SessionInfo>(
  rows: readonly S[],
  current: string | undefined,
  wanted?: string,
): S | undefined {
  const wantedRow = wanted === undefined ? undefined : rows.find((row) => row.id === wanted);
  if (wantedRow) return wantedRow;
  const currentRow = current === undefined ? undefined : rows.find((row) => row.id === current);
  // A main session that already sits in the project stays, blank or not: the user returns to
  // the chat they left (a blank one they just started would otherwise drop out of the list).
  if (currentRow) return currentRow;
  return rows.find((row) => !row.blank);
}

/**
 * The state dot of a navigator row, as dsh's `StateDot` draws it: `warning` while the session
 * waits for the user, `ongoing` while it runs, `done` for a finished turn not yet seen.
 */
export type NavDot = "warning" | "ongoing" | "done";

/**
 * What the dot reads of dsh's session status (`useSessionStatus`, upstream
 * packages/client/ui-session/src/client/index.ts `SessionStatus`); dsh's value fits as is.
 */
export interface SessionStatusFacts {
  /** Undefined until dsh has a baseline for the session. */
  readonly running: boolean | undefined;
  readonly pendingInteraction: { readonly kind: string } | undefined;
  /**
   * A turn that stopped while the session was not the main one. dsh keeps this in the browser's
   * memory only: a reload forgets it, and the dot with it.
   */
  readonly completionUnread: boolean;
}

/** The interaction kinds dsh's own rows show (upstream ui-workspace tree.ts `visiblePendingKind`). */
const VISIBLE_PENDING: readonly string[] = ["approval", "plan-review", "question"];

/** Higher is more urgent. */
const URGENCY: Readonly<Record<NavDot, number>> = { warning: 3, ongoing: 2, done: 1 };

/**
 * A session row's dot, by dsh's own precedence (upstream ui-workspace rows/Rows.tsx
 * `sessionStatuses`): a pending approval, plan review or question, then running, then a finished
 * turn not yet seen. dsh's dot for running subagents alone is left out: the navigator lists no
 * subagents.
 * @param status - dsh's status of the session; undefined while dsh has none.
 * @param listedRunning - `running` of the session list's row, used while the status has no
 *   running fact yet (as dsh's rows do).
 * @returns the dot, or null for none.
 */
export function sessionDot(
  status: SessionStatusFacts | undefined,
  listedRunning?: boolean,
): NavDot | null {
  const kind = status?.pendingInteraction?.kind;
  if (kind !== undefined && VISIBLE_PENDING.includes(kind)) return "warning";
  if ((status?.running ?? listedRunning) === true) return "ongoing";
  if (status?.completionUnread === true) return "done";
  return null;
}

/**
 * The most urgent of several dots: warning, then ongoing, then done.
 * @param dots - the dots; null for none.
 * @returns the most urgent, or null when there is none.
 */
export function mostUrgent(dots: Iterable<NavDot | null>): NavDot | null {
  let top: NavDot | null = null;
  for (const dot of dots) {
    if (dot !== null && (top === null || URGENCY[dot] > URGENCY[top])) top = dot;
  }
  return top;
}

/**
 * A project row's dot: the most urgent dot among its sessions that are not archived.
 * @param sessionIds - the sessions of the project's workspace.
 * @param archived - archived session ids, left out.
 * @param statusOf - dsh's status of a session.
 * @param listedRunning - `running` of a session's list row.
 * @returns the dot, or null.
 */
export function projectDot<Id extends string>(
  sessionIds: readonly Id[],
  archived: readonly string[],
  statusOf: (sessionId: Id) => SessionStatusFacts | undefined,
  listedRunning: (sessionId: Id) => boolean | undefined,
): NavDot | null {
  return mostUrgent(
    sessionIds
      .filter((id) => !archived.includes(id))
      .map((id) => sessionDot(statusOf(id), listedRunning(id))),
  );
}

/** What the count reads of a proposal of the project (`components.proj.proposals`). */
export interface ProposalFacts {
  readonly status: string;
  /** The chat session whose agent made it; null for one made outside a chat. */
  readonly session: string | null;
  /** For a proposal of a delegated child session: the top session of the delegation chain. */
  readonly parent_session?: string;
}

/**
 * The pending proposals of the open project, counted by the chat session where the user's
 * approval is waiting: the session that made a proposal, or for a delegated child's proposal
 * the session that delegated (the navigator lists no child session; the parent's chat draws
 * the child's proposals).
 * @param proposals - the project's proposals by id; undefined while the state is not read.
 * @returns session id → count; sessions without a pending proposal are absent.
 */
export function pendingProposalCounts(
  proposals: Readonly<Record<string, ProposalFacts>> | undefined,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const proposal of Object.values(proposals ?? {})) {
    if (proposal.status !== "pending") continue;
    const session = proposal.parent_session ?? proposal.session;
    if (session === null) continue;
    counts.set(session, (counts.get(session) ?? 0) + 1);
  }
  return counts;
}

/**
 * The tab a key moves to in the frame's view strip (WAI-ARIA tabs): the arrows step and wrap
 * around, Home and End jump to the ends.
 * @param key - `KeyboardEvent.key`.
 * @param index - the selected tab; -1 when none is.
 * @param count - the number of tabs.
 * @returns the index to select, or null when the key is not one of these.
 */
export function nextTabIndex(key: string, index: number, count: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowRight":
      return index < 0 ? 0 : (index + 1) % count;
    case "ArrowLeft":
      return index <= 0 ? count - 1 : index - 1;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/**
 * Sessions to list: the written ones, plus the current one even when blank.
 * @param rows - the project's sessions.
 * @param current - the current main session.
 * @returns the rows to show, order preserved.
 */
export function visibleSessions<S extends SessionInfo>(
  rows: readonly S[],
  current: string | undefined,
): S[] {
  return rows.filter((row) => !row.blank || row.id === current);
}
