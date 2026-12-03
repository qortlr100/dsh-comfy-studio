/**
 * Host end of `cs_canvas_read`: asks browsers watching a project's `/cs/events` SSE stream for
 * the open canvas cards and viewport (`canvas_read`), and receives answers at
 * `POST /api/cs/canvas/agent/answer`. No separate SSE connection is opened.
 *
 * Follows DreamVerse `@dv/ui-canvas/agent-channel` (MIT, commit ec0ac62760) adapted to piggyback
 * on `CsApi.sendEvent`; see `THIRD_PARTY_NOTICES.md`.
 *
 * @module @cs/ui-canvas/agent-channel
 */
import { randomUUID } from "node:crypto";
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import type { ProjectId, SessionId } from "@cs/project/types";
import {
  CANVAS_ANSWER_ROUTE,
  CANVAS_STREAM_EVENT,
  parseAnswer,
  type CanvasCard,
  type CanvasViewport,
} from "./shared.ts";

/** Result returned by {@link CanvasChannel.ask}. */
export type AskCanvasResult =
  { open: true; viewport: CanvasViewport | null; cards: CanvasCard[] } | { open: false };

/** Stream emitter interface fulfilled by `CsApi`. */
export interface ProjectStreamEmitter {
  sendEvent(projectId: ProjectId, event: string, data: unknown): number;
}

interface PendingRead {
  readonly project: string;
  readonly streamCount: number;
  closedCount: number;
  resolve(result: AskCanvasResult): void;
  reject(reason: unknown): void;
}

const NOOP = (): void => {};

/** Coordinates `canvas_read` queries and HTTP answers across active project streams. */
export class CanvasChannel {
  private readonly emitter: ProjectStreamEmitter;
  private readonly waiting = new Map<string, PendingRead>();

  constructor(emitter: ProjectStreamEmitter) {
    this.emitter = emitter;
  }

  /**
   * Query active `/cs/events` subscribers of `project` beside `session`.
   * @returns `null` synchronously if no browser SSE stream is connected for `project`, otherwise
   *   a promise settling once an open canvas replies (`open: true`) or all tabs report `open: false`.
   */
  ask(
    project: ProjectId,
    session: SessionId,
    signal: AbortSignal,
  ): Promise<AskCanvasResult> | null {
    if (signal.aborted) {
      return Promise.reject(
        signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)),
      );
    }
    const id = randomUUID();
    let resolveFn: (value: AskCanvasResult) => void = NOOP;
    let rejectFn: (reason?: unknown) => void = NOOP;
    const promise = new Promise<AskCanvasResult>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });

    // Placeholder inserted before `sendEvent` so a synchronous in-process test answer can match immediately.
    const entry: PendingRead = {
      project,
      streamCount: 1,
      closedCount: 0,
      resolve: (result) => {
        cleanup();
        resolveFn(result);
      },
      reject: (reason) => {
        cleanup();
        rejectFn(reason);
      },
    };
    const onAbort = (): void => {
      entry.reject(signal.reason instanceof Error ? signal.reason : new Error("Cancelled"));
    };
    const cleanup = (): void => {
      this.waiting.delete(id);
      signal.removeEventListener("abort", onAbort);
    };
    this.waiting.set(id, entry);
    signal.addEventListener("abort", onAbort, { once: true });

    const streamCount = this.emitter.sendEvent(project, CANVAS_STREAM_EVENT, { id, session });
    if (streamCount <= 0) {
      cleanup();
      return null;
    }
    const updated: PendingRead = {
      ...entry,
      streamCount,
    };
    this.waiting.set(id, updated);
    if (entry.closedCount >= streamCount) {
      updated.resolve({ open: false });
    }
    return promise;
  }

  /** Reject any awaiting tool calls on plugin teardown. */
  dispose(): void {
    const entries = [...this.waiting.values()];
    this.waiting.clear();
    for (const entry of entries) {
      entry.reject(new Error("Canvas channel closed."));
    }
  }

  /** @returns Fetch route handling `POST /api/cs/canvas/agent/answer`. */
  routes(): ConnectionFetchRoute[] {
    return [
      {
        path: CANVAS_ANSWER_ROUTE,
        methods: ["POST"],
        requestBody: "buffered",
        fetch: async (request) => {
          const body: unknown = await request.json().catch(() => null);
          const id: unknown =
            typeof body === "object" && body !== null && !Array.isArray(body)
              ? Reflect.get(body, "id")
              : undefined;
          const pending = typeof id === "string" ? this.waiting.get(id) : undefined;
          if (pending === undefined) return new Response(null, { status: 404 });
          const parsed = parseAnswer(body, pending.project);
          if (parsed === null) return new Response(null, { status: 404 });
          if (parsed.open) {
            pending.resolve({
              open: true,
              viewport: parsed.viewport ?? null,
              cards: parsed.cards ?? [],
            });
          } else {
            pending.closedCount += 1;
            if (pending.closedCount >= pending.streamCount) {
              pending.resolve({ open: false });
            }
          }
          return new Response(null, { status: 204 });
        },
      },
    ];
  }
}
