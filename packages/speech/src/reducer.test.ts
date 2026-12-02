/**
 * Unit tests for `@cs/speech/reducer`: settings state transitions and agentSummary reporting.
 */
import type { AssetId, ProjectRecord, ProjectState, RecordId, SessionId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { initialSlice, speechReducer } from "./reducer.ts";
import { SPEECH_OPERATIONS, type SpeechSlice } from "./types.ts";

const rid = (id: string): RecordId => brandString<RecordId>(id);
const sid = (): SessionId => brandString<SessionId>("s1");

function makeRecord(overrides: Omit<Partial<ProjectRecord>, "id"> & { id: string }): ProjectRecord {
  return {
    parents: [],
    kind: "operation",
    component: "speech",
    operation: SPEECH_OPERATIONS.synthesize,
    operation_version: "1",
    params: {},
    inputs: [],
    outputs: [],
    actor: "user",
    surface: "view",
    turn: null,
    session: null,
    tool_call: null,
    intent: "intent",
    based_on: null,
    supersedes: [],
    deterministic: false,
    status: "done",
    created_at: "2026-12-02T00:00:00.000Z",
    ...overrides,
    id: rid(overrides.id),
  };
}

function stateWith(
  records: ProjectRecord[],
  slice: SpeechSlice | undefined,
  stale: Record<string, string> = {},
): ProjectState {
  return standIn<ProjectState>({
    components: {
      proj: {
        records,
        proposals: {},
        created_by: {},
        stale,
        superseded: {},
        notes: {},
      },
      speech: slice,
    },
  });
}

describe("speechReducer", () => {
  it("defaults agent_run to false and ignores malformed or unfinished settings records", () => {
    const start = initialSlice();
    expect(start).toEqual({ settings: { agent_run: false } });

    const ignoredPending = speechReducer.reduce(
      start,
      makeRecord({
        id: "r1",
        operation: SPEECH_OPERATIONS.settings,
        params: { agent_run: true },
        status: "pending",
      }),
    );
    expect(ignoredPending).toEqual(start);

    const ignoredBad = speechReducer.reduce(
      start,
      makeRecord({
        id: "r2",
        operation: SPEECH_OPERATIONS.settings,
        params: { agent_run: "yes" },
        status: "done",
      }),
    );
    expect(ignoredBad).toEqual(start);

    const enabled = speechReducer.reduce(
      start,
      makeRecord({
        id: "r3",
        operation: SPEECH_OPERATIONS.settings,
        params: { agent_run: true },
        status: "done",
      }),
    );
    expect(enabled).toEqual({ settings: { agent_run: true } });
  });

  it("omits speech from agentSummary while idle/unused and reports recent/unfinished/stale once used", () => {
    expect(
      speechReducer.agentSummary?.(
        initialSlice(),
        { url: () => "" },
        stateWith([], initialSlice()),
        sid(),
      ),
    ).toEqual({});

    const records = [
      makeRecord({
        id: "r1",
        params: { label: "Line 1", voice: "alloy" },
        status: "done",
        outputs: [brandString<AssetId>("a1")],
      }),
      makeRecord({
        id: "r2",
        params: { voice: "nova" },
        status: "running",
      }),
    ];
    expect(
      speechReducer.agentSummary?.(
        { settings: { agent_run: true } },
        { url: () => "" },
        stateWith(records, { settings: { agent_run: true } }, { r1: "r2" }),
        sid(),
      ),
    ).toEqual({
      speech: {
        agent_may_run: true,
        unfinished: 1,
        stale: 1,
        recent: [
          { id: "r2", label: "nova", voice: "nova", status: "running", outputs: 0 },
          { id: "r1", label: "Line 1", voice: "alloy", status: "done", outputs: 1, stale: true },
        ],
      },
    });
  });
});
