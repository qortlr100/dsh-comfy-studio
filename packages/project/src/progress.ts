/**
 * Record progress: how far each running record has got, as its operation last reported it through
 * `OperationContext.progress`. It lives in memory only (no file holds it, and undo, redo and the history never see it)
 * and ends with the record.
 *
 * Which records run comes from the record store's events ({@link RecordProgresses.observe}): the `update` to `running`
 * opens a record, and its final `update` ends it. A record that an earlier process left running and the runner executes
 * again has no such `update`; the runner opens it ({@link RecordProgresses.open}). The service calls `observe` before it
 * delivers the event to the subscribers, so a subscriber never receives a `progress` event of a record after the
 * `update` that ended it.
 *
 * Throttle: per record, at most one `progress` event every {@link PROGRESS_INTERVAL_MS}. A report inside the interval
 * waits on a timer, and the event it sends carries the last value reported by then; the end of the record drops it.
 *
 * Calls: the event sink it is given (the service's subscriptions). Called by the runner (`report`, `open`, `drop`) and the service
 * (`observe`, `of`, `forget`, `dispose`).
 *
 * @module @cs/project/progress
 */
import type { ProjectEvent, ProjectId, RecordId, RecordProgress } from "./types.ts";

/** The shortest time between two `progress` events of one record, in milliseconds. */
export const PROGRESS_INTERVAL_MS = 200;

/** One running record that has reported its progress. */
interface Entry {
  /** The value last reported. */
  latest: RecordProgress;
  /** When the record's last event went out (`Date.now()`); `-Infinity` before the first. */
  sentAt: number;
  /** The timer of the event that waits for the interval to pass; null when none waits. */
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * @param progress - a reported value.
 * @returns a copy with only the fields of {@link RecordProgress}, so the reporter cannot change the stored value.
 */
function copyOf(progress: RecordProgress): RecordProgress {
  return {
    label: progress.label,
    step: progress.step === null ? null : { value: progress.step.value, max: progress.step.max },
    part:
      progress.part === null ? null : { index: progress.part.index, count: progress.part.count },
  };
}

/** The progress of the running records of every project. */
export class RecordProgresses {
  /** Per project, each running record and its progress; null until the record reports one. */
  private readonly running = new Map<ProjectId, Map<RecordId, Entry | null>>();
  private readonly emit: (project: ProjectId, event: ProjectEvent) => void;
  private readonly intervalMs: number;
  private disposed = false;

  /**
   * @param emit - delivers a `progress` event to the project's subscribers.
   * @param intervalMs - the shortest time between two events of one record.
   */
  constructor(
    emit: (project: ProjectId, event: ProjectEvent) => void,
    intervalMs = PROGRESS_INTERVAL_MS,
  ) {
    this.emit = emit;
    this.intervalMs = intervalMs;
  }

  /**
   * Follow a record store event: an `update` to `running` opens the record, a final `update` ends it and drops its
   * progress with any event that waits. Other events change nothing.
   * @param project - the project the event is of.
   * @param event - the event, before the subscribers receive it.
   */
  observe(project: ProjectId, event: ProjectEvent): void {
    if (event.kind !== "update" || this.disposed) return;
    const { id, status } = event.record;
    if (status === "running") this.open(project, id);
    else if (status !== "pending") this.drop(project, id);
  }

  /**
   * Open a running record without its `update` to `running`: a record that an earlier process left running and the
   * runner executes again (a resumed operation). Opening an open record keeps its value.
   * @param project - the project.
   * @param record - the record.
   */
  open(project: ProjectId, record: RecordId): void {
    if (this.disposed) return;
    let records = this.running.get(project);
    if (records === undefined) {
      records = new Map();
      this.running.set(project, records);
    }
    if (!records.has(record)) records.set(record, null);
  }

  /**
   * Take a running record's progress: it replaces the value before, and goes out as an event now or, inside the
   * interval, once the interval has passed. A record that is not running is ignored.
   * @param project - the project.
   * @param record - the record.
   * @param progress - the record's progress now.
   */
  report(project: ProjectId, record: RecordId, progress: RecordProgress): void {
    const records = this.running.get(project);
    if (records?.has(record) !== true) return;
    const latest = copyOf(progress);
    const entry = records.get(record) ?? { latest, sentAt: -Infinity, timer: null };
    entry.latest = latest;
    records.set(record, entry);
    // A waiting event sends the newest value when its timer fires.
    if (entry.timer !== null) return;
    const wait = entry.sentAt + this.intervalMs - Date.now();
    if (wait <= 0) {
      this.send(project, record, entry);
      return;
    }
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (this.running.get(project)?.get(record) === entry) this.send(project, record, entry);
    }, wait);
    // A waiting event never keeps the process alive.
    entry.timer.unref();
  }

  /**
   * @param project - the project.
   * @returns the latest progress of each of the project's running records that has reported one, by record.
   */
  of(project: ProjectId): Record<RecordId, RecordProgress> {
    const result: Record<RecordId, RecordProgress> = {};
    for (const [record, entry] of this.running.get(project) ?? []) {
      if (entry !== null) result[record] = copyOf(entry.latest);
    }
    return result;
  }

  /**
   * End a record: drop its progress and any event that waits. Ending a record that is not running does nothing.
   * @param project - the project.
   * @param record - the record.
   */
  drop(project: ProjectId, record: RecordId): void {
    const records = this.running.get(project);
    if (records === undefined) return;
    clearTimeout(records.get(record)?.timer ?? undefined);
    records.delete(record);
    if (records.size === 0) this.running.delete(project);
  }

  /**
   * Forget a removed project: its records' final updates are never written, so their progress ends here.
   * @param project - the project.
   */
  forget(project: ProjectId): void {
    for (const entry of this.running.get(project)?.values() ?? []) {
      clearTimeout(entry?.timer ?? undefined);
    }
    this.running.delete(project);
  }

  /** Stop for good when the service goes away: clear every waiting event and take no record from here on. */
  dispose(): void {
    this.disposed = true;
    // `forget` deletes the entry being visited, which a Map's iteration allows.
    for (const project of this.running.keys()) this.forget(project);
  }

  /**
   * Send a record's latest value.
   * @param project - the project.
   * @param record - the record.
   * @param entry - the record's entry.
   */
  private send(project: ProjectId, record: RecordId, entry: Entry): void {
    entry.sentAt = Date.now();
    this.emit(project, { kind: "progress", record, progress: copyOf(entry.latest) });
  }
}
