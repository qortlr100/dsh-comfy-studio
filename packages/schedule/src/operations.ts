/**
 * The four operations of the schedule component, over the dsh schedule service (`SchedulePort`). `sched.create` and
 * `sched.update` run at once, `sched.delete` is a proposal the user accepts, and `sched.list` is a read. An agent sees
 * and changes only the schedules this project made: the ownership is the `sched` slice, and an ID outside it is refused
 * with one sentence whether or not dsh has it. The writes are outside the history, because the schedules live in the
 * dsh home and no undo of the project can reach them. The design is `docs/archive/PLAN_2-3i.md`.
 *
 * Rules for an agent's calls beyond ownership: a delegated child agent manages no schedule (`prepareToolCall`); a
 * `this_session` schedule is changed or deleted only by the agent of the chat it delivers into (or the user); an
 * agent's rule repeats at most once an hour. The user is held to none of them.
 *
 * @module @cs/schedule/operations
 */
import { OperationFailure, ProjectError } from "@cs/project";
import type { OperationSpec, OperationToolCall } from "@cs/project";
import type {
  Actor,
  OperationContext,
  ProjectRecord,
  ProjectState,
  RunRequest,
} from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import type { ScheduleCatalogEntry, ScheduleService } from "@deepseek-ai/dsh-schedule";
import { z as zod } from "zod";
import { findOwned, newestFirst, sliceOf } from "./read.ts";
import { OPERATION_LABELS } from "./strings.ts";
import {
  SCHED_AGENT_PRESET,
  SCHED_COMPONENT,
  SCHED_LIMITS,
  SCHED_OPERATIONS,
  type SchedCreatedReport,
  type SchedDeletedReport,
  type SchedItem,
  type SchedListEntry,
  type SchedListReport,
  type SchedSlice,
  type SchedUpdatedReport,
} from "./types.ts";

/** What the operations use of the dsh schedule service; the host binds `ctx.schedule` to it, tests a fake. */
export type SchedulePort = Pick<ScheduleService, "create" | "edit" | "view">;

/** What the operations need from the host. */
export interface OperationDeps {
  /** The dsh schedule service. */
  schedule(): SchedulePort;
}

/** The ID type dsh gives schedules. */
type DshScheduleId = Parameters<ScheduleService["view"]>[0]["id"];
/** The ID type dsh gives sessions. */
type DshSessionId = NonNullable<Parameters<ScheduleService["create"]>[1]>;

const BASE: Pick<
  OperationSpec,
  "component" | "version" | "deterministic" | "inputs" | "outputs" | "resource"
> = {
  component: SCHED_COMPONENT,
  version: "1",
  deterministic: false,
  inputs: {},
  outputs: [],
  resource: "none",
};

/** The codes dsh's `ScheduleInputError` carries: the sentence behind one of them is meant for the model. */
const INPUT_ERROR_CODES: ReadonlySet<string> = new Set([
  "invalid_prompt",
  "invalid_selector",
  "invalid_rule",
  "invalid_time_zone",
  "not_future",
  "time_out_of_range",
  "frequency_too_high",
  "subagent_session",
]);

/**
 * The param `sched.list`'s `prepareToolCall` adds: the calling agent's session, for the `other_chat` mark. It is not a
 * declared param, so a model cannot pass it (the agent tool refuses an undeclared argument).
 */
const CALLER_SESSION_PARAM = "caller_session";

const GONE_MESSAGE = "The schedule no longer exists; the user may have deleted it.";
const NOT_OWNED_MESSAGE = "That is not a schedule of this project. List them with cs_sched_list.";
/** The refusal of a user's delete of a schedule the project no longer owns: an earlier delete removed it. */
const ALREADY_DELETED_MESSAGE = "This schedule is already deleted.";
const OTHER_CHAT_MESSAGE =
  "This schedule delivers into another chat: only the agent of that chat or the user can change or delete it.";
const DELEGATED_MESSAGE =
  "A delegated agent cannot create, change or delete schedules. Report back to the agent that delegated this task " +
  "instead, and let it decide.";
const AGENT_RULE_MESSAGE =
  "An agent's schedule repeats at most once an hour: no FREQ=SECONDLY or FREQ=MINUTELY, no BYSECOND, and at most " +
  "one BYMINUTE value. The user can make a denser one in the automation screen.";
const NO_SESSION_MESSAGE = "this_session needs a chat session; use new_once or new.";

const RRULE_DESCRIPTION =
  "Two lines separated by a newline: a DTSTART line, then an RRULE line. DTSTART is " +
  "DTSTART:<YYYYMMDD>T<HHMMSS>Z (UTC) or DTSTART;TZID=<IANA zone>:<YYYYMMDD>T<HHMMSS> (local time). A one-time " +
  "schedule has RRULE:FREQ=DAILY;COUNT=1, and its DTSTART is the delivery time, which must be in the future. For a " +
  "repeating one, DTSTART anchors the pattern: delivery starts at its first time after both DTSTART and now, so a " +
  "DTSTART of today or earlier starts it at once (never copy a far-off date). Weekdays at 9 in Seoul: " +
  '"DTSTART;TZID=Asia/Seoul:<today as YYYYMMDD>T090000\\nRRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR". An agent\'s schedule ' +
  "repeats at most once an hour: no FREQ=SECONDLY or MINUTELY, no BYSECOND, at most one BYMINUTE value.";
const TITLE_DESCRIPTION = `A short name, one line, up to ${String(SCHED_LIMITS.titleChars)} characters.`;
const PROMPT_DESCRIPTION =
  "The message delivered at each time. It must stand on its own: the future turn knows nothing of this " +
  "conversation beyond the session it runs in.";
const SCHEDULE_DESCRIPTION = "The schedule's ID, from cs_sched_list or the project summary.";

const createParams = zod.object({
  title: zod.string(),
  prompt: zod.string(),
  rrule: zod.string(),
  target: zod.enum(["this_session", "new_once", "new"]).optional(),
});
const updateParams = zod.object({
  schedule: zod.string().min(1),
  title: zod.string().optional(),
  prompt: zod.string().optional(),
  rrule: zod.string().optional(),
  active: zod.boolean().optional(),
});
/** `title` is what the proposal stores for the user to see; `execute` ignores it. */
const deleteParams = zod.object({ schedule: zod.string().min(1), title: zod.string().optional() });
const listParams = zod.object({ [CALLER_SESSION_PARAM]: zod.string().optional() });
const reportTitle = zod.object({ title: zod.string() });

/**
 * @param schema - a zod schema.
 * @param params - a call's params.
 * @returns the parsed params.
 * @throws ProjectError `invalid_params` when they do not parse; the message names the first problem.
 */
function parseParams<T>(schema: zod.ZodType<T>, params: Record<string, unknown>): T {
  const parsed = schema.safeParse(params);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : ` (${issue.path.join(".")})`;
  throw new ProjectError("invalid_params", `The parameters are not valid${where}.`);
}

/**
 * @param message - a sentence.
 * @returns the refusal that carries it.
 */
function refusal(message: string): ProjectError {
  return new ProjectError("invalid_params", message);
}

/**
 * @param raw - a title as given.
 * @returns the trimmed title.
 * @throws ProjectError `invalid_params` for an empty, multi-line or over-long title.
 */
function cleanTitle(raw: string): string {
  const title = raw.trim();
  if (title === "" || /[\r\n]/.test(title) || title.length > SCHED_LIMITS.titleChars) {
    throw refusal(
      `The title must be one line of 1 to ${String(SCHED_LIMITS.titleChars)} characters.`,
    );
  }
  return title;
}

/**
 * @param raw - a prompt as given.
 * @returns the trimmed prompt.
 * @throws ProjectError `invalid_params` for an empty or over-long prompt.
 */
function cleanPrompt(raw: string): string {
  const prompt = raw.trim();
  if (prompt === "" || prompt.length > SCHED_LIMITS.promptChars) {
    throw refusal(`The prompt must be 1 to ${String(SCHED_LIMITS.promptChars)} characters.`);
  }
  return prompt;
}

/**
 * @param raw - a rule as given.
 * @returns the rule with LF line breaks, trimmed; dsh checks the rest.
 * @throws ProjectError `invalid_params` unless it is a DTSTART line and an RRULE line.
 */
function cleanRule(raw: string): string {
  const lines = raw
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n")
    .map((part) => part.trim());
  const [first, second] = lines;
  if (
    lines.length !== 2 ||
    first === undefined ||
    second === undefined ||
    !first.startsWith("DTSTART") ||
    !second.startsWith("RRULE:")
  ) {
    throw refusal(
      "The rrule must be exactly two lines: a DTSTART line, then an RRULE: line, in the form " +
        '"DTSTART:<YYYYMMDD>T<HHMMSS>Z\\nRRULE:FREQ=DAILY;COUNT=1".',
    );
  }
  const rule = `${first}\n${second}`;
  if (rule.length > SCHED_LIMITS.rruleChars) {
    throw refusal(`The rrule is longer than ${String(SCHED_LIMITS.rruleChars)} characters.`);
  }
  return rule;
}

/**
 * The floor of an agent's rule: at most once an hour. Only the `KEY=VALUE;…` parts of the RRULE line are read, keys
 * and values case-insensitively; every other check is dsh's.
 * @param rule - a rule `cleanRule` accepted.
 * @returns whether the rule may repeat more often than once an hour: `FREQ` is `SECONDLY` or `MINUTELY`, it has a
 *   `BYSECOND` part, or a `BYMINUTE` part with more than one value.
 */
export function denserThanHourly(rule: string): boolean {
  const ruleLine = rule.split("\n")[1] ?? "";
  for (const part of ruleLine.slice(ruleLine.indexOf(":") + 1).split(";")) {
    const equals = part.indexOf("=");
    const key = (equals === -1 ? part : part.slice(0, equals)).trim().toUpperCase();
    const value = equals === -1 ? "" : part.slice(equals + 1).trim();
    if (key === "FREQ" && ["SECONDLY", "MINUTELY"].includes(value.toUpperCase())) return true;
    if (key === "BYSECOND") return true;
    if (key === "BYMINUTE" && value.split(",").filter((one) => one.trim() !== "").length > 1)
      return true;
  }
  return false;
}

/**
 * @param params - a `sched.create` call's params.
 * @param actor - who calls; an agent's rule must pass the hourly floor.
 * @returns the cleaned values.
 * @throws ProjectError `invalid_params` for a value that fails its check.
 */
function createValues(params: Record<string, unknown>, actor: Actor) {
  const parsed = parseParams(createParams, params);
  const values = {
    title: cleanTitle(parsed.title),
    prompt: cleanPrompt(parsed.prompt),
    rrule: cleanRule(parsed.rrule),
    target: parsed.target ?? "new_once",
  };
  if (actor === "agent" && denserThanHourly(values.rrule)) throw refusal(AGENT_RULE_MESSAGE);
  return values;
}

/** The fields a `sched.update` call changes, cleaned; absent when the call leaves a field alone. */
interface UpdateValues {
  schedule: string;
  title?: string;
  prompt?: string;
  rrule?: string;
  active?: boolean;
}

/**
 * @param params - a `sched.update` call's params.
 * @param actor - who calls; an agent's new rule must pass the hourly floor.
 * @returns the cleaned values.
 * @throws ProjectError `invalid_params` for a value that fails its check, or when nothing is to change.
 */
function updateValues(params: Record<string, unknown>, actor: Actor): UpdateValues {
  const parsed = parseParams(updateParams, params);
  const values: UpdateValues = {
    schedule: parsed.schedule,
    ...(parsed.title === undefined ? {} : { title: cleanTitle(parsed.title) }),
    ...(parsed.prompt === undefined ? {} : { prompt: cleanPrompt(parsed.prompt) }),
    ...(parsed.rrule === undefined ? {} : { rrule: cleanRule(parsed.rrule) }),
    ...(parsed.active === undefined ? {} : { active: parsed.active }),
  };
  if (Object.keys(values).length === 1) {
    throw refusal("Give at least one of title, prompt, rrule or active.");
  }
  if (actor === "agent" && values.rrule !== undefined && denserThanHourly(values.rrule)) {
    throw refusal(AGENT_RULE_MESSAGE);
  }
  return values;
}

/**
 * @param state - a project's state.
 * @param id - a schedule ID as given.
 * @param message - the refusal's sentence.
 * @returns the owned schedule.
 * @throws ProjectError `invalid_params` for an ID the project does not own; the sentence is the same whether or not
 *   dsh has such a schedule.
 */
function requireOwned(state: ProjectState, id: string, message = NOT_OWNED_MESSAGE): SchedItem {
  const item = findOwned(sliceOf(state), id);
  if (item === undefined) throw refusal(message);
  return item;
}

/**
 * @param item - an owned schedule.
 * @param session - the calling session, or null.
 * @returns whether the schedule delivers into a fixed chat that is not `session`.
 */
function deliversElsewhere(item: SchedItem, session: string | null): boolean {
  return item.target === "this_session" && item.session !== session;
}

/**
 * An agent changes or deletes a `this_session` schedule only from the chat it delivers into; else it would put a
 * prompt into a chat that is not its own (perhaps one with a more powerful preset). The user is not held to it.
 * @param item - the owned schedule.
 * @param request - the call.
 * @throws ProjectError `invalid_params` for an agent's call from another session.
 */
function requireOwnChat(item: SchedItem, request: RunRequest): void {
  if (request.actor === "agent" && deliversElsewhere(item, request.session)) {
    throw refusal(OTHER_CHAT_MESSAGE);
  }
}

/**
 * @param exec - the dsh tool call.
 * @returns the calling agent's delegation depth as dsh counts it (`delegationDepthOf` of dsh-subagent): the larger of
 *   the session header's `delegationDepth` and the agent options' `subagentDepth`; 0 for a call without an agent.
 */
export function delegationDepthOf(exec: OperationToolCall["exec"]): number {
  const agent = exec.agent;
  if (agent === undefined) return 0;
  // `subagentDepth` is declared by dsh-subagent's augmentation of the agent options, which this package does not load.
  const options: object = agent.options;
  const runtime = "subagentDepth" in options ? options.subagentDepth : undefined;
  return Math.max(
    agent.session.header.delegationDepth ?? 0,
    typeof runtime === "number" ? runtime : 0,
  );
}

/**
 * The `prepareToolCall` of the writes: as dsh's own schedule tool does, a delegated child agent is refused.
 * @param call - the parsed agent tool call.
 * @throws ProjectError `invalid_params` for a caller whose delegation depth is above 0.
 */
function refuseDelegated(call: OperationToolCall): Promise<void> {
  if (delegationDepthOf(call.exec) > 0) throw refusal(DELEGATED_MESSAGE);
  return Promise.resolve();
}

/**
 * @param error - a thrown value.
 * @returns whether it is shaped like dsh's `ScheduleInputError`: an Error with one of its codes.
 */
function isInputError(error: unknown): error is Error {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    INPUT_ERROR_CODES.has(error.code)
  );
}

/**
 * @param error - what a call of the dsh service threw.
 * @param signal - the call's stop signal.
 * @returns what `execute` throws: dsh's sentence for an input error, the error itself for a stop (the runner ends the
 *   record `cancelled`), else a failure that does not leak the cause.
 */
function failureOf(error: unknown, signal: AbortSignal): Error {
  if (isInputError(error)) return new OperationFailure("invalid_params", error.message);
  if (signal.aborted && error instanceof Error) return error;
  return new OperationFailure("schedule_failed", "The schedule service refused the call.");
}

/**
 * @param context - a running call of a write operation.
 * @returns its record.
 * @throws Error when there is none; a write always has one.
 */
function recordOf(context: OperationContext): ProjectRecord {
  if (context.record === null) throw new Error("The call has no record.");
  return context.record;
}

/**
 * @param id - a schedule ID.
 * @returns the ID as dsh types it.
 */
function dshId(id: string): DshScheduleId {
  return brandString<DshScheduleId>(id);
}

/**
 * @param entry - a schedule as dsh holds it.
 * @returns its next time as an ISO string; null unless it is active (a paused or ended schedule has none).
 */
function nextAt(entry: ScheduleCatalogEntry): string | null {
  return entry.status === "active" ? entry.scheduledAt : null;
}

/**
 * @param record - a finished record of a schedule operation.
 * @returns the schedule's title for a summary: the report's, else the params', else "".
 */
function titleOf(record: ProjectRecord): string {
  const report = reportTitle.safeParse(record.report);
  if (report.success) return report.data.title;
  const own = reportTitle.safeParse(record.params);
  return own.success ? own.data.title : "";
}

/**
 * @param record - a finished record.
 * @param verb - the sentence start, such as `scheduled`.
 * @returns the summary line: the verb and the title when there is one.
 */
function line(record: ProjectRecord, verb: string): string {
  const title = titleOf(record);
  return title === "" ? verb : `${verb} ${JSON.stringify(title)}`;
}

/**
 * @param request - a `sched.delete` call, or its record.
 * @returns the refusal sentence for an ID the project does not own: for the user (who accepts a proposal whose
 *   schedule an earlier delete removed) that it is already deleted, for an agent the usual one.
 */
function notOwnedFor(request: { actor: Actor }): string {
  return request.actor === "user" ? ALREADY_DELETED_MESSAGE : NOT_OWNED_MESSAGE;
}

/**
 * @param held - how many schedules the slice holds.
 * @returns the refusal sentence of the `owned` limit.
 */
function ownedLimitMessage(held: number): string {
  return (
    `This project holds ${String(held)} schedules, the most it can (${String(SCHED_LIMITS.owned)}). Ended ` +
    "schedules still take a place until they are deleted (cs_sched_delete, a proposal the user decides)."
  );
}

/**
 * @param live - how many schedules are active or paused.
 * @returns the refusal sentence of the `live` limit.
 */
function liveLimitMessage(live: number): string {
  return (
    `This project has ${String(live)} schedules that are active or paused; at most ` +
    `${String(SCHED_LIMITS.live)} may be. Pausing one does not free a place; deleting one does ` +
    "(cs_sched_delete, a proposal the user decides)."
  );
}

/**
 * Count the owned schedules in dsh: each is viewed once.
 * @param port - the dsh schedule service.
 * @param slice - the project's slice.
 * @param signal - the call's stop signal; checked after the views.
 * @returns how many dsh reports `active` or `paused` (a view that throws counts as live), and the IDs dsh answered
 *   not found for.
 */
async function countOwned(
  port: SchedulePort,
  slice: SchedSlice,
  signal: AbortSignal,
): Promise<{ live: number; forgotten: string[] }> {
  const kinds = await Promise.all(
    Object.values(slice.items).map(async (item): Promise<[string, "live" | "ended" | "gone"]> => {
      try {
        const result = await port.view({ id: dshId(item.id) });
        if ("code" in result) return [item.id, "gone"];
        return [item.id, result.status === "ended" ? "ended" : "live"];
      } catch {
        return [item.id, "live"];
      }
    }),
  );
  signal.throwIfAborted();
  return {
    live: kinds.filter(([, kind]) => kind === "live").length,
    forgotten: kinds.filter(([, kind]) => kind === "gone").map(([id]) => id),
  };
}

/**
 * Pause every schedule a project owns, for a project that is being removed: a paused schedule delivers nothing, comes
 * back under the project's control if the folder becomes a project again, and the user can resume or delete it in
 * dsh's screen. A schedule dsh no longer has, and one whose edit fails, are left as they are.
 * @param port - the dsh schedule service.
 * @param slice - the project's slice.
 */
export async function pauseOwned(port: SchedulePort, slice: SchedSlice): Promise<void> {
  await Promise.allSettled(
    Object.values(slice.items).map((item) =>
      port.edit({ id: dshId(item.id), action: "update", patch: { active: false } }),
    ),
  );
}

/**
 * @param deps - what the host provides.
 * @returns the four operations; the host registers them only while the dsh schedule service is mounted.
 */
export function scheduleOperations(deps: OperationDeps): OperationSpec[] {
  const create: OperationSpec = {
    ...BASE,
    name: SCHED_OPERATIONS.create,
    label: OPERATION_LABELS.create,
    description:
      "Schedule a message. At each time the rule gives, the prompt arrives in the target session as if the user " +
      "had sent it, and a turn runs. `target`: this_session (this chat), new_once (one new chat, used from the " +
      "first delivery on; the default) or new (a new chat each time). Write the prompt so that it stands alone: " +
      "the future turn remembers nothing of this conversation beyond the session. Only schedules made in this " +
      "project are listed or changed. Deleting one is a proposal the user decides; to stop one at once, pause it " +
      "with cs_sched_update (active false).",
    params: {
      title: { type: "string", required: true, description: TITLE_DESCRIPTION },
      prompt: { type: "string", required: true, description: PROMPT_DESCRIPTION },
      rrule: { type: "string", required: true, description: RRULE_DESCRIPTION },
      target: {
        type: "string",
        enum: ["this_session", "new_once", "new"],
        description:
          "Where each message goes: this_session, new_once (default) or new. A new session works in this project.",
      },
    },
    outsideHistory: true,
    summarize: (record) => line(record, "scheduled"),
    prepareToolCall: refuseDelegated,
    // The call's own values are checked before the record; `execute` counts the limits (see there).
    precondition(request) {
      const values = createValues(request.params, request.actor);
      if (values.target === "this_session" && request.session === null) {
        throw refusal(NO_SESSION_MESSAGE);
      }
      // The limits are not checked here: the slice may still hold schedules that were deleted in dsh's own screen,
      // and only `execute` asks dsh which are left (and forgets the rest).
      return Promise.resolve();
    },
    /**
     * Count the limits exactly (the immediate runs of a project execute one after another, so the state holds every
     * create before this one), then create in dsh. A `this_session` schedule delivers into the request's session,
     * which is the calling agent's for a tool call and whatever session a view's request names for the user.
     */
    async execute(context) {
      const record = recordOf(context);
      const values = createValues(context.params, record.actor);
      const session = record.session;
      if (values.target === "this_session" && session === null) {
        throw new OperationFailure("invalid_params", NO_SESSION_MESSAGE);
      }
      const port = deps.schedule();
      const slice = sliceOf(context.state);
      const counted = await countOwned(port, slice, context.signal);
      const held = Object.keys(slice.items).length - counted.forgotten.length;
      if (held >= SCHED_LIMITS.owned) {
        throw new OperationFailure("schedule_limit", ownedLimitMessage(held));
      }
      if (counted.live >= SCHED_LIMITS.live) {
        throw new OperationFailure("schedule_limit", liveLimitMessage(counted.live));
      }
      const place = { cwd: context.state.project.path, agentPreset: SCHED_AGENT_PRESET };
      const target =
        values.target === "this_session" && session !== null
          ? { kind: "session" as const, sessionId: brandString<DshSessionId>(session) }
          : values.target === "new"
            ? { kind: "new" as const, create: place }
            : { kind: "new_once" as const, create: place };
      let entry: ScheduleCatalogEntry;
      try {
        entry = await port.create(
          {
            title: values.title,
            prompt: values.prompt,
            timing: { kind: "rrule", rrule: values.rrule },
            target,
          },
          session === null ? undefined : brandString<DshSessionId>(session),
          context.signal,
        );
      } catch (error) {
        throw failureOf(error, context.signal);
      }
      const report: SchedCreatedReport = {
        schedule: {
          id: String(entry.id),
          title: entry.title,
          target: values.target,
          session,
          record: record.id,
          created_at: record.created_at,
        },
        next_at: nextAt(entry),
        forgotten: counted.forgotten,
      };
      return { outputs: [], report: { ...report } };
    },
  };

  const update: OperationSpec = {
    ...BASE,
    name: SCHED_OPERATIONS.update,
    label: OPERATION_LABELS.update,
    description:
      "Change a schedule made in this project: its title, its prompt, its rule (`rrule`, same format as " +
      "cs_sched_create), or pause it (`active` false) and resume it (`active` true). Give at least one of them. " +
      "Pausing is how to stop a schedule at once; deleting is a proposal the user decides. Only schedules made in " +
      "this project can be changed; find their IDs with cs_sched_list. One marked other_chat there is changed only " +
      "by the agent of that chat or the user.",
    params: {
      schedule: { type: "string", required: true, description: SCHEDULE_DESCRIPTION },
      title: { type: "string", description: TITLE_DESCRIPTION },
      prompt: { type: "string", description: PROMPT_DESCRIPTION },
      rrule: { type: "string", description: RRULE_DESCRIPTION },
      active: {
        type: "boolean",
        description: "false pauses the schedule; true resumes it from its first future time.",
      },
    },
    outsideHistory: true,
    summarize: (record) => line(record, "changed schedule"),
    prepareToolCall: refuseDelegated,
    precondition(request, state) {
      const values = updateValues(request.params, request.actor);
      requireOwnChat(requireOwned(state, values.schedule), request);
      return Promise.resolve();
    },
    async execute(context) {
      const record = recordOf(context);
      const values = updateValues(context.params, record.actor);
      requireOwned(context.state, values.schedule);
      const patch = {
        ...(values.title === undefined ? {} : { title: values.title }),
        ...(values.prompt === undefined ? {} : { prompt: values.prompt }),
        ...(values.rrule === undefined
          ? {}
          : { timing: { kind: "rrule" as const, rrule: values.rrule } }),
        ...(values.active === undefined ? {} : { active: values.active }),
      };
      let result;
      try {
        const session = record.session;
        result = await deps
          .schedule()
          .edit(
            { id: dshId(values.schedule), action: "update", patch },
            session === null ? undefined : brandString<DshSessionId>(session),
            context.signal,
          );
      } catch (error) {
        throw failureOf(error, context.signal);
      }
      if ("code" in result) {
        if (result.code === "schedule_not_found") {
          throw new OperationFailure("schedule_gone", GONE_MESSAGE);
        }
        throw new OperationFailure(
          "schedule_conflict",
          "The schedule was changed meanwhile, probably by the user. List the schedules again and retry.",
        );
      }
      if ("deleted" in result) throw new OperationFailure("schedule_gone", GONE_MESSAGE);
      const report: SchedUpdatedReport = {
        schedule: values.schedule,
        title: result.title,
        status: result.status,
        next_at: nextAt(result),
      };
      return { outputs: [], report: { ...report } };
    },
  };

  const remove: OperationSpec = {
    ...BASE,
    name: SCHED_OPERATIONS.delete,
    label: OPERATION_LABELS.delete,
    description:
      "Delete a schedule made in this project. This writes a proposal: the user decides, and the schedule stays " +
      "until they accept. To stop a schedule at once, pause it with cs_sched_update (active false).",
    params: {
      schedule: { type: "string", required: true, description: SCHEDULE_DESCRIPTION },
      title: {
        type: "string",
        description: "Leave it out: the proposal fills in the schedule's title for the user.",
      },
    },
    agent: "propose",
    outsideHistory: true,
    summarize: (record) => line(record, "deleted schedule"),
    prepareToolCall: refuseDelegated,
    // A proposal names the schedule by its ID and carries its title as the project has it, for the user to see what
    // the proposal deletes.
    proposed(params, state) {
      const parsed = deleteParams.safeParse(params);
      if (!parsed.success) return params;
      const item = findOwned(sliceOf(state), parsed.data.schedule);
      return item === undefined ? params : { schedule: item.id, title: item.title };
    },
    precondition(request, state) {
      const id = parseParams(deleteParams, request.params).schedule;
      requireOwnChat(requireOwned(state, id, notOwnedFor(request)), request);
      return Promise.resolve();
    },
    async execute(context) {
      const record = recordOf(context);
      const id = parseParams(deleteParams, context.params).schedule;
      const item = requireOwned(context.state, id, notOwnedFor(record));
      let existed: boolean;
      try {
        const result = await deps
          .schedule()
          .edit({ id: dshId(id), action: "delete" }, undefined, context.signal);
        if ("deleted" in result) existed = true;
        else if ("code" in result && result.code === "schedule_not_found") existed = false;
        else throw new Error("The schedule service answered unexpectedly.");
      } catch (error) {
        throw failureOf(error, context.signal);
      }
      const report: SchedDeletedReport = { schedule: id, title: item.title, existed };
      return { outputs: [], report: { ...report } };
    },
  };

  const list: OperationSpec = {
    ...BASE,
    name: SCHED_OPERATIONS.list,
    label: OPERATION_LABELS.list,
    description:
      "List the schedules made in this project, newest first: ID, title, target, status, rule, prompt, next time " +
      "and last delivery. Status is active, paused or ended; gone when the schedule was deleted outside this " +
      "project's tools (propose its deletion to forget it); unavailable when it could not be read now (try later). " +
      "other_chat marks a schedule that delivers into another chat: only that chat's agent or the user changes " +
      "it. Schedules the user made elsewhere are not listed.",
    params: {},
    readOnly: true,
    summarize: () => "listed schedules",
    // The calling session goes into the params, for the `other_chat` mark; a read's `execute` sees no session.
    prepareToolCall(call) {
      if (call.request.session !== null) {
        call.request.params = {
          ...call.request.params,
          [CALLER_SESSION_PARAM]: String(call.request.session),
        };
      }
      return Promise.resolve();
    },
    precondition: () => Promise.resolve(),
    async execute(context) {
      const caller = parseParams(listParams, context.params)[CALLER_SESSION_PARAM];
      const port = deps.schedule();
      const entries = await Promise.all(
        newestFirst(sliceOf(context.state)).map((item) =>
          entryOf(port, item, caller, context.signal),
        ),
      );
      const report: SchedListReport = { schedules: entries };
      return { outputs: [], report: { ...report } };
    },
  };

  return [create, update, remove, list];
}

/**
 * @param port - the dsh schedule service.
 * @param item - an owned schedule.
 * @param caller - the calling agent's session, or undefined for a call without an agent.
 * @param signal - the call's stop signal.
 * @returns its line of the list: `gone` only when dsh answers not found, `unavailable` when the read throws, so one
 *   schedule never fails the whole list.
 * @throws the error of a read that failed because the call was stopped.
 */
async function entryOf(
  port: SchedulePort,
  item: SchedItem,
  caller: string | undefined,
  signal: AbortSignal,
): Promise<SchedListEntry> {
  const unread: SchedListEntry = {
    id: item.id,
    title: item.title,
    target: item.target,
    status: "unavailable",
    other_chat: caller !== undefined && deliversElsewhere(item, caller),
    rrule: null,
    prompt: null,
    next_at: null,
    last_delivered_at: null,
    created_at: item.created_at,
  };
  try {
    const result = await port.view({ id: dshId(item.id) });
    signal.throwIfAborted();
    if ("code" in result) return { ...unread, status: "gone" };
    return {
      ...unread,
      title: result.title,
      status: result.status,
      rrule: result.kind === "rrule" ? result.rrule : null,
      prompt: result.prompt,
      next_at: nextAt(result),
      last_delivered_at: result.lastDelivery?.deliveredAt ?? null,
    };
  } catch (error) {
    if (signal.aborted) throw error;
    return unread;
  }
}
