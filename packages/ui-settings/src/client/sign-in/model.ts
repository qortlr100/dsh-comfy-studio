// Pure functions of the sign-in section: what the host's answers become on screen, and how a newer
// answer joins the older ones. No React, no requests. Spec: docs/archive/PLAN_3-7.md "화면".

import { SIGN_IN_LIMITS } from "@cs/sign-in/types";
import type {
  AttemptStatus,
  WireAttempt,
  WireFlow,
  WireMethod,
  WirePrompt,
} from "@cs/sign-in/types";

/** What a flow's row shows as its state. A running attempt wins over what is stored. */
export type FlowState = "signed-in" | "signed-out" | "running";

/** The part of a running attempt the panel draws. */
export interface AttemptView {
  readonly id: string;
  readonly status: AttemptStatus;
  /** The latest notice's sentence, if any notice came. */
  readonly message: string | null;
  /** The page of the most recent notice that named one. */
  readonly url: string | null;
  /** The code of the most recent notice that gave one. */
  readonly code: string | null;
  readonly prompt: WirePrompt | null;
  /** With `failed`: the host's one sentence. */
  readonly error: string | null;
}

/** One flow's row. */
export interface FlowRowView {
  readonly key: string;
  readonly label: string;
  readonly state: FlowState;
  readonly methods: readonly WireMethod[];
  /** More than one method: each button names its method. */
  readonly namesMethods: boolean;
  /** The attempt the host still holds, running or ended; null when none. */
  readonly attempt: AttemptView | null;
  /** The sign-in buttons may be offered. */
  readonly canBegin: boolean;
  /** The sign-out button may be offered. */
  readonly canSignOut: boolean;
}

/**
 * @param attempt - an attempt as the host answers.
 * @returns what the panel draws of it.
 */
export function attemptView(attempt: WireAttempt): AttemptView {
  const { notices } = attempt;
  const last = notices.at(-1);
  const url = notices.findLast((notice) => notice.url !== undefined && notice.url !== "")?.url;
  const code = notices.findLast((notice) => notice.code !== undefined && notice.code !== "")?.code;
  return {
    id: attempt.id,
    status: attempt.status,
    message: last === undefined || last.message === "" ? null : last.message,
    url: url ?? null,
    code: code ?? null,
    prompt: attempt.prompt,
    error: attempt.error === undefined || attempt.error === "" ? null : attempt.error,
  };
}

/**
 * @param flow - a flow as the host answers.
 * @returns the row to draw.
 */
export function rowOf(flow: WireFlow): FlowRowView {
  const running = flow.attempt?.status === "running";
  const state: FlowState = running ? "running" : flow.signedIn ? "signed-in" : "signed-out";
  return {
    key: flow.key,
    label: flow.label,
    state,
    methods: flow.methods,
    namesMethods: flow.methods.length > 1,
    attempt: flow.attempt === null ? null : attemptView(flow.attempt),
    canBegin: !running,
    canSignOut: flow.signedIn && !running,
  };
}

/**
 * @param flows - the flows read last.
 * @returns the running attempts' ids, in the order of the flows.
 */
export function runningAttemptIds(flows: readonly WireFlow[]): string[] {
  return flows.flatMap((flow) => (flow.attempt?.status === "running" ? [flow.attempt.id] : []));
}

/**
 * Put an attempt on its flow. An older answer for the same attempt (a lower version) is dropped. A
 * different attempt of the same key replaces the held one: the host holds one attempt per key.
 * @param flows - the flows held.
 * @param attempt - an attempt as the host answered.
 * @returns the flows with it; the same array when nothing changed.
 */
export function withAttempt(flows: readonly WireFlow[], attempt: WireAttempt): readonly WireFlow[] {
  let changed = false;
  const next = flows.map((flow) => {
    if (flow.key !== attempt.key) return flow;
    const held = flow.attempt;
    if (held !== null && held.id === attempt.id && held.version >= attempt.version) return flow;
    changed = true;
    return { ...flow, attempt };
  });
  return changed ? next : flows;
}

/**
 * Join a fresh read of the list with what is held: a flow's attempt that the held list knows at a
 * higher version (a poll or an answer landed while the list was out) is kept.
 * @param held - the flows held.
 * @param read - the flows just read.
 * @returns the flows to hold.
 */
export function mergeFlows(
  held: readonly WireFlow[],
  read: readonly WireFlow[],
): readonly WireFlow[] {
  return read.map((flow) => {
    const old = held.find((item) => item.key === flow.key)?.attempt ?? null;
    const fresh = flow.attempt;
    if (old !== null && fresh !== null && old.id === fresh.id && old.version > fresh.version)
      return { ...flow, attempt: old };
    return flow;
  });
}

/**
 * @param flow - the flow held before a new attempt.
 * @param attempt - the attempt just answered.
 * @returns whether the list should be read again: the attempt ended and the stored sign-in may
 *   have changed.
 */
export function endsAttempt(flow: WireFlow | undefined, attempt: WireAttempt): boolean {
  if (attempt.status === "running") return false;
  const held = flow?.attempt ?? null;
  return held === null || held.id !== attempt.id || held.status === "running";
}

/**
 * @param kind - the prompt's kind.
 * @param text - what was typed.
 * @returns the value to send, or null when there is nothing to send. A text is trimmed (a pasted
 *   address often carries a space); a secret is sent as typed.
 */
export function answerValue(kind: WirePrompt["kind"], text: string): string | null {
  const value = kind === "text" ? text.trim() : text;
  if (value === "" || value.length > SIGN_IN_LIMITS.answerChars) return null;
  return value;
}
