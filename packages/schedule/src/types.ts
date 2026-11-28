/**
 * Types of the schedule feature component: the `sched` state slice (which dsh schedules were made in this project) and
 * what its operations report.
 *
 * This file is the client face `@cs/schedule/types`: it imports no host module, so a browser half can read it. The
 * design is `docs/archive/PLAN_2-3i.md`.
 *
 * @module @cs/schedule/types
 */
import type { RecordId } from "@cs/project/types";

/** The component key, the prefix of every operation name, and the key of the state slice. */
export const SCHED_COMPONENT = "sched";

/** The operation names of the component. */
export const SCHED_OPERATIONS = {
  create: "sched.create",
  update: "sched.update",
  delete: "sched.delete",
  list: "sched.list",
} as const;

/** The agent preset the sessions a schedule creates run with: ours (the `preset-comfy-studio` row of the bundle). */
export const SCHED_AGENT_PRESET = "comfy-studio";

/** The limits the operations enforce. Lengths are UTF-16 code units. */
export const SCHED_LIMITS = {
  /** dsh's own limit on a title. */
  titleChars: 120,
  promptChars: 20_000,
  rruleChars: 500,
  /**
   * The most schedules of one project that dsh reports `active` or `paused` (a view that fails counts too);
   * `sched.create` counts them in dsh when it executes. Pausing does not free a place; deleting does.
   */
  live: 50,
  /** The most schedules the `sched` slice of one project holds, ended ones included, until they are deleted. */
  owned: 200,
} as const;

/**
 * Where a schedule's message goes: `this_session` to the session that made it; `new_once` to one new session, made
 * at the first delivery and used from then on; `new` to a new session at every delivery.
 */
export type SchedTarget = "this_session" | "new_once" | "new";

/** One dsh schedule made in this project. */
export interface SchedItem {
  /** The dsh schedule ID. */
  id: string;
  /** The title it was made with, or last changed to through this component. */
  title: string;
  target: SchedTarget;
  /**
   * The session of the request that made it, or null for one made from a view without a session. For a
   * `this_session` schedule it is the session the messages go to; a view's request may name any session.
   */
  session: string | null;
  /** The record that created it. */
  record: RecordId;
  created_at: string;
}

/** The `sched` slice of the project state: the schedules this project owns. */
export interface SchedSlice {
  /** By dsh schedule ID. */
  items: Record<string, SchedItem>;
}

/** The report of `sched.create`. */
export interface SchedCreatedReport {
  schedule: SchedItem;
  /** The next occurrence as an ISO time, or null when dsh gave none. */
  next_at: string | null;
  /**
   * Owned schedules that dsh answered not found for while the create counted the live ones (the user deleted them in
   * dsh's own screen); the reducer drops them from the slice. Absent in records written before the field existed.
   */
  forgotten: string[];
}

/** The report of `sched.update`. */
export interface SchedUpdatedReport {
  schedule: string;
  /** The title after the change. */
  title: string;
  /** `active`, `paused` or `ended`, as dsh reports it after the change. */
  status: string;
  next_at: string | null;
}

/** The report of `sched.delete`. */
export interface SchedDeletedReport {
  schedule: string;
  title: string;
  /** False when dsh no longer had the schedule; the project forgets it all the same. */
  existed: boolean;
}

/**
 * The status of a line of `sched.list`: `active`, `paused` or `ended` as dsh reports it; `gone` when dsh answered that
 * it no longer has the schedule (deleted outside this project's tools); `unavailable` when it could not be read now.
 */
export type SchedListStatus = "active" | "paused" | "ended" | "gone" | "unavailable";

/** One line of `sched.list`. */
export interface SchedListEntry {
  id: string;
  title: string;
  target: SchedTarget;
  status: SchedListStatus;
  /**
   * True for a `this_session` schedule that delivers into another chat than the calling agent's: only that chat's
   * agent or the user changes or deletes it. False for every other schedule, and for a call without an agent.
   */
  other_chat: boolean;
  /** The rule as dsh holds it (two lines), or null when gone or unavailable. */
  rrule: string | null;
  /** The prompt as dsh holds it, or null when gone or unavailable. */
  prompt: string | null;
  next_at: string | null;
  /** When the last message was delivered, or null. */
  last_delivered_at: string | null;
  created_at: string;
}

/** The answer of `sched.list`. */
export interface SchedListReport {
  schedules: SchedListEntry[];
}
