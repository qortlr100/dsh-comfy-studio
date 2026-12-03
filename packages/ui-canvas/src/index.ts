/**
 * Host half of `@cs/ui-canvas`: registers `/api/cs/canvas/layout`, `/api/cs/canvas/agent/answer`,
 * and the `cs_canvas_read` agent tool which reads active browser canvas layout & cards via
 * `/cs/events` (`CsApi.sendEvent`).
 *
 * Follows DreamVerse `@dv/ui-canvas` (MIT, commit ec0ac62760); see `THIRD_PARTY_NOTICES.md`.
 *
 * @module @cs/ui-canvas
 */
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-agent";
import type {} from "@deepseek-ai/dsh-client-connection";
import { defineTool, type ToolRunContext } from "@deepseek-ai/dsh-tools";
import z from "@deepseek-ai/schemastery";
import { z as zod } from "zod";
import type {} from "@cs/api";
import { sessionOf } from "@cs/project";
import { CanvasChannel } from "./agent-channel.ts";
import { CanvasLayoutStore, layoutRoutes } from "./layout.ts";
import { CANVAS_READ_TOOL, type CanvasCard, type CanvasViewport } from "./shared.ts";

export * from "./shared.ts";
export { CanvasLayoutStore, LayoutRequestError, layoutRoutes } from "./layout.ts";
export { CanvasChannel, type AskCanvasResult, type ProjectStreamEmitter } from "./agent-channel.ts";

/** Plugin identifier. */
export const name = "cs-ui-canvas";

/** Required host services: `@cs/project` and `@cs/api` (for single SSE stream dispatch). */
export const inject = ["csProject", "csApi"];

/** Host half configuration. */
export interface Config {
  /** Milliseconds `cs_canvas_read` waits for the open browser canvas to respond. */
  answerTimeoutMs: number;
}

/** Loader validation. */
export const Config: z<Config> = z.object({
  answerTimeoutMs: z.natural().min(1).default(10_000),
});

const NO_PROJECT = "This conversation has no project yet: call cs_proj_create first.";
const DELEGATED =
  "cs_canvas_read serves only the root conversation agent; use cs_proj_state to read canvas node positions.";
const CANCELLED = "The call was cancelled before the open canvas answered.";
const noCanvas = (project: string): string =>
  `No open canvas view shows project ${project}. Ask the user to open the 캔버스 tab and call cs_canvas_read again, or inspect canvas nodes with cs_proj_state.`;

interface ReadResult {
  project: string;
  viewport: CanvasViewport | undefined;
  cards: CanvasCard[];
}

const DEPTH_SHAPE = zod.object({
  session: zod.object({
    header: zod.object({ delegationDepth: zod.number().int().nonnegative().optional() }),
  }),
  options: zod.object({ subagentDepth: zod.number().int().nonnegative().optional() }),
});

function delegationDepth(agent: unknown): number | null {
  const parsed = DEPTH_SHAPE.safeParse(agent);
  if (!parsed.success) return null;
  return Math.max(
    parsed.data.session.header.delegationDepth ?? 0,
    parsed.data.options.subagentDepth ?? 0,
  );
}

const RESULT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    project: { type: "string", required: true },
    viewport: {
      type: "object",
      additionalProperties: false,
      properties: {
        x: { type: "number", required: true },
        y: { type: "number", required: true },
        zoom: { type: "number", required: true },
      },
    },
    cards: {
      type: "array",
      required: true,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          id: { type: "string", required: true },
          type: { type: "string", required: true },
          title: { type: "string", required: true },
          shown: { type: "string", required: true },
          versions: { type: "integer", required: true },
          x: { type: "number", required: true },
          y: { type: "number", required: true },
          width: { type: "number", required: true },
          height: { type: "number", required: true },
          rendering: { type: "boolean", required: true },
          stale: { type: "boolean", required: true },
        },
      },
    },
  },
} as const;

/**
 * Host entry of `@cs/ui-canvas`.
 * @param ctx - Cordis host plugin context.
 * @param config - timeout config.
 */
export function apply(ctx: Context, config: Config): void {
  const store = new CanvasLayoutStore(ctx.csProject);
  const channel = new CanvasChannel(ctx.csApi);
  ctx.effect(() => () => channel.dispose(), "cs-ui-canvas: canvas channel");

  ctx.inject(["connection"], (connected) => {
    for (const route of [...layoutRoutes(store), ...channel.routes()]) {
      connected.effect(() => {
        const dispose = connected.connection.fetch.register(route);
        return () => {
          void dispose();
        };
      }, `cs-ui-canvas ${route.path}`);
    }
  });

  const readCanvas = async (exec: ToolRunContext): Promise<ReadResult> => {
    const agent = exec.agent;
    if (agent === undefined) throw new Error(NO_PROJECT);
    const depth = delegationDepth(agent);
    if (depth === null || depth > 0) {
      throw new Error(DELEGATED);
    }
    const session = sessionOf(exec);
    const project = ctx.csProject.sessionProject(session);
    if (project === null) throw new Error(NO_PROJECT);
    if (exec.signal.aborted) throw new Error(CANCELLED);

    const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(config.answerTimeoutMs)]);
    const pending = channel.ask(project, session, signal);
    if (pending === null) throw new Error(noCanvas(project));

    let answer;
    try {
      answer = await pending;
    } catch {
      throw new Error(exec.signal.aborted ? CANCELLED : noCanvas(project));
    }
    if (!answer.open) throw new Error(noCanvas(project));
    return {
      project,
      viewport: answer.viewport ?? undefined,
      cards: answer.cards,
    };
  };

  ctx.inject(["tools"], (tooled) => {
    tooled.effect(
      () =>
        tooled.tools.register(
          defineTool({
            name: CANVAS_READ_TOOL,
            description:
              "Read the project's currently open canvas: viewport (`x`, `y`, `zoom`) and every visible node card " +
              "with `id`, `type`, `title`, `versions`, `shown` (latest version record ID), box (`x`, `y` top-left including " +
              "20-unit caption; `width`, `height` frame below caption), `rendering`, and `stale`. Fails if the user has " +
              "not opened the 캔버스 view for this project.",
            parameters: {},
            output: {
              schema: RESULT_SCHEMA,
              render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
            },
            execute: (_args, exec) => readCanvas(exec),
          }),
        ),
      "cs-ui-canvas: cs_canvas_read",
    );
  });
}
