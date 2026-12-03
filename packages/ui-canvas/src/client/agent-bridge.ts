/**
 * Browser bridge for `cs_canvas_read`: listens for `canvas_read` events delivered over the
 * shell's single `/cs/events` SSE stream and replies via `POST /api/cs/canvas/agent/answer`.
 * When `CanvasView` is closed, immediately reports `open: false` for the open project so host
 * queries fail fast without waiting for the answer timeout.
 */
import type { ShellService } from "@cs/ui-shell/service";
import {
  CANVAS_ANSWER_ROUTE,
  CANVAS_STREAM_EVENT,
  parseQuery,
  type CanvasCard,
  type CanvasReadAnswer,
  type CanvasViewport,
} from "../shared.ts";

/** Snapshot returned by an actively mounted `CanvasView`. */
export interface ActiveCanvasSnapshot {
  projectId: string;
  viewport: CanvasViewport;
  cards: CanvasCard[];
}

/** Provider supplied by the mounted `CanvasView`. */
export type ActiveCanvasProvider = () => ActiveCanvasSnapshot | null;

/** Minimal `ShellService` face needed by the canvas agent bridge. */
export type CanvasBridgeShell = Pick<ShellService, "api" | "project" | "subscribeStream">;

/** Handle returned by {@link createCanvasAgentBridge}. */
export interface CanvasAgentBridge {
  /** Register/replace the active canvas provider; returns an unregister callback for unmount cleanup. */
  setProvider(provider: ActiveCanvasProvider): () => void;
  /** Unsubscribe from the shell event stream. */
  dispose(): void;
}

/**
 * Start listening to `canvas_read` events on `shell.subscribeStream`.
 */
export function createCanvasAgentBridge(shell: CanvasBridgeShell): CanvasAgentBridge {
  let activeProvider: ActiveCanvasProvider | null = null;

  const reply = (answer: CanvasReadAnswer): void => {
    void shell.api.post(CANVAS_ANSWER_ROUTE, answer).catch(() => {
      // Best-effort reply; aborted or closed streams are ignored cleanly on host side.
    });
  };

  const unsubscribe = shell.subscribeStream(CANVAS_STREAM_EVENT, (raw) => {
    if (raw === undefined) return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return;
    }
    const query = parseQuery(parsedJson);
    if (query === null) return;

    const currentProject = shell.project.getSnapshot().projectId;
    if (currentProject === null) return;

    const snapshot = activeProvider?.() ?? null;
    if (snapshot === null || snapshot.projectId !== currentProject) {
      reply({
        id: query.id,
        project: currentProject,
        open: false,
      });
      return;
    }

    reply({
      id: query.id,
      project: snapshot.projectId,
      open: true,
      viewport: snapshot.viewport,
      cards: snapshot.cards,
    });
  });

  return {
    setProvider(provider) {
      activeProvider = provider;
      return () => {
        if (activeProvider === provider) {
          activeProvider = null;
        }
      };
    },
    dispose() {
      activeProvider = null;
      unsubscribe();
    },
  };
}
