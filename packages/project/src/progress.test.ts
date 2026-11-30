/**
 * Tests of record progress: the throttle of `progress` events, the latest value per running record, and its end with
 * the record; then the same through the runner, where an operation reports with `context.progress`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OperationSpec } from "./operation-types.ts";
import { PROGRESS_INTERVAL_MS, RecordProgresses } from "./progress.ts";
import {
  createTestProject,
  defined,
  standIn,
  startModules,
  userOrigin,
  type ProjectModules,
} from "./testing/support.ts";
import type {
  OperationContext,
  ProjectEvent,
  ProjectId,
  RecordId,
  RecordProgress,
  RecordStatus,
  RunRequest,
} from "./types.ts";

const PROJECT = standIn<ProjectId>("p1");
const OTHER = standIn<ProjectId>("p2");
const R1 = standIn<RecordId>("r1");
const R2 = standIn<RecordId>("r2");

/**
 * @param label - the label.
 * @param value - the step value; the step is out of 10.
 * @returns a progress value.
 */
function at(label: string, value: number): RecordProgress {
  return { label, step: { value, max: 10 }, part: { index: 1, count: 2 } };
}

/**
 * @param record - a record ID.
 * @param status - its new status.
 * @returns the record store's `update` event of the record.
 */
function updated(record: RecordId, status: RecordStatus): ProjectEvent {
  return standIn<ProjectEvent>({ kind: "update", record: { id: record, status } });
}

describe("RecordProgresses", () => {
  let sent: Array<{ project: ProjectId; event: ProjectEvent }>;
  let progress: RecordProgresses;

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    progress = new RecordProgresses((project, event) => {
      sent.push({ project, event });
    });
  });

  afterEach(() => {
    progress.dispose();
    vi.useRealTimers();
  });

  it("sends the first report at once and at most one more per interval, with the last value", () => {
    progress.observe(PROJECT, updated(R1, "running"));
    progress.report(PROJECT, R1, at("a", 1));
    progress.report(PROJECT, R1, at("b", 2));
    progress.report(PROJECT, R1, at("c", 3));
    expect(sent).toEqual([
      { project: PROJECT, event: { kind: "progress", record: R1, progress: at("a", 1) } },
    ]);
    expect(progress.of(PROJECT)).toEqual({ [R1]: at("c", 3) });
    vi.advanceTimersByTime(PROGRESS_INTERVAL_MS - 1);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sent.map(({ event }) => event)).toEqual([
      { kind: "progress", record: R1, progress: at("a", 1) },
      { kind: "progress", record: R1, progress: at("c", 3) },
    ]);
    // Nothing reported since: no event.
    vi.advanceTimersByTime(5 * PROGRESS_INTERVAL_MS);
    expect(sent).toHaveLength(2);
    // The interval has passed: the next report goes out at once.
    progress.report(PROJECT, R1, at("d", 4));
    expect(sent).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("throttles each record on its own", () => {
    progress.observe(PROJECT, updated(R1, "running"));
    progress.observe(PROJECT, updated(R2, "running"));
    progress.report(PROJECT, R1, at("a", 1));
    progress.report(PROJECT, R2, at("x", 1));
    expect(sent.map(({ event }) => event)).toEqual([
      { kind: "progress", record: R1, progress: at("a", 1) },
      { kind: "progress", record: R2, progress: at("x", 1) },
    ]);
  });

  it("drops the waiting event and the value when the record ends", () => {
    progress.observe(PROJECT, updated(R1, "running"));
    progress.report(PROJECT, R1, at("a", 1));
    progress.report(PROJECT, R1, at("b", 2));
    progress.observe(PROJECT, updated(R1, "done"));
    expect(progress.of(PROJECT)).toEqual({});
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5 * PROGRESS_INTERVAL_MS);
    expect(sent).toHaveLength(1);
    // A report after the end is ignored.
    progress.report(PROJECT, R1, at("c", 3));
    expect(sent).toHaveLength(1);
    expect(progress.of(PROJECT)).toEqual({});
  });

  it("ignores a record that is not running and events other than updates", () => {
    progress.report(PROJECT, R1, at("a", 1));
    progress.observe(PROJECT, updated(R1, "pending"));
    progress.observe(PROJECT, standIn<ProjectEvent>({ kind: "record", record: { id: R1 } }));
    progress.report(PROJECT, R1, at("b", 2));
    expect(sent).toEqual([]);
    expect(progress.of(PROJECT)).toEqual({});
  });

  it("keeps only the fields of a progress and hands out copies", () => {
    progress.observe(PROJECT, updated(R1, "running"));
    const given = standIn<RecordProgress>({ ...at("a", 1), extra: "kept out" });
    progress.report(PROJECT, R1, given);
    defined(given.step).value = 9;
    const read = defined(progress.of(PROJECT)[R1]);
    expect(read).toEqual(at("a", 1));
    defined(read.step).value = 7;
    expect(progress.of(PROJECT)[R1]).toEqual(at("a", 1));
    expect(sent[0]?.event).toEqual({ kind: "progress", record: R1, progress: at("a", 1) });
  });

  it("keeps projects apart, and forgets a removed project with its waiting events", () => {
    progress.observe(PROJECT, updated(R1, "running"));
    progress.observe(OTHER, updated(R1, "running"));
    progress.report(PROJECT, R1, at("a", 1));
    progress.report(PROJECT, R1, at("b", 2));
    progress.report(OTHER, R1, at("x", 1));
    expect(progress.of(OTHER)).toEqual({ [R1]: at("x", 1) });
    progress.forget(PROJECT);
    expect(progress.of(PROJECT)).toEqual({});
    expect(progress.of(OTHER)).toEqual({ [R1]: at("x", 1) });
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(PROGRESS_INTERVAL_MS);
    expect(sent.map(({ project }) => project)).toEqual([PROJECT, OTHER]);
  });

  it("clears every waiting event when disposed and takes no record after", () => {
    progress.observe(PROJECT, updated(R1, "running"));
    progress.report(PROJECT, R1, at("a", 1));
    progress.report(PROJECT, R1, at("b", 2));
    progress.dispose();
    expect(vi.getTimerCount()).toBe(0);
    progress.observe(PROJECT, updated(R2, "running"));
    progress.report(PROJECT, R2, at("c", 3));
    expect(sent).toHaveLength(1);
    expect(progress.of(PROJECT)).toEqual({});
  });

  it("waits the interval that the constructor sets", () => {
    const quick = new RecordProgresses((project, event) => {
      sent.push({ project, event });
    }, 50);
    quick.observe(PROJECT, updated(R1, "running"));
    quick.report(PROJECT, R1, at("a", 1));
    quick.report(PROJECT, R1, at("b", 2));
    vi.advanceTimersByTime(50);
    expect(sent).toHaveLength(2);
    quick.dispose();
  });
});

/**
 * An operation spec with test defaults on the stand-in `image` component.
 * @param name - the operation name.
 * @param execute - its execute function.
 * @param extra - other spec fields.
 * @returns the spec.
 */
function operation(
  name: string,
  execute: OperationSpec["execute"],
  extra: Partial<OperationSpec> = {},
): OperationSpec {
  return {
    name,
    component: "image",
    version: "1",
    params: {},
    inputs: {},
    outputs: [],
    description: "A test operation.",
    summarize: () => "ran",
    deterministic: false,
    resource: "none",
    execute,
    ...extra,
  };
}

/**
 * @param project - the project.
 * @param name - the operation name.
 * @returns a user's run request without params or inputs.
 */
function request(project: ProjectId, name: string): RunRequest {
  return { project, operation: name, params: {}, inputs: [], ...userOrigin() };
}

/**
 * @param m - the modules.
 * @returns the `progress` events the subscribers received, in order.
 */
function progressEvents(m: ProjectModules): Array<Extract<ProjectEvent, { kind: "progress" }>> {
  return m.events.flatMap(({ event }) => (event.kind === "progress" ? [event] : []));
}

/**
 * @param m - the modules.
 * @param record - a record.
 * @returns the kinds of the record's own events after its final update; it must have one.
 */
function eventsAfterEnd(m: ProjectModules, record: RecordId): string[] {
  const end = m.events.findIndex(
    ({ event }) =>
      event.kind === "update" &&
      event.record.id === record &&
      ["done", "failed", "cancelled"].includes(event.record.status),
  );
  expect(end).toBeGreaterThanOrEqual(0);
  return m.events
    .slice(end + 1)
    .flatMap(({ event }) =>
      event.kind === "line" ||
      (event.kind === "progress" ? event.record : event.record.id) !== record
        ? []
        : [event.kind],
    );
}

/**
 * Wait longer than one throttle interval, for an event that should not come.
 * @returns once it has passed.
 */
function pastInterval(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, PROGRESS_INTERVAL_MS + 50);
  });
}

describe("progress through the runner", () => {
  it("delivers an operation's reports throttled with the last value, and shows it only while the record runs", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const release = Promise.withResolvers<undefined>();
    m.runner.registerOperation(
      operation("image.long", async (context) => {
        context.progress(at("a", 1));
        context.progress(at("b", 2));
        context.progress(at("c", 3));
        await release.promise;
        return { outputs: [] };
      }),
    );
    const running = m.runner.run(request(project, "image.long"));
    await vi.waitFor(() => {
      expect(progressEvents(m)).toHaveLength(2);
    });
    const [first, last] = progressEvents(m);
    const record = defined(first).record;
    expect(defined(first).progress).toEqual(at("a", 1));
    expect(defined(last)).toEqual({ kind: "progress", record, progress: at("c", 3) });
    expect(m.progress.of(project)).toEqual({ [record]: at("c", 3) });
    release.resolve(undefined);
    expect((await running).record?.status).toBe("done");
    expect(m.progress.of(project)).toEqual({});
    expect(m.store.listRecords(project).every((line) => !("progress" in line))).toBe(true);
  });

  it("sends no progress after the final update when an event still waited", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    m.runner.registerOperation(
      operation("image.quick", (context) => {
        context.progress(at("a", 1));
        context.progress(at("b", 2));
        return Promise.resolve({ outputs: [] });
      }),
    );
    const { record } = await m.runner.run(request(project, "image.quick"));
    await pastInterval();
    const id = defined(record).id;
    expect(progressEvents(m).map((event) => event.progress)).toEqual([at("a", 1)]);
    expect(eventsAfterEnd(m, id)).not.toContain("progress");
    expect(m.progress.of(project)).toEqual({});
  });

  it("ends the progress of a record the user stops or that fails", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const reported = Promise.withResolvers<RecordId>();
    m.runner.registerOperation(
      operation("image.stoppable", async (context) => {
        context.progress(at("a", 1));
        context.progress(at("b", 2));
        reported.resolve(defined(context.record).id);
        await new Promise((_, reject) => {
          context.signal.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        });
        return { outputs: [] };
      }),
    );
    m.runner.registerOperation(
      operation("image.broken", (context) => {
        context.progress(at("a", 1));
        context.progress(at("b", 2));
        return Promise.reject(new Error("the server went away"));
      }),
    );
    const stopping = m.runner.run(request(project, "image.stoppable"));
    const stoppable = await reported.promise;
    expect(m.progress.of(project)).toEqual({ [stoppable]: at("b", 2) });
    await m.runner.cancel(project, stoppable, userOrigin());
    expect((await stopping).record?.status).toBe("cancelled");
    expect(m.progress.of(project)).toEqual({});

    const broken = await m.runner.run(request(project, "image.broken"));
    expect(broken.record?.status).toBe("failed");
    expect(m.progress.of(project)).toEqual({});
    await pastInterval();
    expect(eventsAfterEnd(m, stoppable)).not.toContain("progress");
    expect(eventsAfterEnd(m, defined(broken.record).id)).not.toContain("progress");
  });

  it("does nothing for a read-only operation, after the record ended, or for a malformed value", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const kept: { progress: OperationContext["progress"] | null } = { progress: null };
    m.runner.registerOperation(
      operation(
        "image.peek",
        (context) => {
          context.progress(at("a", 1));
          return Promise.resolve({ outputs: [], report: { read: true } });
        },
        { readOnly: true },
      ),
    );
    m.runner.registerOperation(
      operation("image.odd", (context) => {
        kept.progress = (value) => {
          context.progress(value);
        };
        // A value without its fields is dropped, not thrown into the operation.
        context.progress(standIn<RecordProgress>({ label: "odd" }));
        return Promise.resolve({ outputs: [] });
      }),
    );
    const read = await m.runner.run(request(project, "image.peek"));
    expect(read.report).toEqual({ read: true });
    const odd = await m.runner.run(request(project, "image.odd"));
    expect(odd.record?.status).toBe("done");
    expect(() => {
      defined(kept.progress)(at("late", 1));
    }).not.toThrow();
    await pastInterval();
    expect(progressEvents(m)).toEqual([]);
    expect(m.progress.of(project)).toEqual({});
  });
});
