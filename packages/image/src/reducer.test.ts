/**
 * Unit tests for `@cs/image/reducer`: settings state transitions and agentSummary reporting.
 */
import type { AssetId, ProjectRecord, ProjectState, RecordId, SessionId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { imageReducer, initialSlice } from "./reducer.ts";
import { IMAGE_OPERATIONS, type ImageSlice } from "./types.ts";

const rid = (id: string): RecordId => brandString<RecordId>(id);
const sid = (): SessionId => brandString<SessionId>("s1");

function makeRecord(overrides: Omit<Partial<ProjectRecord>, "id"> & { id: string }): ProjectRecord {
  return {
    parents: [],
    kind: "operation",
    component: "image",
    operation: IMAGE_OPERATIONS.generate,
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
  slice: ImageSlice | undefined,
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
      image: slice,
    },
  });
}

describe("imageReducer", () => {
  it("defaults agent_run to false and ignores malformed or unfinished settings records", () => {
    const start = initialSlice();
    expect(start).toEqual({ settings: { agent_run: false } });

    const ignoredPending = imageReducer.reduce(
      start,
      makeRecord({
        id: "r1",
        operation: IMAGE_OPERATIONS.settings,
        params: { agent_run: true },
        status: "pending",
      }),
    );
    expect(ignoredPending).toEqual(start);

    const ignoredBad = imageReducer.reduce(
      start,
      makeRecord({
        id: "r2",
        operation: IMAGE_OPERATIONS.settings,
        params: { agent_run: "yes" },
        status: "done",
      }),
    );
    expect(ignoredBad).toEqual(start);

    const enabled = imageReducer.reduce(
      start,
      makeRecord({
        id: "r3",
        operation: IMAGE_OPERATIONS.settings,
        params: { agent_run: true },
        status: "done",
      }),
    );
    expect(enabled).toEqual({ settings: { agent_run: true } });
  });

  it("omits image from agentSummary while idle/unused and reports recent/unfinished/stale once used", () => {
    expect(
      imageReducer.agentSummary?.(
        initialSlice(),
        { url: () => "" },
        stateWith([], initialSlice()),
        sid(),
      ),
    ).toEqual({});

    const records = [
      makeRecord({
        id: "r1",
        params: { label: "Scene 1", model: "gpt-image-1", prompt: "Harbor dusk" },
        status: "done",
        outputs: [brandString<AssetId>("a1"), brandString<AssetId>("a2")],
      }),
      makeRecord({
        id: "r2",
        params: { prompt: "Rainy neon alley in wide shot cinematography" },
        status: "running",
      }),
    ];
    expect(
      imageReducer.agentSummary?.(
        { settings: { agent_run: true } },
        { url: () => "" },
        stateWith(records, { settings: { agent_run: true } }, { r1: "r2" }),
        sid(),
      ),
    ).toEqual({
      image: {
        agent_may_run: true,
        unfinished: 1,
        stale: 1,
        recent: [
          {
            id: "r2",
            label: "Rainy neon alley in wide shot cinematogr…",
            model: null,
            status: "running",
            outputs: 0,
          },
          {
            id: "r1",
            label: "Scene 1",
            model: "gpt-image-1",
            status: "done",
            outputs: 2,
            stale: true,
          },
        ],
      },
    });
  });
});
