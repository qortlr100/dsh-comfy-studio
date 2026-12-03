// The one copy of the open project's state that every screen reads (`ShellService.project`),
// with the generation catalog and the operation list (and its labels). The feed follows the shell's open
// project: it reads the project's state whole, opens the project's event stream, and reads again
// a moment after the stream reports a change. Rules: docs/archive/PLAN_3-2.md "계약 ①" "규칙".
// No `ctx`, `fetch` or `EventSource` here: the reads and the stream are handed in.

import type { WireCatalogEntry, WireState } from "@cs/api/wire";
import type { RecordProgress } from "@cs/project/types";
import type { ShellState } from "./contract.ts";
import { eventsUrl } from "./event-stream.ts";
import type { OpenEvents, StreamEvent } from "./event-stream.ts";
import type { HostSource } from "./host.ts";
import { sessionOfProject } from "./navigation.ts";
import type { WorkspaceRow } from "./navigation.ts";
import type { Observable, OperationInfo, ProgressMap, ProjectFeed } from "./service.ts";
import { strings } from "./strings.ts";
import { labelsOf } from "./view-api.ts";
import type { FeedReads } from "./view-api.ts";

/** Milliseconds between a stream event and the read it causes; a burst of events reads once. */
export const FEED_DEBOUNCE_MS = 150;

/** What the feed follows. */
export interface FeedSources {
  /** The shell state: the open project, the main session and the project list. */
  readonly shell: Observable<ShellState>;
  /** dsh's workspace list, for the sessions of each project. */
  readonly workspaces: HostSource<{ readonly items: readonly WorkspaceRow[] }>;
}

/** The feed and its switches. */
export interface ProjectFeedHandle {
  readonly project: Observable<ProjectFeed>;
  /** Null before the first read. */
  readonly catalog: Observable<readonly WireCatalogEntry[] | null>;
  /** Empty before the first read. */
  readonly operationLabels: Observable<Readonly<Record<string, string>>>;
  /** Empty before the first read; the same read as `operationLabels`. */
  readonly operations: Observable<readonly OperationInfo[]>;
  /** The progress of the open project's unfinished records; empty before the first read. */
  readonly progress: Observable<ProgressMap>;
  /** Subscribe to a custom SSE event carried on `/cs/events` (such as `canvas_read`). */
  subscribeStream(
    this: void,
    event: string,
    listener: (data: string | undefined) => void,
  ): () => void;
  /** Read the open project's state now. Does nothing on the home page. */
  refresh(this: void): void;
  /** Close the stream, stop the timer and the subscriptions; later answers are dropped. */
  dispose(this: void): void;
}

/** An observable value with a setter that notifies only when the value changed. */
interface Cell<T> extends Observable<T> {
  set(this: void, next: T): void;
}

function cell<T>(initial: T, same: (a: T, b: T) => boolean = Object.is): Cell<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next) {
      if (same(value, next)) return;
      value = next;
      for (const listener of Array.from(listeners)) listener();
    },
  };
}

/** Whether two JSON values read the same; the catalog and the labels are small. */
function sameJson(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Whether every field of two feed snapshots is the same value. */
function sameFeed(a: ProjectFeed, b: ProjectFeed): boolean {
  return (
    a.projectId === b.projectId &&
    a.sessionId === b.sessionId &&
    a.phase === b.phase &&
    a.state === b.state &&
    a.error === b.error &&
    a.revision === b.revision
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const NO_LABELS: Readonly<Record<string, string>> = Object.freeze({});
const NO_OPERATIONS: readonly OperationInfo[] = Object.freeze([]);
const NO_PROGRESS: ProgressMap = Object.freeze({});

/** @returns the member of an object as an unknown value. */
function member(value: object, key: string): unknown {
  return Reflect.get(value, key);
}

/** @returns whether the value is an object with the two number members of a step or a run part. */
function hasNumbers(value: unknown, first: string, second: string): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof member(value, first) === "number" &&
    typeof member(value, second) === "number"
  );
}

/** @returns whether the value has the shape of a record's progress. */
function isRecordProgress(value: unknown): value is RecordProgress {
  if (typeof value !== "object" || value === null) return false;
  const label = member(value, "label");
  const step = member(value, "step");
  const part = member(value, "part");
  return (
    (label === null || typeof label === "string") &&
    (step === null || hasNumbers(step, "value", "max")) &&
    (part === null || hasNumbers(part, "index", "count"))
  );
}

/**
 * @param data - the data text of a `progress` event: the event as the stream sends it, `{ kind, record, progress }`.
 * @returns the record and its progress; null when the text is not that.
 */
function parseProgress(
  data: string | undefined,
): { record: string; progress: RecordProgress } | null {
  if (data === undefined) return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = member(value, "record");
  const progress = member(value, "progress");
  if (typeof record !== "string" || !isRecordProgress(progress)) return null;
  return { record, progress };
}

/** A subscriber threw while the feed published a read; the read itself is done. */
function listenerFailed(error: unknown): void {
  console.warn("cs-shell: a project feed listener failed", error);
}

/**
 * Whether undo has a step to go back to. The project layer moves the current position to its
 * parent on the history list and refuses (`nothing_to_undo`) at the list's first record
 * (@cs/project history.ts `History.undo`). `proj.records` is the list up to the current position,
 * oldest first (the `proj` reducer keeps every record of the chain; records outside the history
 * are not in it), so there is a parent exactly when it holds two records or more.
 * @param feed - the feed snapshot.
 * @param projectId - the project the caller shows.
 * @returns true when the feed holds that project's state and the state has a step before it.
 */
export function canUndo(feed: ProjectFeed, projectId: string): boolean {
  return feed.projectId === projectId && (feed.state?.components.proj.records.length ?? 0) >= 2;
}

/**
 * Whether redo has a step to go forward to: the current position is not the last step.
 * @param feed - the feed snapshot.
 * @param projectId - the project the caller shows.
 * @returns true when the feed holds that project's state and its head is not its tip.
 */
export function canRedo(feed: ProjectFeed, projectId: string): boolean {
  return feed.projectId === projectId && feed.state !== null && feed.state.head !== feed.state.tip;
}

/**
 * Start the feed.
 * @param sources - the shell state and dsh's workspace list.
 * @param reads - the state, catalog and operation reads.
 * @param openEvents - opens a project's event stream.
 * @returns the feed; it runs until `dispose`.
 */
export function createProjectFeed(
  sources: FeedSources,
  reads: FeedReads,
  openEvents: OpenEvents,
): ProjectFeedHandle {
  const feed = cell<ProjectFeed>(
    { projectId: null, sessionId: null, phase: "none", state: null, error: null, revision: 0 },
    sameFeed,
  );
  const catalog = cell<readonly WireCatalogEntry[] | null>(null, sameJson);
  const operationLabels = cell<Readonly<Record<string, string>>>(NO_LABELS, sameJson);
  const operations = cell<readonly OperationInfo[]>(NO_OPERATIONS, sameJson);
  // Its own cell: a progress tick changes this and not the feed, so the views of the state stay as they are.
  const progress = cell<ProgressMap>(NO_PROGRESS, sameJson);
  // One read of the operation list feeds both cells; each keeps its object while unchanged.
  const operationList: Cell<readonly OperationInfo[]> = {
    getSnapshot: operations.getSnapshot,
    subscribe: operations.subscribe,
    set(next) {
      operations.set(next);
      operationLabels.set(labelsOf(next));
    },
  };

  const patch = (fields: Partial<ProjectFeed>): void => {
    feed.set({ ...feed.getSnapshot(), ...fields });
  };

  let disposed = false;
  /** Grows with every change of the open project; a read or an event of an older one is dropped. */
  let epoch = 0;
  /** The number of the last state read started, and of the last one whose answer was taken. */
  let started = 0;
  let landed = 0;
  /** The project whose state is read and whose stream is open; null when none is. */
  let following: string | null = null;
  let closeStream: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Custom named SSE subscribers keyed by event name (e.g. `canvas_read`). */
  const streamListeners = new Map<string, Set<(data: string | undefined) => void>>();
  /** The catalog and the labels are read when the first project opens, then on `catalog`. */
  let catalogRead = false;
  const catalogReads = { started: 0, landed: 0 };
  const operationReads = { started: 0, landed: 0 };

  const clearTimer = (): void => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  };

  const stopStream = (): void => {
    const close = closeStream;
    closeStream = undefined;
    close?.();
  };

  const readState = (): void => {
    clearTimer();
    const projectId = following;
    if (disposed || projectId === null) return;
    started += 1;
    const mine = started;
    const at = epoch;
    // Only the newest answer for the project still open is taken.
    const current = (): boolean => !disposed && at === epoch && mine > landed;
    const read = async (): Promise<void> => {
      let state: WireState;
      try {
        state = await reads.state(projectId);
      } catch (error) {
        if (!current()) return;
        landed = mine;
        console.warn("cs-shell: project state read failed", error);
        patch({ phase: "failed", error: strings.stateReadFailed(messageOf(error)) });
        return;
      }
      if (!current()) return;
      landed = mine;
      // The read holds the unfinished records only, so a record that ended drops out of the map here.
      progress.set(state.progress);
      patch({ phase: "ready", state, error: null, revision: feed.getSnapshot().revision + 1 });
    };
    read().catch(listenerFailed);
  };

  /** Read again after `FEED_DEBOUNCE_MS`, once for every event that arrives meanwhile. */
  const schedule = (): void => {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      readState();
    }, FEED_DEBOUNCE_MS);
  };

  /** Read one project-independent value; the last answer wins and a failure keeps the value. */
  const readInto = <T>(
    count: { started: number; landed: number },
    read: () => Promise<T>,
    target: Cell<T>,
    what: string,
  ): void => {
    count.started += 1;
    const mine = count.started;
    const run = async (): Promise<void> => {
      let value: T;
      try {
        value = await read();
      } catch (error) {
        if (!disposed) console.warn(`cs-shell: ${what} read failed`, error);
        return;
      }
      if (disposed || mine < count.landed) return;
      count.landed = mine;
      target.set(value);
    };
    run().catch(listenerFailed);
  };

  const readCatalog = (): void => {
    readInto(catalogReads, () => reads.catalog(), catalog, "catalog");
    readInto(operationReads, () => reads.operations(), operationList, "operation list");
  };

  const onEvent = (at: number, event: StreamEvent, data?: string): void => {
    if (disposed || at !== epoch) return;
    if (event === "catalog") readCatalog();
    // A tick of progress changes one record's value and reads nothing.
    else if (event === "progress") {
      const tick = parseProgress(data);
      if (tick !== null) progress.set({ ...progress.getSnapshot(), [tick.record]: tick.progress });
    } else if (event === "canvas_read") {
      const listeners = streamListeners.get(event);
      if (listeners !== undefined) {
        for (const listener of Array.from(listeners)) {
          try {
            listener(data);
          } catch (error) {
            listenerFailed(error);
          }
        }
      }
    }
    // `ready` comes on every (re)connection: what changed while the stream was away is read too.
    else schedule();
  };

  /** Stop reading and listening; answers and events that are still on their way are dropped. */
  const unfollow = (): void => {
    epoch += 1;
    following = null;
    stopStream();
    clearTimer();
    progress.set(NO_PROGRESS);
  };

  const sync = (): void => {
    if (disposed) return;
    const shell = sources.shell.getSnapshot();
    const { items } = sources.workspaces.getSnapshot();
    const { projectId } = shell;
    const sessionId = sessionOfProject(shell.projects, items, shell.sessionId, projectId);
    if (projectId === feed.getSnapshot().projectId) {
      patch({ sessionId });
    } else {
      unfollow();
      if (projectId === null) {
        patch({ projectId: null, sessionId: null, phase: "none", state: null, error: null });
        return;
      }
      patch({ projectId, sessionId, phase: "loading", state: null, error: null });
    }
    // A project the shell is removing is not read: its folder may be gone by the time the
    // answer comes, and the frame keeps the last state until the center leaves it.
    const live = projectId !== null && shell.removing !== projectId ? projectId : null;
    if (live === following) return;
    if (live === null) {
      unfollow();
      return;
    }
    epoch += 1;
    following = live;
    if (!catalogRead) {
      catalogRead = true;
      readCatalog();
    }
    readState();
    const at = epoch;
    closeStream = openEvents(eventsUrl(live), (event, data) => {
      onEvent(at, event, data);
    });
  };

  const stops = [sources.shell.subscribe(sync), sources.workspaces.subscribe(sync)];
  sync();

  return {
    project: { getSnapshot: feed.getSnapshot, subscribe: feed.subscribe },
    catalog: { getSnapshot: catalog.getSnapshot, subscribe: catalog.subscribe },
    operationLabels: {
      getSnapshot: operationLabels.getSnapshot,
      subscribe: operationLabels.subscribe,
    },
    operations: { getSnapshot: operations.getSnapshot, subscribe: operations.subscribe },
    progress: { getSnapshot: progress.getSnapshot, subscribe: progress.subscribe },
    subscribeStream(event, listener) {
      let listeners = streamListeners.get(event);
      if (listeners === undefined) {
        listeners = new Set();
        streamListeners.set(event, listeners);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) streamListeners.delete(event);
      };
    },
    refresh: readState,
    dispose() {
      if (disposed) return;
      disposed = true;
      unfollow();
      for (const stop of stops) stop();
    },
  };
}
