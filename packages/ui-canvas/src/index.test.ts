import type { ProjectId, RecordId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import { describe, expect, it, vi } from "vitest";
import { apply } from "./index.ts";
import { CANVAS_READ_TOOL, CANVAS_STREAM_EVENT, parseQuery } from "./shared.ts";

interface FakeTool {
  name: string;
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>;
}

interface FakeAgent {
  id: string;
  session: { header: { delegationDepth?: number } };
  options: { subagentDepth?: number };
}

const ROOT_AGENT: FakeAgent = { id: "agent-root", session: { header: {} }, options: {} };
const CHILD_AGENT: FakeAgent = {
  id: "subagent-1",
  session: { header: { delegationDepth: 1 } },
  options: { subagentDepth: 1 },
};

function setupHost(opts: {
  project?: ProjectId | null;
  onSendEvent?: (
    project: string,
    event: string,
    data: unknown,
    answerRoute: (req: Request) => Promise<Response>,
  ) => number;
}) {
  const routes = new Map<string, (req: Request) => Promise<Response>>();
  const tools = new Map<string, FakeTool>();

  const fakeCtx = {
    csProject: {
      folder: () => null,
      sessionProject: () =>
        opts.project === undefined ? brandString<ProjectId>("p1") : opts.project,
    },
    csApi: {
      sendEvent(project: string, event: string, data: unknown): number {
        const answerRoute = routes.get("/api/cs/canvas/agent/answer");
        if (answerRoute === undefined) throw new Error("answer route not registered");
        return opts.onSendEvent?.(project, event, data, answerRoute) ?? 0;
      },
    },
    effect(fn: () => unknown) {
      fn();
    },
    inject(_deps: readonly string[], fn: (c: unknown) => void) {
      fn({
        connection: {
          fetch: {
            register(route: { path: string; fetch: (req: Request) => Promise<Response> }) {
              routes.set(route.path, route.fetch);
              return () => {
                routes.delete(route.path);
              };
            },
          },
        },
        tools: {
          register(tool: FakeTool) {
            tools.set(tool.name, tool);
            return () => {
              tools.delete(tool.name);
            };
          },
        },
        effect(clean: () => unknown) {
          clean();
        },
      });
    },
  };

  Reflect.apply(apply, undefined, [fakeCtx, { answerTimeoutMs: 500 }]);
  return { tools, routes };
}

function makeExec(agent: FakeAgent = ROOT_AGENT, aborted = false): ToolRunContext {
  const controller = new AbortController();
  if (aborted) controller.abort(new Error("aborted"));
  return standIn<ToolRunContext>({
    callId: "call-1",
    agent,
    signal: controller.signal,
  });
}

describe("cs_canvas_read host tool", () => {
  it("fails for delegated subagents and missing projects", async () => {
    const noProj = setupHost({ project: null });
    const toolNoProj = noProj.tools.get(CANVAS_READ_TOOL);
    expect(toolNoProj).toBeDefined();
    await expect(toolNoProj?.execute({}, makeExec())).rejects.toThrow("cs_proj_create");

    const delegated = setupHost({});
    const toolDelegated = delegated.tools.get(CANVAS_READ_TOOL);
    await expect(toolDelegated?.execute({}, makeExec(CHILD_AGENT))).rejects.toThrow(
      "root conversation agent",
    );
  });

  it("fails immediately when no browser SSE stream or open canvas answers", async () => {
    const closed = setupHost({
      onSendEvent: () => 0,
    });
    const tool = closed.tools.get(CANVAS_READ_TOOL);
    await expect(tool?.execute({}, makeExec())).rejects.toThrow(
      "No open canvas view shows project p1",
    );

    const notOpen = setupHost({
      onSendEvent: (_project, event, data, answerRoute) => {
        expect(event).toBe(CANVAS_STREAM_EVENT);
        const query = parseQuery(data);
        if (query === null) throw new Error("invalid query payload");
        queueMicrotask(() => {
          void answerRoute(
            new Request("http://localhost/api/cs/canvas/agent/answer", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ id: query.id, project: "p1", open: false }),
            }),
          );
        });
        return 1;
      },
    });
    await expect(notOpen.tools.get(CANVAS_READ_TOOL)?.execute({}, makeExec())).rejects.toThrow(
      "No open canvas view shows project p1",
    );
  });

  it("returns viewport and card snapshots when an open canvas responds", async () => {
    const spy = vi.fn();
    const { tools } = setupHost({
      onSendEvent: (project, event, data, answerRoute) => {
        spy(project, event, data);
        const query = parseQuery(data);
        if (query === null) throw new Error("invalid query payload");
        queueMicrotask(() => {
          void answerRoute(
            new Request("http://localhost/api/cs/canvas/agent/answer", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                id: query.id,
                project: "p1",
                open: true,
                viewport: { x: 10, y: 20, zoom: 1.25 },
                cards: [
                  {
                    id: "n1",
                    type: "generation",
                    title: "씬 1",
                    shown: brandString<RecordId>("r1"),
                    versions: 2,
                    x: 40,
                    y: 20,
                    width: 224,
                    height: 140,
                    rendering: false,
                    stale: true,
                  },
                ],
              }),
            }),
          );
        });
        return 1;
      },
    });

    const result = await tools.get(CANVAS_READ_TOOL)?.execute({}, makeExec());
    expect(spy).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      project: "p1",
      viewport: { x: 10, y: 20, zoom: 1.25 },
      cards: [
        {
          id: "n1",
          type: "generation",
          title: "씬 1",
          shown: "r1",
          versions: 2,
          x: 40,
          y: 20,
          width: 224,
          height: 140,
          rendering: false,
          stale: true,
        },
      ],
    });
  });
});
