/**
 * What Project reads of a calling agent's DSH session for the call guards and the folder fence (the `call-guards`
 * module). **This module rests on DSH 0.2.2-rc.5 internals and is the one place that reads them; recheck each when
 * DSH is upgraded** (`docs/DSH.md` "버전 올리기"):
 * - the session header's `origin` (`"subagent"` for a session a delegation started) and `cwd` (the folder the session
 *   was created in; upstream `dsh-subagent` writes the parent's `cwd` into a child's header and applies the
 *   delegation's `cwd` argument afterwards with `workingDirectory.set`, so the header keeps the parent's folder);
 * - the `agentPresets` service's `presetForSession(session)` (upstream `dsh-agent-preset-registry`): the preset the
 *   session runs now, from its header and its later `agent-preset/selected` events; null when neither names one;
 * - the `workingDirectory` service's `get(session)` (upstream `dsh-working-directory`): the session's effective
 *   folder, which falls back to the service's default directory when the session records none;
 * - the session header's `parentSession` (the direct creator of a subagent session; an ordinary fork may keep its
 *   source there too, so it is read only for a header whose `origin` is `"subagent"`), and the `sessions` service's
 *   `get(id)` (upstream `dsh-session` `SessionStore`), whose live session's `header` names the next parent up the
 *   delegation chain.
 *
 * Project depends on neither service's package, so both services and the header are read by shape: a service that is
 * missing or answers in another shape counts as "DSH does not say". The `sessions` service is read by shape too.
 *
 * Calls `canonicalPath` of the folders module. Called by the agent tools module, the `cs_proj_*` tools' deps and the
 * service.
 *
 * @module @cs/project/dsh-session
 */
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-agent";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import { canonicalPath } from "./folders.ts";

/** What the call guards and the folder fence know of the calling session. */
export interface CallerSession {
  /** The agent preset the session runs now, or null when DSH does not say. */
  presetId: string | null;
  /** Whether a delegation started the session (header `origin: "subagent"`). */
  delegated: boolean;
  /** The canonical folder of the session header, or null when it names none. */
  startedIn: string | null;
  /** The canonical effective working directory, or null when DSH does not say. */
  workingIn: string | null;
  /**
   * For a delegated session: the top session of its delegation chain (the parent, or the parent's parent while that
   * one is a delegated session too). Null for a session a delegation did not start, and when the header names no
   * parent.
   */
  parentSession: string | null;
}

/** The session of a call without an agent: no preset, not delegated, no folder. */
const NO_SESSION: CallerSession = {
  presetId: null,
  delegated: false,
  startedIn: null,
  workingIn: null,
  parentSession: null,
};

/** How many parents up the delegation chain {@link topParentSession} reads at most. */
export const DELEGATION_HOPS = 8;

/**
 * @param header - a session header, read by shape.
 * @returns the parent a delegation header names: its `parentSession` when its `origin` is `"subagent"`, else null.
 */
function delegatingParent(header: unknown): string | null {
  if (typeof header !== "object" || header === null) return null;
  if (Reflect.get(header, "origin") !== "subagent") return null;
  const parent: unknown = Reflect.get(header, "parentSession");
  return typeof parent === "string" && parent !== "" ? parent : null;
}

/**
 * The header of a live session, read from the `sessions` service by shape.
 * @param ctx - the service context.
 * @param id - the session ID.
 * @returns the header; undefined when the service, the session or its header cannot be read.
 */
function liveHeader(ctx: Context, id: string): unknown {
  const service: unknown = ctx.get("sessions");
  if ((typeof service !== "object" && typeof service !== "function") || service === null) {
    return undefined;
  }
  const get: unknown = Reflect.get(service, "get");
  if (typeof get !== "function") return undefined;
  try {
    const session: unknown = Reflect.apply(get, service, [id]);
    return typeof session === "object" && session !== null
      ? Reflect.get(session, "header")
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The top session of a delegation chain: from the session's own header, the parent it names, then up while that
 * parent is itself a delegated session, at most {@link DELEGATION_HOPS} parents. A parent whose header cannot be read
 * ends the walk there (the nearest parent known).
 * @param header - the calling session's header, read by shape.
 * @param headerOf - reads the header of a session by ID; undefined when it cannot.
 * @returns the top session; null when the header is not a delegation's or names no parent.
 */
export function topParentSession(
  header: unknown,
  headerOf: (id: string) => unknown,
): string | null {
  let top = delegatingParent(header);
  if (top === null) return null;
  const seen = new Set<string>([top]);
  for (let hop = 1; hop < DELEGATION_HOPS; hop++) {
    const next = delegatingParent(headerOf(top));
    if (next === null || seen.has(next)) break;
    seen.add(next);
    top = next;
  }
  return top;
}

/** @returns a path's `realpath`, or the path as given when it does not resolve. */
function canonicalFolder(path: string): string {
  return canonicalPath(path) ?? path;
}

/**
 * Call `service[method](session)` when the service has that method, for a string answer.
 * @returns the answer; null for a missing service, another shape, null, or a throw (logged).
 */
function askService(
  ctx: Context,
  service: string,
  method: string,
  session: unknown,
  warn: (message: string) => void,
): string | null {
  // The service's package is not a dependency of Project, so it is read by name and shape.
  const value: unknown = ctx.get(service);
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return null;
  const read: unknown = Reflect.get(value, method);
  if (typeof read !== "function") return null;
  try {
    const answer: unknown = Reflect.apply(read, value, [session]);
    return typeof answer === "string" ? answer : null;
  } catch (error) {
    warn(
      `could not read ${service}.${method} of a calling session: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/**
 * What DSH says about the session of a tool call.
 * @param ctx - the service context, from which the `agentPresets` and `workingDirectory` services are read at call time.
 * @param exec - the call.
 * @param warn - logs a service that threw.
 * @returns the facts; for a call without an agent, no preset, not delegated and no folder.
 */
export function callerSession(
  ctx: Context,
  exec: Pick<ToolRunContext, "agent">,
  warn: (message: string) => void,
): CallerSession {
  const session: unknown = exec.agent?.session;
  if (typeof session !== "object" || session === null) return NO_SESSION;
  const header: unknown = Reflect.get(session, "header");
  const field = (name: string): unknown =>
    typeof header === "object" && header !== null ? Reflect.get(header, name) : undefined;
  const cwd = field("cwd");
  const startedIn = typeof cwd === "string" && cwd !== "" ? canonicalFolder(cwd) : null;
  const working = askService(ctx, "workingDirectory", "get", session, warn);
  return {
    presetId: askService(ctx, "agentPresets", "presetForSession", session, warn),
    delegated: field("origin") === "subagent",
    startedIn,
    workingIn: working === null || working === "" ? null : canonicalFolder(working),
    parentSession: topParentSession(header, (id) => liveHeader(ctx, id)),
  };
}
