/**
 * The checks an agent's tool call passes before Project acts on it, besides the operation's own:
 * - the call guards other plugins register (`csProject.registerCallGuard`): rules Project does not know, such as which
 *   agent preset may call an operation of a pipeline stage. They see an agent's call of every operation that is not a
 *   read; the first one that gives a reason refuses the call (`agent_not_allowed`) before the operation prepares it and
 *   before a proposal is written. A guard that throws refuses the call too: a rule that cannot be asked does not let
 *   the call through.
 * - the folder fence, Project's own check on every `cs_*` tool (the operation tools and `cs_proj_*`): a session whose
 *   effective working directory is not the folder it was created in is refused. A session's project is found by the
 *   folder its DSH session header names (`chatFolder`), and a delegated session's header always names its parent's
 *   folder, even when the delegation started the child in another one; without the fence such a child would change the
 *   parent's project while it believes it works elsewhere.
 *
 * Reads nothing of DSH: the facts about the calling session come from the `dsh-session` module. Called by the agent
 * tools module and by the service for `cs_proj_*`.
 *
 * @module @cs/project/call-guards
 */
import type { AgentCallGuard, AgentCallInfo } from "./operation-types.ts";

/** What a call is refused with when a guard throws instead of answering. */
export const GUARD_FAILED =
  "This call was refused because a check of the project could not be completed. Do not retry it; tell the user " +
  "what you wanted to do so they can do it in the app.";

/**
 * What a call is refused with when a guard gives an empty reason: a reason must say something to the model.
 */
export const GUARD_REFUSED =
  "This call is not allowed in this conversation. Do not retry it; tell the user what you wanted to do.";

/** The registered call guards, in registration order. */
export class CallGuards {
  /** One entry per registration, so the same function registered twice is removed one registration at a time. */
  private readonly entries: Array<{ guard: AgentCallGuard }> = [];
  private readonly warn: (message: string) => void;

  /**
   * @param warn - logs a guard that threw.
   */
  constructor(warn: (message: string) => void) {
    this.warn = warn;
  }

  /**
   * @param guard - the guard.
   * @returns a function that removes this registration; calling it again does nothing.
   */
  register(guard: AgentCallGuard): () => void {
    const entry = { guard };
    this.entries.push(entry);
    return () => {
      const index = this.entries.indexOf(entry);
      if (index >= 0) this.entries.splice(index, 1);
    };
  }

  /** @returns how many guards are registered. */
  get size(): number {
    return this.entries.length;
  }

  /**
   * Ask the guards about a call, in registration order.
   * @param call - the call.
   * @returns the first reason a guard gives ({@link GUARD_REFUSED} for an empty one), {@link GUARD_FAILED} when a
   *   guard throws before any refused, or null when every guard lets it go on.
   */
  refusal(call: AgentCallInfo): string | null {
    // A copy: a guard that removes itself or another one does not shift the walk.
    for (const { guard } of this.entries.slice()) {
      let reason: string | null;
      try {
        reason = guard(call);
      } catch (error) {
        this.warn(
          `a call guard threw on ${call.operation}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return GUARD_FAILED;
      }
      if (reason !== null) return reason.trim() === "" ? GUARD_REFUSED : reason;
    }
    return null;
  }
}

/** The folders of a calling session that the folder fence compares. */
export interface SessionFolders {
  /** The canonical folder the session was created in (its DSH session header), or null when it names none. */
  startedIn: string | null;
  /** The canonical effective working directory of the session now, or null when DSH does not say. */
  workingIn: string | null;
  /** Whether a delegation started the session. */
  delegated: boolean;
}

/**
 * The folder fence: refuse a call of a `cs_*` tool by a session that works in another folder than the one it was
 * created in. A session's project is the one of the folder it was created in, so a session working elsewhere would
 * change a project it does not see. A delegation's `cwd` argument starts the child in another folder while its session
 * still names the parent's.
 * @param folders - the session's folders.
 * @returns why the call is refused, for the model; null when both folders are the same or either is unknown.
 */
export function refuseForeignFolder(folders: SessionFolders): string | null {
  const { startedIn, workingIn } = folders;
  if (startedIn === null || workingIn === null || startedIn === workingIn) return null;
  const where =
    `This conversation works in ${workingIn}, but it was started in its project's folder ${startedIn}, ` +
    "and the project's tools (cs_*) work only from the project's own folder.";
  return folders.delegated
    ? `${where} A delegated agent must be started without cwd: do not retry, and report this to the agent that ` +
        "delegated the task so it starts you again without cwd."
    : `${where} Do not retry; tell the user that this conversation has left its project's folder.`;
}
