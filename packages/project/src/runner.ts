/**
 * The operation runner: the operation registry and the single change path of operations. `run` checks a request,
 * writes its pending record after the project's current position, then executes the operation now or hands the record to the
 * scheduler.
 *
 * Lock scope: the runner holds the project lock (from the record store) while it checks and appends a record and
 * while it writes each update line. It releases the lock while `execute` runs, so a long generation does not block other
 * edits, and an operation's `execute` may itself call `csProject.run`.
 *
 * Resumable operations: a `resumable` operation's execution keeps a checkpoint file beside its record (the
 * `checkpoints` module), which the runner removes once the record ends. At service start ({@link Runner.recover}) a
 * `running` record with a readable checkpoint is not ended but waits; once its operation is registered the runner
 * executes it again on the same record with that checkpoint, and one whose operation does not come within the grace
 * period ends `cancelled` as any other unfinished record does.
 *
 * Calls: the record store (lock, head, append, update, records), the reducer
 * registry (state at a record's parent, the reference assets of a version), the scheduler (`enqueue`, `occupy`), the
 * asset store, the checkpoint files, and record progress (`report` from an operation's `context.progress`, `open`,
 * `drop`). Called by the service and by the scheduler (`execute`).
 *
 * @module @cs/project/runner
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brandString } from "@deepseek-ai/dsh-brand";
import { validateArgs } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import {
  checkpointDir,
  checkpointFile,
  readCheckpoint,
  removeCheckpoint,
  sweepCheckpoints,
  writeCheckpoint,
} from "./checkpoints.ts";
import { discardedSteps } from "./history.ts";
import type { OperationSpec, ResourceKeyCall } from "./operation-types.ts";
import type { RecordProgresses } from "./progress.ts";
import type { ReducerRegistry } from "./reducers.ts";
import type { RecordLineInput, RecordStore } from "./record-store.ts";
import { isProposalRecord, PROPOSE_OPERATION } from "./proposals.ts";
import type { Scheduler } from "./scheduler.ts";
import { agentCallOf, OperationFailure, ProjectError } from "./shared.ts";
import type {
  AgentCall,
  AssetId,
  OperationCheck,
  OperationContext,
  ProjectId,
  ProjectInfo,
  ProjectRecord,
  ProjectState,
  RecordFailure,
  RecordId,
  RecordInput,
  RecordInputRef,
  RecordOrigin,
  RecordUpdate,
  RunRequest,
  RunResult,
} from "./types.ts";

/** What the runner needs from the asset store. */
export interface RunnerAssets {
  /**
   * @param asset - an asset ID.
   * @returns whether the asset store holds it.
   */
  has(asset: AssetId): boolean;
  /**
   * Import a file or bytes into the asset store, in the project's folder.
   * @param project - the project whose folder receives the bytes.
   * @param source - the bytes, or a file path to copy.
   * @param meta - the media type, the display name, the duration for audio and video, and the pixel size when known.
   * @param createdBy - the record that created the asset; null for a read-only operation.
   * @returns the asset's ID.
   */
  importAsset(
    project: ProjectId,
    source: Parameters<OperationContext["importAsset"]>[0],
    meta: Parameters<OperationContext["importAsset"]>[1],
    createdBy: RecordId | null,
  ): AssetId;
}

/** The failure of a record whose step a later write discarded before it finished. */
const DISCARDED: RecordFailure = {
  code: "discarded",
  message: "A new step after an undo discarded this step before it finished.",
};

/** The failure of a record that an earlier process left unfinished and that is not executed again. */
const RESTARTED: RecordFailure = {
  code: "stopped",
  message: "The server stopped before the call finished.",
};

/** How long a record that waits to be resumed waits for its operation by default, in milliseconds. */
export const RESUME_GRACE_MS = 120_000;

/**
 * The checkpoint files of the records that a runner of this process executes with a checkpoint, by path. It is
 * shared by every runner of the process: a service reloaded in the same process does not abort what the earlier
 * instance executes, and the new instance's {@link Runner.recover} must not execute such a record a second time.
 */
const EXECUTING_HERE = new Set<string>();

/** The modules and services the runner calls. */
export interface RunnerDeps {
  store: RecordStore;
  reducers: ReducerRegistry;
  assets: RunnerAssets;
  scheduler: Scheduler;
  /** Where an executing operation's `context.progress` goes. */
  progress: Pick<RecordProgresses, "report" | "drop" | "open">;
  /** Logs what the runner cannot do but goes on without, such as a checkpoint that could not be written. */
  warn?: (message: string) => void;
  /**
   * How long after {@link Runner.recover} a record waits for its operation to be registered before it ends
   * `cancelled`; {@link RESUME_GRACE_MS} when omitted.
   */
  resumeGraceMs?: number;
}

/** A record that an earlier process left running with a checkpoint, waiting for its operation to be registered. */
interface AwaitingRecord {
  project: ProjectId;
  record: RecordId;
  /** The record's operation name. */
  operation: string;
  /** The record's `operation_version`. */
  version: string | null;
  /** The checkpoint the earlier process saved. */
  checkpoint: JsonValue;
  /** The checkpoint file. */
  file: string;
}

/**
 * @param spec - an operation.
 * @returns whether its records keep checkpoints and can be resumed.
 */
function isResumable(spec: OperationSpec): boolean {
  return spec.resumable === true && spec.readOnly !== true;
}

/**
 * JSON with object keys sorted at every level, so that two equal params objects give the same text.
 * @param value - a JSON value.
 * @returns its canonical text.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The `resolved_asset` values of a record's inputs by role, as one text, for comparing two calls. The roles are in
 * sorted order, so the order in which a call names its roles does not matter; the assets of one role keep the order
 * the call gave them. Two calls that give the same assets to different roles, or to one role in another order, are
 * different calls: an operation's inputs are not interchangeable.
 * @param inputs - the record's inputs.
 * @returns the canonical text.
 */
function resolvedAssetsKey(inputs: RecordInput[]): string {
  const byRole: Record<string, string[]> = {};
  for (const input of inputs) {
    const entry =
      input.resolved_asset !== null
        ? input.resolved_asset
        : "record" in input.ref
          ? "null"
          : `ref:${canonicalJson(input.ref)}`;
    (byRole[input.role] ??= []).push(entry);
  }
  return canonicalJson(byRole);
}

/**
 * Append derived input references after explicit request inputs without duplicating `(role, ref)` pairs.
 * @param explicit - inputs given on the run request.
 * @param derived - inputs computed by `OperationSpec.deriveInputs`.
 * @returns merged input references in order.
 */
function mergeRequestInputs(
  explicit: RunRequest["inputs"],
  derived: ReadonlyArray<{ role: string; ref: RecordInputRef }>,
): RunRequest["inputs"] {
  if (derived.length === 0) return explicit;
  const merged = [...explicit];
  const seen = new Set(explicit.map((input) => `${input.role}:${canonicalJson(input.ref)}`));
  for (const input of derived) {
    const key = `${input.role}:${canonicalJson(input.ref)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(input);
  }
  return merged;
}

/**
 * @param error - what a call threw.
 * @returns its message.
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Safely compute an operation's dynamic `gpu` slot key without throwing into `run` or `executeOperation`.
 * @param spec - the operation specification.
 * @param request - the call parameters and inputs.
 * @param state - the project state at the record's parent.
 * @param checkpoint - the saved checkpoint when resuming; null otherwise.
 * @param warn - logs a faulty `resourceKey` callback instead of stranding the record.
 */
function resolveResourceKey(
  spec: OperationSpec,
  request: ResourceKeyCall,
  state: ProjectState,
  checkpoint: unknown,
  warn: (message: string) => void,
): string | null {
  if (spec.resource !== "gpu" || spec.resourceKey === undefined) return null;
  try {
    const key = spec.resourceKey(request, state, checkpoint);
    return typeof key === "string" && key !== "" ? key : null;
  } catch (error: unknown) {
    warn(`resourceKey of ${spec.name} failed: ${messageOf(error)}`);
    return null;
  }
}

/**
 * The origin fields a record copies from a run request: the six fields, and `parent_session` when the request has one.
 * @param request - the run request.
 * @returns the origin.
 */
function originOf(request: RunRequest): RecordOrigin {
  return {
    actor: request.actor,
    surface: request.surface,
    session: request.session,
    ...(request.parent_session === undefined ? {} : { parent_session: request.parent_session }),
    turn: request.turn,
    tool_call: request.tool_call,
    intent: request.intent,
  };
}

/** The failure of a record the user stopped with `cancel`. */
const STOPPED_BY_USER: RecordFailure = { code: "stopped", message: "Stopped by the user." };

/** The abort reason of an execution that `cancel` stopped. */
const USER_STOP = "user_stop";

/**
 * Refuse an agent's request for an operation whose agent call is `propose` or `none`, before anything is written; the
 * agent tools never send one, and this keeps the rule for every other caller too.
 * @param spec - the operation.
 * @param request - the call.
 * @param state - the project's current state, which decides an `agent` function; null before the state is read, when
 *   only a fixed `agent` is checked.
 */
function refuseAgent(spec: OperationSpec, request: RunRequest, state: ProjectState | null): void {
  if (request.actor !== "agent") return;
  let agent: AgentCall;
  if (state !== null) agent = agentCallOf(spec, state);
  else if (typeof spec.agent === "function") return;
  else agent = spec.agent ?? "run";
  if (agent === "run") return;
  throw new ProjectError(
    "agent_not_allowed",
    agent === "propose"
      ? `An agent cannot run ${spec.name}; it proposes the call and the user decides.`
      : `An agent cannot call ${spec.name}; only the user runs it.`,
  );
}

/**
 * The records a call waits for when it is scheduled.
 * @param spec - the operation.
 * @param request - the call.
 * @returns the request's `after`; `[]` for a `background` operation's request without one; undefined for a call that
 *   runs at once.
 */
function scheduledAfter(spec: OperationSpec, request: RunRequest): RecordId[] | undefined {
  return request.after ?? (spec.background === true ? [] : undefined);
}

/**
 * @param before - what to wait for; it never rejects.
 * @param signal - the run request's signal.
 * @returns once `before` has settled, or at once when the signal is or becomes aborted.
 */
async function waitUnlessStopped(before: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (signal === undefined) {
    await before;
    return;
  }
  if (signal.aborted) return;
  const stopped = Promise.withResolvers<undefined>();
  const onAbort = (): void => {
    stopped.resolve(undefined);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    await Promise.race([before, stopped.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** One immediate run's place in its project's line of executions (`Runner.takeTurn`). */
interface Turn {
  /** Settles when every immediate run before this one in the project has ended. */
  before: Promise<void>;
  /** Settles when {@link wake} is called. */
  woken: Promise<void>;
  /** Stops the wait for `before`: the record was stopped or discarded, and its execution only has to end it. */
  wake: () => void;
  /** Lets the next one start. */
  end: () => void;
}

/** The operation registry and the change path. */
export class Runner {
  private readonly operations = new Map<string, OperationSpec>();
  private readonly components = new Set<string>();
  /** The abort controller of every executing record, so a write that discards the record's step can stop it. */
  private readonly executing = new Map<RecordId, AbortController>();
  /** The project of each executing record, for {@link forgetProject}. */
  private readonly executingIn = new Map<RecordId, ProjectId>();
  /** Records a write discarded before they started executing; `execute` ends them at once. */
  private readonly discarded = new Set<RecordId>();
  /**
   * The end of each project's line of immediate executions: it settles when the last immediate run of the project
   * that took a turn has ended (see {@link takeTurn}).
   */
  private readonly turns = new Map<ProjectId, Promise<void>>();
  /** The waker of each immediate run that waits for its turn, by its record. */
  private readonly waiting = new Map<RecordId, () => void>();
  /** The projects that are being removed: they take no new call ({@link close}). */
  private readonly closing = new Set<ProjectId>();
  /**
   * Records `cancel` stopped while they were neither queued nor executing; `execute` ends them at once. `cancel`
   * removes its entry once the record has finished, in case another path ended it.
   */
  private readonly stopped = new Set<RecordId>();
  /**
   * Records that an earlier process left running with a checkpoint, waiting for their operation ({@link recover}).
   * A record leaves this map, under its project lock or with no `await` before its execution starts, exactly when
   * it starts executing again or is ended: at every moment a resumed record is here or in {@link executing}.
   */
  private readonly awaiting = new Map<RecordId, AwaitingRecord>();
  /**
   * The checkpoint file of each executing record of a resumable operation, remembered when the execution starts, so
   * that it can be written and removed after the project's folder was unregistered too.
   */
  private readonly checkpointFiles = new Map<RecordId, string>();
  /** Ends the awaiting records whose operation did not come in time; null while none waits. */
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  /** Set by {@link dispose}: nothing waits or resumes from here on. */
  private disposed = false;

  private readonly deps: RunnerDeps;

  /**
   * @param deps - the modules and services the runner calls.
   */
  constructor(deps: RunnerDeps) {
    this.deps = deps;
  }

  /**
   * Register a component key, which a plugin's operations then name in `component`. Refused with `component_exists`
   * when the key is registered.
   * @param key - the component key, such as `asset`.
   * @returns a function that removes the key (only if it is still registered).
   */
  registerComponent(key: string): () => void {
    if (this.components.has(key))
      throw new ProjectError("component_exists", `Component ${key} is already registered.`);
    this.components.add(key);
    return () => {
      this.components.delete(key);
    };
  }

  /** @returns whether the component key is registered. */
  hasComponent(key: string): boolean {
    return this.components.has(key);
  }

  /**
   * Register an operation. Refused with `operation_exists` when the name is registered, and with `invalid_params` when
   * `component` is not a registered component key, when `name` does not start with `<component>.`, when a `readOnly`
   * operation has `agent: 'propose'` or an `agent` function (a read changes nothing to propose), or when a `readOnly`
   * or `outsideHistory` operation is `background` (a read writes no record to schedule, and a setting takes effect at
   * once). The records of the operation that wait to be resumed ({@link recover}) are then resumed in a later task.
   * @param spec - the operation.
   * @returns a function that removes the registration (only if it is still this spec).
   */
  registerOperation(spec: OperationSpec): () => void {
    if (this.operations.has(spec.name))
      throw new ProjectError("operation_exists", `Operation ${spec.name} is already registered.`);
    if (!this.components.has(spec.component)) {
      throw new ProjectError(
        "invalid_params",
        `Operation ${spec.name} names the component '${spec.component}', which no plugin registered.`,
      );
    }
    if (!spec.name.startsWith(`${spec.component}.`)) {
      throw new ProjectError(
        "invalid_params",
        `Operation ${spec.name} does not start with its component key '${spec.component}.'.`,
      );
    }
    if (spec.readOnly === true && (spec.agent === "propose" || typeof spec.agent === "function")) {
      throw new ProjectError(
        "invalid_params",
        `Operation ${spec.name} is a read, so an agent's call has nothing to propose.`,
      );
    }
    if (spec.background === true && (spec.readOnly === true || spec.outsideHistory === true)) {
      throw new ProjectError(
        "invalid_params",
        spec.readOnly === true
          ? `Operation ${spec.name} is a read, which writes no record to schedule in the background.`
          : `Operation ${spec.name} is a setting outside the history, which takes effect at once, not in the background.`,
      );
    }
    if (spec.readOnly === true && spec.pipelineStage !== undefined) {
      throw new ProjectError(
        "invalid_params",
        `Operation ${spec.name} is a read, which no call guard sees, so it has no pipeline stage.`,
      );
    }
    this.operations.set(spec.name, spec);
    this.scheduleResume(spec.name);
    return () => {
      if (this.operations.get(spec.name) === spec) this.operations.delete(spec.name);
    };
  }

  /** @returns every registered operation, in registration order. */
  listOperations(): OperationSpec[] {
    return [...this.operations.values()];
  }

  /**
   * @param record - a record.
   * @returns whether the record is written outside the history: its operation is registered with `outsideHistory`,
   *   or it is a proposal record (`proj.propose`, `proj.proposal_decide`).
   */
  isOutsideHistory(record: ProjectRecord): boolean {
    if (isProposalRecord(record)) return true;
    return (
      record.operation !== null && this.operations.get(record.operation)?.outsideHistory === true
    );
  }

  /**
   * Run one operation call. The steps are listed in `CONTRACTS.md` ("Runner: run"). Rejects with `ProjectError` only
   * before a record exists (unknown operation, an agent's call that is `propose` or `none` in the current state,
   * invalid params or inputs, input not ready, unknown project), or with the error of the operation's `precondition`.
   * Once the record is written, resolves with it in its final status (`done`, `failed`, `cancelled`), or `pending` for
   * a scheduled run: a request with `after`, or any request of a `background` operation.
   * @param request - the call.
   * @returns the record, its outputs and report.
   */
  async run(request: RunRequest): Promise<RunResult> {
    const { store, reducers, scheduler } = this.deps;
    const spec = this.operations.get(request.operation);
    if (spec === undefined)
      throw new ProjectError(
        "unknown_operation",
        `Operation ${request.operation} is not registered.`,
      );
    refuseAgent(spec, request, null);
    store.getProject(request.project);
    this.refuseClosing(request.project);

    if (spec.readOnly === true) return await this.runRead(spec, request);

    // A background operation is always scheduled, as if the request had named `after: []`.
    const after = scheduledAfter(spec, request);
    const turns: Turn[] = [];
    const pending = await store.lock(request.project, async () => {
      // The call is refused before the append, so that a refused call writes nothing; the state at the head is the
      // state at the new record's parent, and the lock keeps it current, so an `agent` function decides on the state
      // the record follows.
      const state = reducers.getState(request.project);
      refuseAgent(spec, request, state);
      const inputs = await this.refuse(spec, request, state, after !== undefined);
      // A removal that began while this call waited for the lock or was being checked: nothing is written.
      this.refuseClosing(request.project);
      // The operation names the records it replaces itself; the caller may name more.
      const supersedes = [
        ...new Set([
          ...(request.supersedes ?? []),
          ...(spec.supersedes?.(request.params, state) ?? []),
        ]),
      ];
      const origin = originOf(request);
      const line: RecordLineInput = {
        parents: [this.headOf(request.project)],
        kind: "operation",
        component: spec.component,
        operation: spec.name,
        operation_version: spec.version,
        ...origin,
        params: request.params,
        inputs,
        outputs: [],
        based_on: request.based_on ?? spec.basedOn?.(request.params, state) ?? null,
        supersedes,
        deterministic: spec.deterministic,
        status: "pending",
        ...(request.started_by === undefined ? {} : { started_by: request.started_by }),
      };
      const appended =
        spec.outsideHistory === true
          ? store.appendOutsideHistory(request.project, line)
          : this.appendStep(request.project, line);
      // Queued under the lock, so that a `cancel` of the record always finds it queued, executing or started.
      if (after !== undefined) {
        const resourceKey = resolveResourceKey(spec, request, state, null, (message) => {
          this.warn(message);
        });
        scheduler.enqueue(
          request.project,
          appended.id,
          spec.resource,
          after,
          spec.pendingInputRoles ?? [],
          resourceKey,
        );
      } else {
        // Taken under the lock, so the turns of a project are in the order of its records, and a `cancel` or a
        // discarding write that marks the record always finds its waker.
        const turn = this.takeTurn(request.project);
        turns.push(turn);
        this.waiting.set(appended.id, turn.wake);
      }
      return appended;
    });

    const [turn] = turns;
    if (after !== undefined || turn === undefined) {
      return { record: pending, outputs: [], report: null };
    }
    // An immediate run executes after every immediate run before it in its project has ended, so its `execute` reads
    // a state that holds what they wrote. Its checks ran before the append and may have seen less: an operation
    // whose result depends on the state computes it again in `execute`. A call whose turn is stopped while it waits
    // does not wait on: `execute` ends it `cancelled` without starting the operation. Neither does a record that the
    // user's `cancel` stopped or that a write discarded: `execute` ends those at once too.
    try {
      await waitUnlessStopped(Promise.race([turn.before, turn.woken]), request.signal);
      this.waiting.delete(pending.id);
      const final = await this.execute(request.project, pending.id, request.signal);
      return { record: final, outputs: final.outputs, report: final.report ?? null };
    } finally {
      this.waiting.delete(pending.id);
      turn.end();
    }
  }

  /**
   * @param project - a project.
   * @throws ProjectError `unknown_project` while the project is being removed.
   */
  private refuseClosing(project: ProjectId): void {
    if (this.closing.has(project))
      throw new ProjectError("unknown_project", `Project ${project} is being removed.`);
  }

  /**
   * Begin the removal of a project: from now on `run` refuses its calls (read-only ones too) with `unknown_project`,
   * and the returned promise settles once the immediate runs that were already recorded have ended, so what they
   * changed outside the project (a schedule they made) is in the state the removal's listeners read. A run that
   * does not end is not waited for longer than `waitMs`; scheduled records are not waited for (the removal forgets
   * and aborts them). {@link reopen} ends it.
   * @param project - the project.
   * @param waitMs - the longest wait for the immediate runs.
   */
  async close(project: ProjectId, waitMs: number): Promise<void> {
    this.closing.add(project);
    // A call that holds the lock now has passed the check; it has taken its turn when the lock is ours.
    await this.deps.store.lock(project, () => undefined);
    const line = this.turns.get(project);
    if (line === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
    });
    try {
      await Promise.race([line, waited]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * End what {@link close} began: after the removal (the project is gone, and so are its calls), or when it failed.
   * @param project - the project.
   */
  reopen(project: ProjectId): void {
    this.closing.delete(project);
  }

  /**
   * Take the next turn in a project's line of executions. An immediate run takes it under the project lock, having
   * just appended its record, so those turns follow record order; a scheduled record of a quick operation
   * ({@link executeScheduled}) takes it when the scheduler starts it.
   * @param project - the project.
   * @returns the turn: `before` settles when every earlier immediate run of the project has ended (it never
   *   rejects); the caller calls `end` once its own has.
   */
  private takeTurn(project: ProjectId): Turn {
    const before = this.turns.get(project) ?? Promise.resolve();
    const mine = Promise.withResolvers<undefined>();
    // A stopped call ends its own turn before the ones ahead of it have ended; the next one still waits for those.
    // So the line is forgotten only once it has really ended (and no newer turn has joined it): a call that comes
    // after a stopped last one must not find the line empty while an earlier operation still runs.
    const ended: Promise<void> = Promise.all([before, mine.promise]).then(() => {
      if (this.turns.get(project) === ended) this.turns.delete(project);
      return undefined;
    });
    this.turns.set(project, ended);
    const woken = Promise.withResolvers<undefined>();
    return {
      before,
      woken: woken.promise.then(() => undefined),
      wake: () => {
        woken.resolve(undefined);
      },
      end: () => {
        mine.resolve(undefined);
      },
    };
  }

  /**
   * Execute a record the scheduler started. Long work runs beside everything else: a `background` operation, and
   * one that holds a `cpu` or `gpu` place (the scheduler limits those itself). Any other scheduled record (a quick
   * operation called with `after`) first takes a turn in its project's line of executions, like an immediate run,
   * from the moment the scheduler starts it: its `execute` too reads what the runs before it wrote, and two such
   * calls of one project never compute on the same state.
   * @param project - the project.
   * @param record - a `pending` record that left the scheduler's queue.
   * @returns the record in its final status.
   */
  async executeScheduled(project: ProjectId, record: RecordId): Promise<ProjectRecord> {
    const operation = this.deps.store.getRecord(project, record).operation;
    const spec = operation === null ? undefined : this.operations.get(operation);
    if (spec === undefined || spec.background === true || spec.resource !== "none")
      return await this.execute(project, record);
    const turn = this.takeTurn(project);
    this.waiting.set(record, turn.wake);
    try {
      // A `cancel` or a discarding write wakes it; `execute` then ends the record at once.
      await Promise.race([turn.before, turn.woken]);
      this.waiting.delete(record);
      return await this.execute(project, record);
    } finally {
      this.waiting.delete(record);
      turn.end();
    }
  }

  /**
   * Execute a pending record: reuse the outputs of an identical deterministic record, or update it to `running`, call
   * the operation's `execute`, and write the final update. Used by `run` and by the scheduler. Never rejects for the
   * operation's own failure.
   * @param project - the project.
   * @param record - a `pending` record.
   * @param signal - the run request's signal; scheduled records run without one.
   * @returns the record in its final status.
   */
  async execute(
    project: ProjectId,
    record: RecordId,
    signal?: AbortSignal,
  ): Promise<ProjectRecord> {
    const { store } = this.deps;
    if (this.discarded.delete(record))
      return await this.finish(project, record, "cancelled", DISCARDED);
    if (this.stopped.delete(record))
      return await this.finish(project, record, "cancelled", STOPPED_BY_USER);
    const pending = store.getRecord(project, record);
    const spec = pending.operation === null ? undefined : this.operations.get(pending.operation);
    if (spec === undefined) {
      return await this.finish(project, record, "failed", {
        code: "operation_failed",
        message: `Operation ${String(pending.operation)} is not registered.`,
      });
    }
    // A request that was stopped before its operation started (while it waited for its turn, or earlier) starts
    // nothing: an operation that never looks at its signal would otherwise run to the end.
    if (signal?.aborted === true) {
      return await this.finish(project, record, "cancelled", {
        code: "stopped",
        message: `The turn was stopped before ${spec.name} started.`,
      });
    }
    // A pending input role may name a generation that is still running or failed: the operation handles the null asset.
    // A version reference without assets (`resolved_asset: null`, not a `{record, output}` ref) also arrives resolved.
    const pendingRoles = new Set(spec.pendingInputRoles ?? []);
    const unresolved = pending.inputs.find(
      (input) =>
        "record" in input.ref && input.resolved_asset === null && !pendingRoles.has(input.role),
    );
    if (unresolved !== undefined) {
      return await this.finish(project, record, "failed", {
        code: "input_failed",
        message: `Input '${unresolved.role}' has no asset: the record it names did not finish done.`,
      });
    }
    const reused = spec.deterministic ? this.reusableOutputs(project, pending) : null;
    if (reused !== null) {
      return await this.update(project, {
        update: record,
        status: "done",
        finished_at: new Date().toISOString(),
        outputs: reused,
        cost: { wall_seconds: 0, reused: true },
      });
    }
    return await this.executeOperation(project, pending, spec, null, signal);
  }

  /**
   * Call a record's operation and write its final update: the part of {@link execute} after the checks, shared with
   * the execution of a resumed record ({@link resumeAwaiting}). A first execution updates the record to `running`; a
   * resumed one is `running` already, so it writes no such update, opens the record in record progress, and holds its
   * resource class in the scheduler until it ends. Its `context.checkpoint` is the checkpoint it resumes from.
   * Everything up to the first `await` runs at once, so a resumed record is in {@link executing} as soon as it has
   * left {@link awaiting}.
   * @param project - the project.
   * @param pending - the record: `pending` on a first execution, `running` for a resumed one.
   * @param spec - its operation.
   * @param resumed - the checkpoint and its file, for a resumed record; null for a first execution.
   * @param signal - the run request's signal; scheduled and resumed records run without one.
   * @returns the record in its final status.
   */
  private async executeOperation(
    project: ProjectId,
    pending: ProjectRecord,
    spec: OperationSpec,
    resumed: { checkpoint: JsonValue; file: string } | null,
    signal?: AbortSignal,
  ): Promise<ProjectRecord> {
    const { reducers, assets } = this.deps;
    const record = pending.id;
    // The run request's signal stops the call ('stopped'); a write that discards the step aborts it too ('discarded'),
    // and so does the user's `cancel` (USER_STOP).
    const controller = new AbortController();
    const stop = (): void => {
      controller.abort("stopped");
    };
    // The signal is not aborted yet: a request that was is ended above, and nothing was awaited since.
    signal?.addEventListener("abort", stop, { once: true });
    this.executing.set(record, controller);
    this.executingIn.set(record, project);
    const file = resumed?.file ?? (isResumable(spec) ? this.checkpointPath(project, record) : null);
    if (file !== null) {
      this.checkpointFiles.set(record, file);
      EXECUTING_HERE.add(file);
    }
    let running: ProjectRecord = pending;
    let release: (() => void) | null = null;
    let scratchDir: string | null = null;
    // Set when the record is left `running` with its checkpoint for the next start (see the catch below).
    let left = false;
    try {
      let state: ProjectState;
      if (resumed === null) {
        running = await this.update(project, {
          update: record,
          status: "running",
          started_at: new Date().toISOString(),
        });
        // `parents[0]` always exists: an operation record follows at least the project's `proj.create` record.
        state = reducers.stateAt(project, running.parents[0] ?? running.id);
      } else {
        running = pending;
        state = reducers.stateAt(project, running.parents[0] ?? running.id);
        const resourceKey = resolveResourceKey(
          spec,
          running,
          state,
          resumed.checkpoint,
          (message) => {
            this.warn(message);
          },
        );
        release = this.deps.scheduler.occupy(project, record, spec.resource, resourceKey);
        this.deps.progress.open(project, record);
      }
      scratchDir = await mkdtemp(join(tmpdir(), "cs-operation-"));
      // A user's stop that came before the operation started ends the record without starting it.
      if (controller.signal.reason === USER_STOP)
        return await this.finish(project, record, "cancelled", STOPPED_BY_USER);
      const started = performance.now();
      const result = await spec.execute({
        project,
        record: running,
        params: running.params,
        inputs: running.inputs,
        state,
        scratchDir,
        signal: controller.signal,
        importAsset: (source, meta) => assets.importAsset(project, source, meta, record),
        progress: (value) => {
          // A progress report never fails the operation that makes it.
          try {
            this.deps.progress.report(project, record, value);
          } catch {
            // The value was malformed or a subscriber failed; the operation goes on.
          }
        },
        checkpoint: resumed?.checkpoint ?? null,
        saveCheckpoint: (value) => {
          this.saveCheckpoint(record, value);
        },
      });
      const wallSeconds = Math.round(performance.now() - started) / 1000;
      return await this.update(project, {
        update: record,
        status: "done",
        finished_at: new Date().toISOString(),
        outputs: result.outputs,
        cost: { wall_seconds: wallSeconds, reused: false },
        ...(result.report === undefined ? {} : { report: result.report }),
      });
    } catch (error: unknown) {
      if (controller.signal.reason === "discarded")
        return await this.finish(project, record, "cancelled", DISCARDED);
      if (controller.signal.reason === USER_STOP)
        return await this.finish(project, record, "cancelled", STOPPED_BY_USER);
      if (controller.signal.aborted) {
        return await this.finish(project, record, "cancelled", {
          code: "stopped",
          message: `The turn was stopped while ${spec.name} ran: ${messageOf(error)}`,
        });
      }
      // The service is going away and nobody stopped this execution: what failed is most likely something the
      // shutdown took from under it (a service, a connection), not the work, which goes on where it runs. The record
      // stays `running` with its checkpoint, and the next start resumes it.
      if (this.disposed && file !== null && readCheckpoint(file) !== null) {
        left = true;
        this.warn(
          `record ${record} failed while the service stopped and waits for the next start: ${messageOf(error)}`,
        );
        return running;
      }
      return await this.finish(project, record, "failed", {
        code: error instanceof OperationFailure ? error.code : "operation_failed",
        message: messageOf(error),
      });
    } finally {
      this.executing.delete(record);
      this.executingIn.delete(record);
      // The final update dropped the progress already; this ends it too when that update could not be written.
      this.deps.progress.drop(project, record);
      // The same for the checkpoint: the execution has ended, so nothing resumes from it (for a removed project
      // too, whose record can no longer be ended). A record left for the next start keeps its file.
      if (left) this.checkpointFiles.delete(record);
      else this.dropCheckpoint(record);
      if (file !== null) EXECUTING_HERE.delete(file);
      release?.();
      signal?.removeEventListener("abort", stop);
      if (scratchDir !== null) await rm(scratchDir, { recursive: true, force: true });
    }
  }

  /**
   * @param project - the project.
   * @param record - a record of it.
   * @returns the record's checkpoint file; null, with a warning, when the project's folder cannot be read.
   */
  private checkpointPath(project: ProjectId, record: RecordId): string | null {
    try {
      return checkpointFile(this.deps.store.getProject(project).path, record);
    } catch (error: unknown) {
      this.warn(`record ${record} keeps no checkpoint: ${messageOf(error)}`);
      return null;
    }
  }

  /**
   * Save an executing record's checkpoint ({@link OperationContext.saveCheckpoint}). Does nothing for a record that
   * keeps none (an operation that is not resumable) and once the record has ended; a failed write is logged.
   * @param record - the record.
   * @param value - the checkpoint.
   */
  private saveCheckpoint(record: RecordId, value: JsonValue): void {
    const file = this.checkpointFiles.get(record);
    if (file === undefined) return;
    try {
      writeCheckpoint(file, value);
    } catch (error: unknown) {
      this.warn(`could not save the checkpoint of record ${record}: ${messageOf(error)}`);
    }
  }

  /**
   * Remove an executing record's checkpoint file, once the record has ended; a record that keeps none is skipped.
   * @param record - the record.
   */
  private dropCheckpoint(record: RecordId): void {
    const file = this.checkpointFiles.get(record);
    if (file === undefined) return;
    this.checkpointFiles.delete(record);
    this.removeCheckpointFile(file);
  }

  /**
   * Remove a checkpoint file; a failure is logged.
   * @param file - the file.
   */
  private removeCheckpointFile(file: string): void {
    try {
      removeCheckpoint(file);
    } catch (error: unknown) {
      this.warn(`could not remove the checkpoint ${file}: ${messageOf(error)}`);
    }
  }

  /** @param message - what the runner could not do. */
  private warn(message: string): void {
    this.deps.warn?.(message);
  }

  /**
   * Propose one call instead of running it: check it as `run` would check it before writing (operation, params, input
   * roles, the records `after` names, inputs, `precondition`) against the current state, then append a `proj.propose`
   * record outside the history. A pending proposal of the same session with the same operation, params and inputs is
   * returned instead of a new one. Takes the project lock.
   * @param request - the call; its origin becomes the proposal record's origin.
   * @returns the `proj.propose` record. Rejects with the refusals of `run`, and with `invalid_params` for a read.
   */
  async propose(request: RunRequest): Promise<ProjectRecord> {
    const { store, reducers } = this.deps;
    const spec = this.operations.get(request.operation);
    if (spec === undefined)
      throw new ProjectError(
        "unknown_operation",
        `Operation ${request.operation} is not registered.`,
      );
    store.getProject(request.project);
    if (spec.readOnly === true) {
      throw new ProjectError(
        "invalid_params",
        `Operation ${spec.name} is a read; it writes nothing, so there is nothing to propose.`,
      );
    }
    return await store.lock(request.project, async () => {
      const state = reducers.getState(request.project);
      const scheduled = scheduledAfter(spec, request) !== undefined;
      await this.refuse(spec, request, state, scheduled);
      let params = request.params;
      if (spec.proposed !== undefined) {
        // What the operation adds is what an accepted proposal runs with, so it passes the same checks.
        params = spec.proposed(request.params, state, request.inputs);
        await this.refuse(spec, { ...request, params }, state, scheduled);
      }
      const inputs = request.inputs.map(({ role, ref }) => ({ role, ref }));
      const paramsKey = canonicalJson(params);
      const inputsKey = canonicalJson(inputs);
      // What the accepted call would replace is part of the call: a proposal that names other records is another one.
      const linksKey = canonicalJson({
        based_on: request.based_on ?? null,
        supersedes: request.supersedes ?? [],
      });
      const same = Object.values(state.components.proj.proposals).find(
        (proposal) =>
          proposal.status === "pending" &&
          proposal.session === request.session &&
          proposal.operation === spec.name &&
          canonicalJson(proposal.params) === paramsKey &&
          canonicalJson(proposal.inputs) === inputsKey &&
          canonicalJson({ based_on: proposal.based_on, supersedes: proposal.supersedes }) ===
            linksKey,
      );
      if (same !== undefined) return store.getRecord(request.project, same.id);
      return store.appendOutsideHistory(request.project, {
        parents: [this.headOf(request.project)],
        kind: "operation",
        component: "proj",
        operation: PROPOSE_OPERATION,
        operation_version: "1",
        ...originOf(request),
        params: {
          operation: spec.name,
          operation_version: spec.version,
          params,
          inputs,
          based_on: request.based_on ?? null,
          supersedes: request.supersedes ?? [],
        },
        inputs: [],
        outputs: [],
        based_on: null,
        supersedes: [],
        deterministic: true,
        status: "done",
      });
    });
  }

  /**
   * Accept a stale record's result: append `proj.stale_accept` with `params {record}` after the head. Takes the project
   * lock.
   * @param project - the project.
   * @param record - a record that is stale in the current state.
   * @param origin - who accepts it.
   * @returns the `proj.stale_accept` record.
   */
  acceptStale(project: ProjectId, record: RecordId, origin: RecordOrigin): Promise<ProjectRecord> {
    const { store } = this.deps;
    return store.lock(project, () => {
      store.getRecord(project, record);
      return this.appendStep(project, {
        parents: [this.headOf(project)],
        kind: "operation",
        component: "proj",
        operation: "proj.stale_accept",
        operation_version: "1",
        ...origin,
        params: { record },
        inputs: [],
        outputs: [],
        based_on: null,
        supersedes: [],
        deterministic: true,
        status: "done",
      });
    });
  }

  /**
   * Stop a record that has not finished; the rules are in `CONTRACTS.md` ("Runner: cancel"). Under the project lock: a
   * finished record is returned as it is; a queued record, and a record that waits to be resumed ({@link recover}),
   * is updated to `cancelled` at once (a queued one leaves the queue); an executing record's signal is aborted; a
   * pending record that is neither (between its append and the start of its execution) is marked, and its execution
   * ends it as soon as it starts. Every stopped record ends `cancelled` with
   * `error {code: 'stopped', message: 'Stopped by the user.'}`, unless the operation finished first. Writes no record of
   * its own and moves no history position.
   * @param project - the project.
   * @param record - the record.
   * @param origin - who stops it; only the user does.
   * @returns the record in its final status; for an aborted execution, once the operation has returned (without the
   *   lock held meanwhile). Throws `agent_not_allowed` for an agent's origin, `unknown_project`, `unknown_record`.
   */
  async cancel(project: ProjectId, record: RecordId, origin: RecordOrigin): Promise<ProjectRecord> {
    const { store, scheduler } = this.deps;
    if (origin.actor === "agent") {
      throw new ProjectError(
        "agent_not_allowed",
        `Only the user stops record ${record}; an agent's call ends when its turn is stopped.`,
      );
    }
    store.getProject(project);
    const ended = await store.lock(project, () => {
      const current = store.getRecord(project, record);
      if (current.status !== "pending" && current.status !== "running") return current;
      const waiting = this.awaiting.get(record);
      if (waiting !== undefined) return this.endAwaiting(waiting, STOPPED_BY_USER);
      const controller = this.executing.get(record);
      if (controller !== undefined) {
        controller.abort(USER_STOP);
        return null;
      }
      if (scheduler.cancel(project, record)) {
        return store.update(project, {
          update: record,
          status: "cancelled",
          finished_at: new Date().toISOString(),
          error: STOPPED_BY_USER,
        });
      }
      this.stopped.add(record);
      this.waiting.get(record)?.();
      return null;
    });
    if (ended !== null) return ended;
    try {
      await scheduler.wait(project, [record]);
    } finally {
      this.stopped.delete(record);
    }
    return store.getRecord(project, record);
  }

  /**
   * Abort the executing records of a project that was removed. Their final update cannot be written any more; the
   * abort only stops the work (a generation on a server) from going on for nothing. The project's records that wait
   * to be resumed end `cancelled` instead, and their checkpoint files are removed.
   * @param project - the removed project.
   */
  forgetProject(project: ProjectId): void {
    for (const [record, owner] of this.executingIn) {
      if (owner === project) this.executing.get(record)?.abort("stopped");
    }
    // The project's records that wait to be resumed never will be. They leave the map now, so that no resume starts
    // them. Their final update is queued on the lock before the removal's `store.forget`, so the store still holds
    // the project in memory and writes it; when it cannot, the checkpoint files go all the same, and a later start
    // that finds the folder a project again ends the records as any other the restart left.
    const waiting = [...this.awaiting.values()].filter((entry) => entry.project === project);
    for (const entry of waiting) this.awaiting.delete(entry.record);
    if (waiting.length === 0) return;
    void this.deps.store.lock(project, () => {
      for (const entry of waiting) this.endAwaitingOrWarn(entry);
    });
  }

  /**
   * At service start, end the records an earlier process left unfinished, except those that can be resumed. Under
   * each project's lock: a `running` record with a readable checkpoint file waits for its operation (unless a runner
   * of this process still executes it); every other `pending` or `running` record is updated to `cancelled` with
   * `error {code: 'stopped', message}`, so no record stays unfinished forever; and the checkpoint files of records
   * that do not wait are removed. Then the waiting records of operations already registered are resumed in a later
   * task, and the others wait at most the grace period ({@link RunnerDeps.resumeGraceMs}).
   */
  async recover(): Promise<void> {
    const { store } = this.deps;
    const results = await Promise.allSettled(
      store.listProjects().map((info) => this.recoverOne(info)),
    );
    this.scheduleAwaitingResume();
    const failure = results.find((result) => result.status === "rejected");
    if (failure !== undefined) throw failure.reason;
  }

  /**
   * Recover one newly adopted project's unfinished records and schedule resumption of any checkpointed ones.
   * @param project - the adopted project.
   */
  async recoverProject(project: ProjectId): Promise<void> {
    const info = this.deps.store.getProject(project);
    await this.recoverOne(info);
    this.scheduleAwaitingResume();
  }

  /** Inspect and recover one project's unfinished records under its store lock. */
  private recoverOne(info: ProjectInfo): Promise<void> {
    const { store } = this.deps;
    return store.lock(info.id, () => {
      if (this.disposed) return;
      for (const record of store.listRecords(info.id)) {
        if (record.status !== "pending" && record.status !== "running") continue;
        if (this.executing.has(record.id) || this.awaiting.has(record.id)) continue;
        const waiting = record.status === "running" ? this.waiter(info.path, record) : null;
        if (waiting !== null) {
          this.awaiting.set(record.id, { ...waiting, project: info.id });
          continue;
        }
        store.update(info.id, {
          update: record.id,
          status: "cancelled",
          finished_at: new Date().toISOString(),
          error: RESTARTED,
        });
      }
      sweepCheckpoints(checkpointDir(info.path), (name) => {
        const record = brandString<RecordId>(name);
        return this.awaiting.has(record) || EXECUTING_HERE.has(checkpointFile(info.path, record));
      });
    });
  }

  /** Schedule resume passes for waiting records and arm the expiry grace timer when not already armed. */
  private scheduleAwaitingResume(): void {
    if (this.disposed || this.awaiting.size === 0) return;
    for (const operation of new Set([...this.awaiting.values()].map((entry) => entry.operation)))
      this.scheduleResume(operation);
    if (this.graceTimer !== null) return;
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      this.expireAwaiting();
    }, this.deps.resumeGraceMs ?? RESUME_GRACE_MS);
    // A waiting record never keeps the process alive.
    this.graceTimer.unref();
  }

  /**
   * Stop for good when the service goes away: clear the grace timer, and resume or end no waiting record from here
   * on (they stay `running` with their checkpoints for the next start). Executing operations are not aborted: when
   * the host stops, the work they started (a generation on a server) goes on, and the next start resumes it. For the
   * same reason an execution with a checkpoint that fails after this, without having been stopped, is not ended:
   * its record stays `running` with the checkpoint.
   */
  dispose(): void {
    this.disposed = true;
    if (this.graceTimer !== null) clearTimeout(this.graceTimer);
    this.graceTimer = null;
  }

  /**
   * @param folder - the record's project folder.
   * @param record - a `running` record that an earlier process left.
   * @returns what the record waits with when it can be resumed: it has an operation and a readable checkpoint, and
   *   no runner of this process executes it; null when it cannot.
   */
  private waiter(folder: string, record: ProjectRecord): Omit<AwaitingRecord, "project"> | null {
    if (record.operation === null) return null;
    const file = checkpointFile(folder, record.id);
    // An earlier instance of the service in this process still follows it: executing it again would follow the same
    // work twice. It ends as any other record the restart left.
    if (EXECUTING_HERE.has(file)) return null;
    const checkpoint = readCheckpoint(file);
    if (checkpoint === null) return null;
    return {
      record: record.id,
      operation: record.operation,
      version: record.operation_version,
      checkpoint,
      file,
    };
  }

  /**
   * Resume, in a later task, the waiting records of an operation. Started in a later task, so that a plugin that
   * registers several operations, reducers and services in one go has registered them all before its record runs.
   * @param operation - an operation name.
   */
  private scheduleResume(operation: string): void {
    if (this.disposed || ![...this.awaiting.values()].some((e) => e.operation === operation))
      return;
    setTimeout(() => {
      this.resumeAwaiting(operation);
    }, 0);
  }

  /**
   * Execute again the waiting records of an operation, with the spec registered under its name now. Each record
   * leaves {@link awaiting} and enters {@link executing} with no `await` between. An operation that is not registered
   * now leaves its records waiting; one that is not resumable, or whose version is not the record's, ends them
   * `cancelled` as the restart would have.
   * @param operation - an operation name.
   */
  private resumeAwaiting(operation: string): void {
    if (this.disposed) return;
    const spec = this.operations.get(operation);
    if (spec === undefined) return;
    const entries = [...this.awaiting.values()].filter((entry) => entry.operation === operation);
    if (!isResumable(spec)) {
      this.endAwaitingLater(entries);
      return;
    }
    for (const entry of entries) {
      if (entry.version !== spec.version) {
        this.endAwaitingLater([entry]);
        continue;
      }
      this.awaiting.delete(entry.record);
      let record: ProjectRecord;
      try {
        record = this.deps.store.getRecord(entry.project, entry.record);
      } catch (error: unknown) {
        this.warn(`could not resume record ${entry.record}: ${messageOf(error)}`);
        this.removeCheckpointFile(entry.file);
        continue;
      }
      // Every path that ends a waiting record takes it out of the map first; this only guards that rule.
      if (record.status !== "running") {
        this.removeCheckpointFile(entry.file);
        continue;
      }
      this.executeOperation(entry.project, record, spec, {
        checkpoint: entry.checkpoint,
        file: entry.file,
      }).catch((error: unknown) => {
        this.warn(`could not end resumed record ${entry.record}: ${messageOf(error)}`);
      });
    }
  }

  /** End every waiting record: the grace period has passed and their operations did not come. */
  private expireAwaiting(): void {
    if (this.disposed) return;
    this.endAwaitingLater([...this.awaiting.values()]);
  }

  /**
   * End waiting records `cancelled` as the restart would have, each under its project's lock; a record that left
   * {@link awaiting} meanwhile (resumed or ended) is skipped.
   * @param entries - the waiting records.
   */
  private endAwaitingLater(entries: AwaitingRecord[]): void {
    for (const project of new Set(entries.map((entry) => entry.project))) {
      void this.deps.store.lock(project, () => {
        for (const entry of entries) {
          if (entry.project === project && this.awaiting.get(entry.record) === entry)
            this.endAwaitingOrWarn(entry);
        }
      });
    }
  }

  /**
   * {@link endAwaiting} with the restart's failure, logging an update that cannot be written instead of throwing, so
   * the other records of a loop still end. The caller holds the project lock.
   * @param entry - the waiting record.
   */
  private endAwaitingOrWarn(entry: AwaitingRecord): void {
    try {
      this.endAwaiting(entry, RESTARTED);
    } catch (error: unknown) {
      this.warn(`could not end waiting record ${entry.record}: ${messageOf(error)}`);
    }
  }

  /**
   * End a waiting record `cancelled`, and remove it from {@link awaiting} and its checkpoint file, whether or not the
   * update could be written. The caller holds the project lock.
   * @param entry - the waiting record.
   * @param error - why it ends.
   * @returns the record after the update.
   */
  private endAwaiting(entry: AwaitingRecord, error: RecordFailure): ProjectRecord {
    this.awaiting.delete(entry.record);
    try {
      return this.deps.store.update(entry.project, {
        update: entry.record,
        status: "cancelled",
        finished_at: new Date().toISOString(),
        error,
      });
    } finally {
      this.removeCheckpointFile(entry.file);
    }
  }

  /**
   * Check one call against every refusal of {@link run} without writing anything. The check reads the state outside
   * the project lock, so its answer is advisory: `run` checks the call again under the lock.
   * @param request - the call.
   * @returns the refusal sentence, empty when `run` would accept the call on the current state.
   */
  async check(request: RunRequest): Promise<OperationCheck> {
    const spec = this.operations.get(request.operation);
    try {
      if (spec === undefined)
        throw new ProjectError(
          "unknown_operation",
          `Operation ${request.operation} is not registered.`,
        );
      refuseAgent(spec, request, null);
      this.deps.store.getProject(request.project);
      const state = this.deps.reducers.getState(request.project);
      refuseAgent(spec, request, state);
      await this.refuse(
        spec,
        request,
        state,
        scheduledAfter(spec, request) !== undefined && spec.readOnly !== true,
      );
      return { problems: [] };
    } catch (error) {
      return { problems: [messageOf(error)] };
    }
  }

  /**
   * The refusals of one call before any record exists, in the order that `run`, `runRead` and `check` share: params and
   * input roles, the records named by `after`, the inputs, and the operation's `precondition`.
   * @param spec - the operation.
   * @param request - the call.
   * @param state - the state the inputs resolve against.
   * @param allowUnfinished - whether an input may name an output of a record that has not finished: true for a call
   *   that waits for its producers (`after`); a read runs at once, so it never waits.
   * @returns the record inputs.
   */
  private async refuse(
    spec: OperationSpec,
    request: RunRequest,
    state: ProjectState,
    allowUnfinished: boolean,
  ): Promise<RecordInput[]> {
    this.checkRequest(spec, request);
    for (const record of request.after ?? []) this.deps.store.getRecord(request.project, record);
    const derived = spec.deriveInputs?.(request.params, state, request.inputs) ?? [];
    const effective =
      derived.length === 0
        ? request
        : { ...request, inputs: mergeRequestInputs(request.inputs, derived) };
    if (derived.length > 0) this.checkInputRoles(spec, effective.inputs);
    const inputs = this.resolveInputs(spec, effective, state, allowUnfinished);
    await spec.precondition?.(effective, state);
    return inputs;
  }

  /**
   * Check a request's params against the operation's schema and its input roles against the operation's roles.
   * @param spec - the operation.
   * @param request - the call.
   */
  private checkRequest(spec: OperationSpec, request: RunRequest): void {
    const messages = validateArgs(spec.params, request.params);
    if (messages.length > 0) {
      throw new ProjectError(
        "invalid_params",
        `Invalid parameters for ${spec.name}: ${messages.join("; ")}`,
      );
    }
    this.checkInputRoles(spec, request.inputs);
  }

  /**
   * Check every input role against `spec.inputs`.
   * @param spec - the operation.
   * @param inputs - the request inputs to verify.
   */
  private checkInputRoles(spec: OperationSpec, inputs: RunRequest["inputs"]): void {
    const role = inputs.find((input) => !Object.hasOwn(spec.inputs, input.role));
    if (role !== undefined) {
      throw new ProjectError(
        "invalid_inputs",
        `Operation ${spec.name} takes no input with role '${role.role}'.`,
      );
    }
  }

  /**
   * Run a read-only operation on the project's current state: no lock and no record.
   * @param spec - a read-only operation.
   * @param request - the call.
   * @returns the outputs and the report; the record is null.
   */
  private async runRead(spec: OperationSpec, request: RunRequest): Promise<RunResult> {
    const { reducers, assets } = this.deps;
    const state = reducers.getState(request.project);
    const inputs = await this.refuse(spec, request, state, false);
    const scratchDir = await mkdtemp(join(tmpdir(), "cs-operation-"));
    try {
      const result = await spec.execute({
        project: request.project,
        record: null,
        params: request.params,
        inputs,
        state,
        scratchDir,
        signal: request.signal ?? new AbortController().signal,
        importAsset: (source, meta) => assets.importAsset(request.project, source, meta, null),
        // A read writes no record, so it has no progress to report and nothing to resume.
        progress: () => undefined,
        checkpoint: null,
        saveCheckpoint: () => undefined,
      });
      return {
        record: null,
        outputs: result.outputs,
        report: result.report ?? null,
        ...(result.images === undefined || result.images.length === 0
          ? {}
          : { images: result.images }),
      };
    } finally {
      await rm(scratchDir, { recursive: true, force: true });
    }
  }

  /**
   * Turn the request's input refs into record inputs against a state. An asset ref must name a stored asset; a record
   * output ref resolves to the producer's output once the producer is done; a version ref of a registered reference
   * kind becomes one input per asset of that version. A record output ref of one of the operation's `pendingInputRoles`
   * may name a producer in any status: it resolves to null until the producer is done.
   * @param spec - the operation.
   * @param request - the call.
   * @param state - the state the record's inputs resolve against.
   * @param allowUnfinished - whether a pending or running producer is allowed (a scheduled run).
   * @returns the record inputs.
   */
  private resolveInputs(
    spec: OperationSpec,
    request: RunRequest,
    state: ProjectState,
    allowUnfinished: boolean,
  ): RecordInput[] {
    const { store, reducers, assets } = this.deps;
    return request.inputs.flatMap(({ role, ref }): RecordInput[] => {
      if ("asset" in ref) {
        if (!assets.has(ref.asset))
          throw new ProjectError(
            "unknown_asset",
            `Input '${role}' names an unknown asset ${ref.asset}.`,
          );
        return [{ role, ref, resolved_asset: ref.asset }];
      }
      if ("record" in ref) {
        if (!Number.isInteger(ref.output) || ref.output < 0) {
          throw new ProjectError(
            "invalid_inputs",
            `Input '${role}' names output ${String(ref.output)}, which is not an output index.`,
          );
        }
        const producer = store.getRecord(request.project, ref.record);
        if (producer.status === "done") {
          const asset = producer.outputs[ref.output];
          if (asset === undefined) {
            throw new ProjectError(
              "invalid_inputs",
              `Input '${role}': record ${ref.record} has no output ${String(ref.output)}.`,
            );
          }
          return [{ role, ref, resolved_asset: asset }];
        }
        if (spec.pendingInputRoles?.includes(role) === true)
          return [{ role, ref, resolved_asset: null }];
        if (producer.status === "failed" || producer.status === "cancelled") {
          throw new ProjectError(
            "invalid_inputs",
            `Input '${role}': record ${ref.record} ended ${producer.status}.`,
          );
        }
        if (!allowUnfinished) {
          throw new ProjectError(
            "input_not_ready",
            `Input '${role}': record ${ref.record} has not finished; schedule the call with after.`,
          );
        }
        return [{ role, ref, resolved_asset: null }];
      }
      const resolved = reducers.assetsOf(state, ref);
      if (resolved === null)
        throw new ProjectError(
          "invalid_inputs",
          `Input '${role}' names an unknown version: ${JSON.stringify(ref)}.`,
        );
      return resolved.length === 0
        ? [{ role, ref, resolved_asset: null }]
        : resolved.map((asset) => ({ role, ref, resolved_asset: asset }));
    });
  }

  /**
   * The outputs of an earlier executed record with the same operation, version, params and resolved assets by role.
   * @param project - the project.
   * @param record - the pending record.
   * @returns the earlier record's outputs, or null when there is none.
   */
  private reusableOutputs(
    project: ProjectId,
    record: ProjectRecord,
  ): ProjectRecord["outputs"] | null {
    const params = canonicalJson(record.params);
    const assetsKey = resolvedAssetsKey(record.inputs);
    for (const earlier of this.deps.store.listRecords(project)) {
      if (earlier.id === record.id) break;
      if (
        earlier.operation !== record.operation ||
        earlier.operation_version !== record.operation_version
      )
        continue;
      if (earlier.status !== "done" || earlier.cost?.reused === true) continue;
      if (
        canonicalJson(earlier.params) === params &&
        resolvedAssetsKey(earlier.inputs) === assetsKey
      )
        return earlier.outputs;
    }
    return null;
  }

  /**
   * @param project - the project.
   * @returns the project's current position; every project has its `proj.create` record.
   */
  private headOf(project: ProjectId): RecordId {
    return this.deps.store.requireLine(project).at;
  }

  /**
   * Append a step after the current position under the project lock the caller holds. The steps after the current
   * position leave the history list; each of them that has not finished is cancelled: a queued scheduled record leaves
   * the queue and ends `cancelled` at once, an executing record is aborted, and a pending record that has not started
   * ends when it starts. Every such record ends with `error {code: 'discarded'}`.
   * @param project - the project.
   * @param line - the record line.
   * @returns the stored record.
   */
  private appendStep(project: ProjectId, line: RecordLineInput): ProjectRecord {
    const { store, scheduler } = this.deps;
    const dropped = discardedSteps(store, project);
    const appended = store.append(project, line);
    for (const record of dropped) {
      if (record.status !== "pending" && record.status !== "running") continue;
      const waiting = this.awaiting.get(record.id);
      if (waiting !== undefined) {
        this.endAwaiting(waiting, DISCARDED);
        continue;
      }
      const controller = this.executing.get(record.id);
      if (controller !== undefined) controller.abort("discarded");
      else if (scheduler.cancel(project, record.id))
        store.update(project, {
          update: record.id,
          status: "cancelled",
          finished_at: new Date().toISOString(),
          error: DISCARDED,
        });
      else {
        this.discarded.add(record.id);
        this.waiting.get(record.id)?.();
      }
    }
    return appended;
  }

  /**
   * Write an update line under the project lock. An update to a final status removes the record's checkpoint, under
   * the same lock, so from then on a save of the operation writes nothing.
   * @param project - the project.
   * @param update - the update line.
   * @returns the record after the update.
   */
  private update(project: ProjectId, update: RecordUpdate): Promise<ProjectRecord> {
    return this.deps.store.lock(project, () => {
      const updated = this.deps.store.update(project, update);
      if (updated.status !== "pending" && updated.status !== "running")
        this.dropCheckpoint(updated.id);
      return updated;
    });
  }

  /**
   * Write a final update that ends a record without outputs.
   * @param project - the project.
   * @param record - the record.
   * @param status - `failed` or `cancelled`.
   * @param error - why.
   * @returns the record after the update.
   */
  private finish(
    project: ProjectId,
    record: RecordId,
    status: "failed" | "cancelled",
    error: RecordFailure,
  ): Promise<ProjectRecord> {
    return this.update(project, {
      update: record,
      status,
      finished_at: new Date().toISOString(),
      error,
    });
  }
}
