// Fixtures for this view's unit tests: records, entries and states without type assertions.
// Brands are compile-time only; the guards below let the fixtures carry them.

import type { ProjectAsset, WireAsset, WireState } from "@cs/api/wire";
import type {
  Actor,
  AssetId,
  HistoryEntry,
  ProjectId,
  ProjectRecord,
  RecordId,
  RecordStatus,
} from "@cs/project/types";

function isRecordId(value: string): value is RecordId {
  return value !== "";
}
function isAssetId(value: string): value is AssetId {
  return value !== "";
}
function isProjectId(value: string): value is ProjectId {
  return value !== "";
}

/** @param value - a non-empty text. @returns it as a record id. */
export function recordId(value: string): RecordId {
  if (!isRecordId(value)) throw new Error("empty id");
  return value;
}

/** @param value - a non-empty text. @returns it as an asset id. */
export function assetId(value: string): AssetId {
  if (!isAssetId(value)) throw new Error("empty id");
  return value;
}

/** @param value - a non-empty text. @returns it as a project id. */
export function projectId(value: string): ProjectId {
  if (!isProjectId(value)) throw new Error("empty id");
  return value;
}

/** What a fixture record may set. */
export interface RecordFixture {
  id: string;
  operation?: string | null;
  actor?: Actor;
  status?: RecordStatus;
  intent?: string;
  params?: Record<string, unknown>;
  outputs?: string[];
  createdAt?: string;
  error?: { code: string; message: string };
}

/** @param fixture - the record's facts. @returns a complete record. */
export function record(fixture: RecordFixture): ProjectRecord {
  const base: ProjectRecord = {
    id: recordId(fixture.id),
    parents: [],
    kind: "operation",
    component: "asset",
    operation: fixture.operation === undefined ? "asset.folder_create" : fixture.operation,
    operation_version: "1",
    actor: fixture.actor ?? "user",
    surface: "view",
    turn: null,
    session: null,
    tool_call: null,
    intent: fixture.intent ?? "",
    params: fixture.params ?? {},
    inputs: [],
    outputs: (fixture.outputs ?? []).map(assetId),
    based_on: null,
    supersedes: [],
    deterministic: false,
    status: fixture.status ?? "done",
    created_at: fixture.createdAt ?? "2026-11-29T10:00:00.000Z",
  };
  return fixture.error === undefined ? base : { ...base, error: fixture.error };
}

/** @param ids - record ids, newest first. @param current - the id at the current position. @returns the entries. */
export function entries(ids: readonly string[], current: string): HistoryEntry[] {
  const at = ids.indexOf(current);
  return ids.map((id, index) => ({
    record: record({ id }),
    place: index === at ? "current" : index > at ? "before" : "after",
  }));
}

/** @param id - an asset id. @param mime - its media type. @returns the asset. */
export function wireAsset(id: string, mime = "image/png"): WireAsset {
  return {
    id: assetId(id),
    mime,
    name: `${id}.png`,
    url: `/api/cs/asset?id=${id}`,
    thumb_url: null,
  };
}

/**
 * @param upTo - the record ids of the steps up to the current position, oldest first; the last
 *   is the head.
 * @param extra - parts of the proj slice to set.
 * @returns a state holding those records.
 */
export function stateAt(
  upTo: readonly string[],
  extra: { stale?: Record<string, string>; superseded?: Record<string, string> } = {},
): WireState {
  const stale: Record<RecordId, RecordId> = {};
  for (const [key, value] of Object.entries(extra.stale ?? {}))
    stale[recordId(key)] = recordId(value);
  const superseded: Record<RecordId, RecordId> = {};
  for (const [key, value] of Object.entries(extra.superseded ?? {})) {
    superseded[recordId(key)] = recordId(value);
  }
  const head = upTo[upTo.length - 1] ?? "r0";
  const assets: ProjectAsset[] = [];
  return {
    project: {
      id: projectId("p"),
      title: "P",
      created_at: "2026-11-29T10:00:00.000Z",
      path: "/tmp/p",
    },
    head: recordId(head),
    tip: recordId(head),
    components: {
      proj: {
        records: upTo.map((id) => record({ id })),
        stale,
        superseded,
        created_by: {},
        proposals: {},
      },
    },
    progress: {},
    assets,
  };
}
