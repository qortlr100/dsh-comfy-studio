// Fixtures for this view's unit tests: states and storage answers without type assertions.

import type { WireState } from "@cs/api/wire";
import type { ProjectId, ProjectRecord, RecordId } from "@cs/project/types";
import type { MirrorJob } from "@cs/storage/types";

function isRecordId(value: string): value is RecordId {
  return value !== "";
}
function isProjectId(value: string): value is ProjectId {
  return value !== "";
}

/** @param value - a non-empty text. @returns it as a project id. */
export function projectId(value: string): ProjectId {
  if (!isProjectId(value)) throw new Error("empty id");
  return value;
}

/**
 * @param slices - which settings slices the state holds: absent keys leave the slice out.
 * @returns a state with an empty history and those slices.
 */
export function stateWith(
  slices: { gen?: boolean; blender?: boolean; speech?: boolean; image?: boolean } = {},
): WireState {
  const head = "r0";
  if (!isRecordId(head)) throw new Error("unreachable");
  return {
    project: { id: projectId("p"), title: "P", created_at: "2026-11-29T10:00:00.000Z", path: "/p" },
    head,
    tip: head,
    components: {
      proj: { records: [], stale: {}, superseded: {}, created_by: {}, proposals: {} },
      ...(slices.gen === undefined ? {} : { gen: { settings: { agent_run: slices.gen } } }),
      ...(slices.blender === undefined
        ? {}
        : { blender: { settings: { agent_run: slices.blender } } }),
      ...(slices.speech === undefined
        ? {}
        : { speech: { settings: { agent_run: slices.speech } } }),
      ...(slices.image === undefined ? {} : { image: { settings: { agent_run: slices.image } } }),
    },
    progress: {},
    assets: [],
  };
}

/** @param change - what differs from a finished job of project `p`. @returns the job. */
export function job(change: Partial<MirrorJob> = {}): MirrorJob {
  return {
    project: projectId("p"),
    status: "done",
    started_at: "2026-11-29T10:00:00.000Z",
    finished_at: "2026-11-29T10:00:05.000Z",
    total: 10,
    uploaded: 6,
    skipped: 4,
    failed: 0,
    bytes: 2048,
    failures: [],
    error: null,
    ...change,
  };
}

/** @returns a finished settings record, for a fake that answers a call. */
export function settingsRecord(): ProjectRecord {
  const id = "r1";
  if (!isRecordId(id)) throw new Error("unreachable");
  return {
    id,
    parents: [],
    kind: "operation",
    component: "gen",
    operation: "gen.settings",
    operation_version: "1",
    actor: "user",
    surface: "view",
    turn: null,
    session: null,
    tool_call: null,
    intent: "",
    params: {},
    inputs: [],
    outputs: [],
    based_on: null,
    supersedes: [],
    deterministic: false,
    status: "done",
    created_at: "2026-11-29T10:00:00.000Z",
  };
}
