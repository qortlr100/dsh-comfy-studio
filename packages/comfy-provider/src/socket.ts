/**
 * The progress socket of a run: best effort. It opens the backend's `/ws` before the run is submitted (an idle server
 * starts a prompt before it answers `/prompt`), keeps the frames until it learns the run ID, then turns the frames
 * about that run into `progress` events and tells the tracker when the server says the run ended, so that it polls at
 * once. A backend without a socket, a socket that does not open, errors or closes, changes nothing but the progress:
 * the tracker decides the end by polling. The design is `docs/PLAN_4-2.md` "실행" step 6.
 *
 * @module @cs/comfy-provider/socket
 */
import type { GraphRunEvent } from "@cs/catalog";
import type { ComfyBackend } from "@cs/comfy/backend";
import { parseWsMessage } from "@cs/comfy/protocol";

/** One `progress` event of a run. */
export type ProgressEvent = Extract<GraphRunEvent, { kind: "progress" }>;

/** The most frames a feed keeps before it knows the run, and the most events it keeps untaken. */
const MAX_KEPT = 1000;

/** The progress of one run from the backend's socket. */
export interface ProgressFeed {
  /**
   * Start reading the frames of a run, those that came before included.
   * @param run - the run ID the server gave.
   */
  bind(run: string): void;
  /**
   * @param listener - called when there are new events or when the server says the run ended; replaces the previous
   *   listener.
   */
  listen(listener: () => void): void;
  /**
   * @returns the events since the last call, oldest first, and whether the server said since then that the run
   *   ended (the tracker then polls at once).
   */
  take(): { events: ProgressEvent[]; ended: boolean };
  /** Close the socket and drop everything; calling it again does nothing. */
  close(): void;
}

/**
 * Open the progress socket of a run, if the backend has one.
 * @param backend - the server's backend.
 * @param clientId - the client ID the run is submitted with.
 * @param log - reports why the socket is not there; the message names no address.
 * @returns the feed, or null when the backend has no socket or it could not be opened.
 */
export function openProgressFeed(
  backend: ComfyBackend,
  clientId: string,
  log: (message: string) => void,
): ProgressFeed | null {
  if (backend.openSocket === undefined) return null;
  let socket: WebSocket;
  try {
    socket = backend.openSocket(clientId);
  } catch {
    log("The progress socket did not open; the run is followed by polling only.");
    return null;
  }
  return progressFeed(socket);
}

/**
 * Read a socket as the progress of one run.
 * @param socket - an open or opening socket.
 * @returns the feed.
 */
export function progressFeed(socket: WebSocket): ProgressFeed {
  let run: string | null = null;
  let closed = false;
  let listener: (() => void) | null = null;
  /** The node that is executing, for progress frames that do not name one. */
  let current: string | null = null;
  const early: string[] = [];
  let events: ProgressEvent[] = [];
  let ended = false;
  const stop = new AbortController();

  const notify = (): void => {
    listener?.();
  };
  const push = (event: ProgressEvent): void => {
    events.push(event);
    if (events.length > MAX_KEPT) events = events.slice(-MAX_KEPT);
  };
  const handle = (raw: string): void => {
    if (run === null) return;
    const message = parseWsMessage(raw, run);
    if (message === null) return;
    switch (message.type) {
      case "executing":
        current = message.node;
        push({ kind: "progress", node: message.node, value: null, max: null });
        notify();
        return;
      case "progress":
        push({
          kind: "progress",
          node: message.node ?? current,
          value: message.value,
          max: message.max,
        });
        notify();
        return;
      case "success":
      case "error":
      case "interrupted":
        // The server says the run ended: the tracker polls now instead of at its next turn.
        ended = true;
        notify();
        return;
      default:
        return;
    }
  };

  try {
    socket.binaryType = "arraybuffer";
  } catch {
    // A socket that refuses the setting still delivers text frames.
  }
  socket.addEventListener(
    "message",
    (event: MessageEvent) => {
      if (closed) return;
      const data: unknown = event.data;
      // Binary frames are preview images, which a run does not carry.
      if (typeof data !== "string") return;
      if (run === null) {
        if (early.length < MAX_KEPT) early.push(data);
        return;
      }
      handle(data);
    },
    { signal: stop.signal },
  );
  // Progress is best effort: an error or a close only ends the progress.
  socket.addEventListener("error", () => undefined, { signal: stop.signal });

  return {
    bind(id) {
      if (closed || run !== null) return;
      run = id;
      for (const raw of early.splice(0)) handle(raw);
    },
    listen(next) {
      listener = next;
      if (events.length > 0 || ended) notify();
    },
    take() {
      const taken = { events, ended };
      events = [];
      ended = false;
      return taken;
    },
    close() {
      if (closed) return;
      closed = true;
      listener = null;
      events = [];
      ended = false;
      early.length = 0;
      stop.abort();
      try {
        socket.close();
      } catch {
        // Closing a socket that never opened may throw; there is nothing left to release.
      }
    },
  };
}
