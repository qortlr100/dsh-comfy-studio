import { brandString } from "@deepseek-ai/dsh-brand";
import type { ProjectId, ProjectRecord, RecordId, SessionId } from "@cs/project/types";
import { describe, expect, it, vi } from "vitest";
import { CANVAS_ANSWER_ROUTE, CANVAS_STREAM_EVENT } from "../shared.ts";
import { createCanvasAgentBridge, type CanvasBridgeShell } from "./agent-bridge.ts";

const projectId = (value: string): ProjectId => brandString<ProjectId>(value);
const recordId = (value: string): RecordId => brandString<RecordId>(value);
const sessionId = (value: string): SessionId => brandString<SessionId>(value);

describe("canvas browser agent bridge", () => {
  it("answers open:false when canvas is closed and open:true with snapshot when active", () => {
    const holder: { listener?: (data: string | undefined) => void } = {};
    const post = vi.fn(async () => undefined);
    const unsubscribe = vi.fn();

    const dummyRecord: ProjectRecord = {
      id: recordId("r0"),
      parents: [],
      kind: "operation",
      component: "canvas",
      operation: null,
      operation_version: null,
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
      deterministic: true,
      status: "done",
      created_at: "2026-12-03T00:00:00.000Z",
    };

    const shell: CanvasBridgeShell = {
      project: {
        getSnapshot: () => ({
          projectId: projectId("p1"),
          sessionId: sessionId("s1"),
          phase: "ready",
          state: null,
          error: null,
          revision: 1,
        }),
        subscribe: () => () => {},
      },
      subscribeStream(event, fn) {
        expect(event).toBe(CANVAS_STREAM_EVENT);
        holder.listener = fn;
        return unsubscribe;
      },
      api: {
        post,
        run: vi.fn(async () => dummyRecord),
        check: vi.fn(async () => []),
        undo: vi.fn(async () => undefined),
        redo: vi.fn(async () => undefined),
        cancelRecord: vi.fn(async () => dummyRecord),
        acceptStale: vi.fn(async () => dummyRecord),
        decideProposal: vi.fn(async () => {
          throw new Error("unused");
        }),
        history: vi.fn(async () => {
          throw new Error("unused");
        }),
        get: vi.fn(async () => ({})),
        text: vi.fn(async () => ""),
        upload: vi.fn(async () => ({})),
      },
    };

    const bridge = createCanvasAgentBridge(shell);
    holder.listener?.(JSON.stringify({ id: "q1", session: "s1" }));
    expect(post).toHaveBeenCalledWith(CANVAS_ANSWER_ROUTE, {
      id: "q1",
      project: "p1",
      open: false,
    });

    const unregister = bridge.setProvider(() => ({
      projectId: "p1",
      viewport: { x: 10, y: 20, zoom: 1.5 },
      cards: [
        {
          id: "n1",
          type: "document",
          title: "1화",
          shown: "r1",
          versions: 1,
          x: 40,
          y: 20,
          width: 220,
          height: 140,
          rendering: false,
          stale: false,
        },
      ],
    }));

    holder.listener?.(JSON.stringify({ id: "q2", session: "s1" }));
    expect(post).toHaveBeenLastCalledWith(CANVAS_ANSWER_ROUTE, {
      id: "q2",
      project: "p1",
      open: true,
      viewport: { x: 10, y: 20, zoom: 1.5 },
      cards: [
        {
          id: "n1",
          type: "document",
          title: "1화",
          shown: "r1",
          versions: 1,
          x: 40,
          y: 20,
          width: 220,
          height: 140,
          rendering: false,
          stale: false,
        },
      ],
    });

    unregister();
    holder.listener?.(JSON.stringify({ id: "q3", session: "s1" }));
    expect(post).toHaveBeenLastCalledWith(CANVAS_ANSWER_ROUTE, {
      id: "q3",
      project: "p1",
      open: false,
    });

    bridge.dispose();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
