import type { ProjectId, ProjectRecord, RecordId, SessionId } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it, vi } from "vitest";
import { CANVAS_LAYOUT_ROUTE } from "../shared.ts";
import { createCanvasActions, type CanvasShell } from "./actions.ts";

const projectId = (value: string): ProjectId => brandString<ProjectId>(value);
const recordId = (value: string): RecordId => brandString<RecordId>(value);
const sessionId = (value: string): SessionId => brandString<SessionId>(value);

function dummyRecord(id: string): ProjectRecord {
  return {
    id: recordId(id),
    parents: [],
    kind: "operation",
    component: "canvas",
    operation: "canvas.place",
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
    deterministic: true,
    status: "done",
    created_at: "2026-12-03T00:00:00.000Z",
  };
}

function makeShell(): { shell: CanvasShell; calls: Record<string, unknown[]> } {
  const calls: Record<string, unknown[]> = {
    run: [],
    check: [],
    upload: [],
    post: [],
    get: [],
    acceptStale: [],
    cancelRecord: [],
    openView: [],
    cite: [],
  };
  const shell: CanvasShell = {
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
    api: {
      run: vi.fn(async (call) => {
        calls["run"]?.push(call);
        return dummyRecord("rec-1");
      }),
      check: vi.fn(async (call) => {
        calls["check"]?.push(call);
        return [];
      }),
      undo: vi.fn(async () => undefined),
      redo: vi.fn(async () => undefined),
      cancelRecord: vi.fn(async (id) => {
        calls["cancelRecord"]?.push(id);
        return dummyRecord(id);
      }),
      acceptStale: vi.fn(async (id) => {
        calls["acceptStale"]?.push(id);
        return dummyRecord(id);
      }),
      decideProposal: vi.fn(async () => {
        throw new Error("unused");
      }),
      history: vi.fn(async () => {
        throw new Error("unused");
      }),
      get: vi.fn(async (path, query) => {
        calls["get"]?.push({ path, query });
        return { viewport: { x: 12, y: 24, zoom: 0.75 } };
      }),
      text: vi.fn(async () => "대본 본문"),
      post: vi.fn(async (path, body) => {
        calls["post"]?.push({ path, body });
        return {};
      }),
      upload: vi.fn(async (path, query, file) => {
        calls["upload"]?.push({ path, query, name: file.name });
        return { asset: "a".repeat(64), record: "rec-up" };
      }),
    },
    reportFailure: vi.fn(),
    reportNotice: vi.fn(),
    cite: vi.fn((t) => {
      calls["cite"]?.push(t);
    }),
    openView: vi.fn((viewId, target) => {
      calls["openView"]?.push({ viewId, target });
    }),
  };
  return { shell, calls };
}

describe("canvas actions", () => {
  it("dispatches moveNodes, placeAssets, file upload placement, layout persistence, and acceptStale", async () => {
    const { shell, calls } = makeShell();
    const actions = createCanvasActions(shell);

    await actions.moveNodes([{ node: "n1", x: 300, y: 120 }], "캔버스 노드 이동");
    await actions.moveNodes(
      [
        { node: "n1", x: 320, y: 140 },
        { node: "n2", x: 520, y: 240 },
      ],
      "캔버스 노드 이동",
    );
    await actions.placeItem({ kind: "document", id: "doc1" }, { x: 80, y: 90 });

    const file = new File(["hello"], "drop.png", { type: "image/png" });
    await actions.uploadFiles([file], { x: 200, y: 240 });

    await actions.acceptStale(["r1", "r1", "r2"]);
    expect(await actions.loadLayout("p1")).toEqual({ x: 12, y: 24, zoom: 0.75 });
    await actions.saveLayout("p1", { x: 15, y: 30, zoom: 1.2 });

    expect(calls["run"]).toEqual([
      {
        operation: "canvas.node_position",
        params: { node: "n1", x: 300, y: 120 },
        intent: "캔버스 노드 이동",
      },
      {
        operation: "canvas.node_position",
        params: {
          moves: [
            { node: "n1", x: 320, y: 140 },
            { node: "n2", x: 520, y: 240 },
          ],
        },
        intent: "캔버스 노드 이동",
      },
      {
        operation: "canvas.place",
        params: { kind: "document", item: "doc1", x: 80, y: 90 },
        intent: "캔버스에 노드 배치",
      },
      {
        operation: "canvas.place",
        params: { x: 200, y: 240 },
        inputs: [{ role: "asset", ref: "a".repeat(64) }],
        intent: "캔버스에 노드 배치",
      },
    ]);
    expect(calls["acceptStale"]).toEqual(["r1", "r2"]);
    expect(calls["get"]).toEqual([{ path: CANVAS_LAYOUT_ROUTE, query: { project: "p1" } }]);
    expect(calls["post"]).toEqual([
      { path: CANVAS_LAYOUT_ROUTE, body: { project: "p1", viewport: { x: 15, y: 30, zoom: 1.2 } } },
    ]);
    expect(await actions.readDocText("b1")).toBe("대본 본문");
  });
});
