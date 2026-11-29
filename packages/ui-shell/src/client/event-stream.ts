// The project event stream of the view API (`/cs/events?project=<id>`, docs/ARCHITECTURE.md
// "화면용 API") behind a small face, so the project feed is tested with a hand-made stream. The
// one use of `EventSource` in this package is here.

/** The named events the stream sends. Their data is not read: every event means "read again". */
export const STREAM_EVENTS = ["ready", "record", "update", "line", "catalog"] as const;

/** One named event of the stream. */
export type StreamEvent = (typeof STREAM_EVENTS)[number];

/**
 * Open a project's event stream.
 * @param url - the stream URL.
 * @param onEvent - called with the name of every event that arrives.
 * @returns a function that closes the stream; nothing arrives after it.
 */
export type OpenEvents = (url: string, onEvent: (event: StreamEvent) => void) => () => void;

/**
 * @param projectId - the project.
 * @returns the URL of the project's stream.
 */
export function eventsUrl(projectId: string): string {
  return `/cs/events?${new URLSearchParams({ project: projectId }).toString()}`;
}

/**
 * The stream over the browser's `EventSource`. It reconnects by itself after a drop and the
 * server sends `ready` on every connection, so the feed reads again then; no reconnect loop of
 * our own.
 */
export const openEventSource: OpenEvents = (url, onEvent) => {
  const source = new EventSource(url);
  let open = true;
  for (const name of STREAM_EVENTS) {
    source.addEventListener(name, () => {
      if (open) onEvent(name);
    });
  }
  return () => {
    open = false;
    source.close();
  };
};
