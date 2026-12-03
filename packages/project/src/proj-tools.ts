/**
 * Project's own agent tools, `cs_proj_*`: create and rename the conversation's project, read state and history, undo and
 * redo, accept a stale record, and wait for named records. `cs_proj_wait` returns each record it waited for, and every tool
 * except it and `cs_proj_history_list` returns the project summary of the current state: Project's fields (title, head,
 * record count, stale records, recent records) and the fields each component's reducer adds
 * through `Reducer.agentSummary`. A tool that writes records leads its summary with `record`, the newest record the call wrote, and
 * names that record in its presentation metadata (`{record}`), as the operation tools do. Every tool except
 * `cs_proj_history_list` also stores what its result showed of the project as `cs_seen` (a `ProjectShown`) in its
 * presentation metadata, which the model never reads: a summary tool names the summary's project, its head as the
 * position and its recent records, and `cs_proj_wait` names the records it waited for.
 * `cs_proj_create` makes the chat session's folder its project; every other tool works on that project only. Every tool
 * first refuses a session that works outside the folder it was created in (the folder fence, `ProjToolDeps.checkFolder`).
 *
 * Calls the `csProject` service's public methods and, through {@link ProjToolDeps}, the asset store, the reducers'
 * summaries and the turn of a call. Called by the service, which registers the tools while the DSH `tools` registry is mounted.
 *
 * @module @cs/project/proj-tools
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import { defineTool, type ToolDefinition, type ToolRunContext } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import {
  OUTPUT_SCHEMA,
  callProject,
  outputLine,
  outputsOf,
  sessionOf,
  toJson,
  toolNameOf,
  type ToolOutput,
} from "./agent-tools.ts";
import { DECIDE_OPERATION, PROPOSE_OPERATION } from "./proposals.ts";
import type CsProject from "./index.ts";
import type { OperationSpec } from "./operation-types.ts";
import { agentCallOf, ProjectError, SEEN_META_KEY } from "./shared.ts";
import type {
  AssetStore,
  ProjectId,
  ProjectRecord,
  ProjectShown,
  ProjectState,
  Proposal,
  RecordId,
  RecordOrigin,
  RecordStatus,
  SessionId,
  TurnId,
} from "./types.ts";

/** What the `cs_proj_*` tools read besides the service's public methods. */
export interface ProjToolDeps {
  /** The registered asset store; throws when none is registered. */
  assets(): AssetStore;
  /**
   * The `agentSummary` fields of every reducer that defines it: Project's `proj` slice first, then the other components
   * in the alphabetical order of their keys, for the agent of `session`.
   */
  agentSummaries(state: ProjectState, session: SessionId): Array<Record<string, JsonValue>>;
  /** The agent turn a tool call belongs to, or null outside any turn. */
  turnOf(exec: Pick<ToolRunContext, "agent">): TurnId | null;
  /**
   * The `parent_session` origin field of a call (the top session of its delegation chain), or an empty object for a
   * session a delegation did not start. Absent: no call has one.
   */
  parentSessionOf?(exec: Pick<ToolRunContext, "agent">): Pick<RecordOrigin, "parent_session">;
  /** The working directory of a chat session, or null for a session that is not live or records none. */
  chatFolder(session: SessionId): string | null;
  /**
   * Refuse a call of a session that works outside the folder it was created in (the folder fence of the
   * `call-guards` module).
   * @throws ProjectError `agent_not_allowed`.
   */
  checkFolder(exec: Pick<ToolRunContext, "agent">): void;
}

/**
 * Whether a step is the calling agent's own: its record was written by an agent's tool call (actor `agent`) in the
 * calling chat session, in any turn. A step of the user (an edit in a view, a call through the view API, an accepted
 * proposal, which runs as the deciding user), of an automatic run (actor `system`), or of another chat session's agent
 * is not.
 * @param record - a step.
 * @param session - the calling agent's chat session.
 * @returns whether the agent may move across it.
 */
function isOwnStep(record: ProjectRecord, session: SessionId): boolean {
  return record.actor === "agent" && record.session === session;
}

/**
 * @param record - a step that is not the calling agent's own.
 * @returns who made it, as the refusal names it.
 */
function makerOf(record: ProjectRecord): string {
  if (record.actor === "user") return "the user made";
  if (record.actor === "agent") return "an agent made in another conversation";
  return "an automatic run made";
}

/**
 * Refuse an agent's move through the history that would undo or bring back a step that is not the agent's to move:
 * - a step only the user decides: a step of an operation whose agent call is `propose` or `none` in the project's
 *   current state (`agentCallOf`). Without this an agent could redo a deletion the user undid, or undo the user's
 *   review, with no proposal;
 * - a step the calling agent did not make ({@link isOwnStep}). Without this an agent could undo a step the user made
 *   in a view and then discard it for good with its next change.
 *
 * Only the agent's moves (`cs_proj_undo`, `cs_proj_redo`) pass this check; the user's moves through the view API do
 * not. A move the history itself refuses (no step, an unknown or discarded record) is left to it.
 * @param project - the Project service.
 * @param projectId - the project.
 * @param target - one step back, one step forward, or the record to go to.
 * @param session - the chat session of the agent that moves.
 * @throws ProjectError `agent_not_allowed` naming the first such step.
 */
export function refuseGuardedMove(
  project: Pick<CsProject, "listHistory" | "listOperations" | "getState">,
  projectId: ProjectId,
  target: "back" | "forward" | RecordId,
  session: SessionId,
): void {
  // Newest first: a step back is the next index, a step forward the one before.
  const entries = project.listHistory({ project: projectId });
  const current = entries.findIndex((entry) => entry.place === "current");
  if (current === -1) return;
  const to =
    target === "back"
      ? current + 1
      : target === "forward"
        ? current - 1
        : entries.findIndex((entry) => entry.record.id === target);
  if (to < 0 || to >= entries.length) return;
  // The state is read only when an operation decides by state; the caller holds the project lock, so it is current.
  let state: ProjectState | null = null;
  const guarded = new Set(
    project
      .listOperations()
      .filter((spec) => {
        if (typeof spec.agent !== "function")
          return spec.agent === "propose" || spec.agent === "none";
        state ??= project.getState(projectId);
        return agentCallOf(spec, state) !== "run";
      })
      .map((spec) => spec.name),
  );
  // A step of an operation that is not registered now (its plugin is off, or it is only there while something else
  // is, like a generation while no server is listed) is guarded too: its rule cannot be asked. The layer's own
  // operations are never registered here and are never guarded.
  const registered = new Set(project.listOperations().map((spec) => spec.name));
  const isGuarded = (operation: string): boolean =>
    guarded.has(operation) || !(registered.has(operation) || operation.startsWith("proj."));
  const guardedStep = (record: ProjectRecord): boolean =>
    record.operation !== null && isGuarded(record.operation);
  // The steps between the two positions: the later of the two is crossed, the earlier one stays in effect.
  const crossed = entries
    .slice(Math.min(current, to), Math.max(current, to))
    .find(({ record }) => guardedStep(record) || !isOwnStep(record, session));
  if (crossed === undefined) return;
  const move = to > current ? "undo" : "bring back";
  const operation = crossed.record.operation ?? "an operation";
  if (!guardedStep(crossed.record)) {
    throw new ProjectError(
      "agent_not_allowed",
      `This move would ${move} step ${crossed.record.id} (${operation}), which ${makerOf(crossed.record)}. ` +
        "You move the history only across steps that your own calls in this conversation made; " +
        "the user can undo or redo that step in the app.",
    );
  }
  throw new ProjectError(
    "agent_not_allowed",
    `This move would ${move} step ${crossed.record.id} of ` +
      (registered.has(operation)
        ? `${operation}, which only the user decides. `
        : `${operation}, an operation that is not available now, so only the user moves across it. `) +
      "Ask the user to undo or redo it in the app.",
  );
}

/** The recent records a project summary lists. */
const RECENT_RECORDS = 12;

/** The most characters of one record's report (as JSON) a project summary carries. */
const RECENT_REPORT_CHARS = 2000;

/**
 * @param report - a record's report.
 * @returns the report as the summary carries it: the report itself while it is short, and a note in its place when it
 *   is long (a report may hold a whole item, such as a new character's profile; twelve of those would bury the
 *   summary). The item is read with its component's read tool.
 */
function recentReport(report: ProjectRecord["report"]): unknown {
  if (report === undefined) return report;
  const chars = JSON.stringify(report).length;
  if (chars <= RECENT_REPORT_CHARS) return report;
  return {
    omitted: `This report is ${String(chars)} characters long and is left out here; read the item with its read tool.`,
  };
}

/** The history entries `cs_proj_history_list` returns when the call names no limit. */
const HISTORY_LIMIT = 20;

/** A project summary the agent can read. */
const STATE_SCHEMA = { type: "json" } as const;

/** The value of `cs_proj_wait`: the project, and each named record after it finished, in the order named. */
const WAIT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    project: { type: "string", required: true },
    records: {
      type: "array",
      required: true,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          record: { type: "string", required: true },
          status: { type: "string", required: true },
          intent: { type: "string", required: true },
          summary: {
            type: "string",
            required: true,
            description: "The operation summary of a done record, else its error.",
          },
          outputs: { type: "array", required: true, items: OUTPUT_SCHEMA },
        },
      },
    },
  },
} as const;

/** One record in the value of `cs_proj_wait`. */
type WaitedRecord = {
  record: string;
  status: string;
  intent: string;
  summary: string;
  outputs: ToolOutput[];
};

/** The value of `cs_proj_wait`; the model reads only the records. */
type WaitValue = { project: string; records: WaitedRecord[] };

/**
 * The refusal a conversation that has a project gets when it tries to start another one: a conversation's folder never
 * changes.
 * @param title - the title of the conversation's project.
 * @returns the error text.
 */
function alreadyProjectMessage(title: string): string {
  return `This conversation's folder is already the project "${title}"; keep all work in it. Start a new conversation for a new project.`;
}

/**
 * Who makes a `cs_proj_*` tool's records: the agent, in the chat, in the call's session and turn.
 * @param deps - the turn of a call.
 * @param exec - the call.
 * @param intent - why.
 * @returns the origin.
 */
function originOf(
  deps: ProjToolDeps,
  exec: Pick<ToolRunContext, "agent" | "callId">,
  intent: string,
): RecordOrigin {
  return {
    actor: "agent",
    surface: "chat",
    session: sessionOf(exec),
    ...deps.parentSessionOf?.(exec),
    turn: deps.turnOf(exec),
    tool_call: exec.callId,
    intent,
  };
}

/**
 * The project summary of a state: the record a write wrote, Project's fields (then `proposals`, each pending proposal
 * as `{proposal, tool, reason}`, only while one is pending), then each component's `agentSummary` fields, then the
 * stale and recent records.
 * @param project - the service.
 * @param deps - the asset store and the reducers' summaries.
 * @param projectId - the project.
 * @param state - the project state.
 * @param options - `written`: the record the tool call wrote, or null for a read; `reports`: whether each recent record
 *   carries its `report` (the tools' summaries do, the project state message does not); `session`: the session whose
 *   agent reads the summary.
 * @returns the summary. Throws `invalid_params` when two summaries use the same field name.
 */
export function projectSummary(
  project: CsProject,
  deps: ProjToolDeps,
  projectId: ProjectId,
  state: ProjectState,
  options: { written: RecordId | null; reports: boolean; session: SessionId },
): JsonValue {
  const { written, reports, session } = options;
  const { proj } = state.components;
  const assets = deps.assets();
  const summary: Record<string, unknown> = {
    ...(written === null ? {} : { record: written }),
    project_id: projectId,
    title: project.openProject(projectId).title,
    head: state.head,
    records: proj.records.length,
  };
  // The proposals that wait for the user's decision, by tool; absent while none waits.
  const pending = Object.values(proj.proposals).filter((proposal) => proposal.status === "pending");
  if (pending.length > 0) {
    summary["proposals"] = pending.map((proposal) => ({
      proposal: proposal.id,
      tool: toolNameOf({ name: proposal.operation }),
      reason: proposal.intent,
    }));
  }
  const stale = Object.keys(proj.stale);
  const recent = proj.records.slice(-RECENT_RECORDS).map((record) => ({
    record: record.id,
    operation: record.operation,
    status: record.status,
    intent: record.intent,
    summary: recordSummary(project, record),
    outputs: record.outputs.map((id) => assets.url(id)),
    ...(reports ? { report: recentReport(record.report) } : {}),
    based_on: record.based_on,
    supersedes: record.supersedes,
  }));
  // Component fields sit between the record count and the stale records; no field may name two things.
  for (const fields of [...deps.agentSummaries(state, session), { stale, recent }]) {
    for (const [name, value] of Object.entries(fields)) {
      if (Object.hasOwn(summary, name))
        throw new ProjectError("invalid_params", `Two project summaries use the field ${name}.`);
      summary[name] = value;
    }
  }
  return toJson(summary);
}

/** One line for a record: its operation's summary when done, else its error message, else its status. */
function recordSummary(project: CsProject, record: ProjectRecord): string {
  return record.status === "done"
    ? summaryOf(project, record)
    : (record.error?.message ?? record.status);
}

/**
 * One line for a finished record: the proposal line of a proposal record, else its operation's summary, else the
 * operation name.
 * @param project - the service.
 * @param record - the record.
 * @param proposals - the project's proposals, for the tool a decision's proposal names; none by default.
 * @returns the line.
 */
export function summaryOf(
  project: CsProject,
  record: ProjectRecord,
  proposals: Record<RecordId, Proposal> = {},
): string {
  return (
    proposalSummary(record, proposals) ??
    specOf(project, record)?.summarize(record) ??
    record.operation ??
    record.kind
  );
}

/**
 * The line of a proposal record, naming tools, never operations:
 * - `proj.propose`: `proposed <tool>: <reason>`;
 * - `proj.proposal_decide`: `accepted proposal <id> of <tool>; it ran as record <record>`, or
 *   `rejected proposal <id> of <tool>; nothing ran` (` of <tool>` only when `proposals` has the proposal).
 * @param record - a record.
 * @param proposals - the project's proposals.
 * @returns the line, or null for any other record.
 */
export function proposalSummary(
  record: ProjectRecord,
  proposals: Record<RecordId, Proposal>,
): string | null {
  if (record.component !== "proj") return null;
  if (record.operation === PROPOSE_OPERATION) {
    const operation = record.params["operation"];
    const tool = typeof operation === "string" ? toolNameOf({ name: operation }) : "a tool";
    return `proposed ${tool}: ${record.intent}`;
  }
  if (record.operation !== DECIDE_OPERATION) return null;
  const { proposal, decision, record: ran } = record.params;
  const id = typeof proposal === "string" ? proposal : "?";
  const operation = Object.values(proposals).find((entry) => entry.id === id)?.operation;
  const of = operation === undefined ? "" : ` of ${toolNameOf({ name: operation })}`;
  if (decision === "rejected") return `rejected proposal ${id}${of}; nothing ran`;
  return typeof ran === "string"
    ? `accepted proposal ${id}${of}; it ran as record ${ran}`
    : `accepted proposal ${id}${of}`;
}

/**
 * @param project - the service.
 * @param record - a record.
 * @returns the registered operation of the record, or undefined for a record of no registered operation.
 */
export function specOf(project: CsProject, record: ProjectRecord): OperationSpec | undefined {
  return project.listOperations().find((candidate) => candidate.name === record.operation);
}

/**
 * A record as `cs_proj_wait` returns it.
 * @param project - the service.
 * @param assets - the asset store.
 * @param record - the record.
 * @returns its ID, status, intent, summary or error, and outputs named by role.
 */
function waitedRecord(project: CsProject, assets: AssetStore, record: ProjectRecord): WaitedRecord {
  return {
    record: record.id,
    status: record.status,
    intent: record.intent,
    summary: recordSummary(project, record),
    outputs: outputsOf(specOf(project, record)?.outputs ?? [], record, assets),
  };
}

/**
 * The text of a `cs_proj_wait` result: per record the line `<status> <record> (<intent>): <summary>`, then one line per
 * output.
 * @param value - the result.
 * @returns the text.
 */
function waitText(value: WaitValue): string {
  return value.records
    .flatMap((entry) => [
      `${entry.status} ${entry.record} (${entry.intent}): ${entry.summary}`,
      ...entry.outputs.map(outputLine),
    ])
    .join("\n");
}

/**
 * The presentation metadata of a write tool's summary: the record the call wrote.
 * @param value - the summary.
 * @returns `{record}`, with `record: ''` when the summary names no record.
 */
function writtenMeta(value: JsonValue): { record: string } {
  const record =
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? value["record"]
      : undefined;
  return { record: typeof record === "string" ? record : "" };
}

/**
 * What a project summary showed, for its `cs_seen` metadata.
 * @param value - a summary of {@link projectSummary}.
 * @returns `{cs_seen}`: the summary's project, its head as the position, and each recent record in its status.
 */
function seenMeta(value: JsonValue): { [SEEN_META_KEY]: JsonValue } {
  // The value was built by `projectSummary`, which has exactly this shape.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const summary = value as {
    project_id: string;
    head: string;
    recent: Array<{ record: string; status: RecordStatus }>;
  };
  const shown: ProjectShown = {
    project: brandString<ProjectId>(summary.project_id),
    at: brandString<RecordId>(summary.head),
    records: Object.fromEntries(summary.recent.map((entry) => [entry.record, entry.status])),
  };
  return { [SEEN_META_KEY]: toJson(shown) };
}

/**
 * The `cs_proj_*` tools.
 * @param project - the service whose methods the tools call.
 * @param deps - the asset store and the reducers' summaries.
 * @returns the tool definitions.
 */
export function projTools(project: CsProject, deps: ProjToolDeps): ToolDefinition[] {
  // Every tool but cs_proj_create finds the project here, so the folder fence is checked here first.
  const projectOf = (exec: ToolRunContext): ProjectId => {
    deps.checkFolder(exec);
    return callProject(project.sessionProject(sessionOf(exec)));
  };
  // The project's current state as the calling session's agent reads it, led by the record a write wrote.
  const summary = (
    exec: ToolRunContext,
    projectId: ProjectId,
    record: RecordId | null = null,
  ): JsonValue =>
    projectSummary(project, deps, projectId, project.getState(projectId), {
      written: record,
      reports: true,
      session: sessionOf(exec),
    });
  // The summary after a write, led by the newest record the call wrote.
  const written = (exec: ToolRunContext, projectId: ProjectId): JsonValue => {
    const [entry] = project.listHistory({ project: projectId, tool_call: exec.callId, limit: 1 });
    return summary(exec, projectId, entry?.record.id ?? null);
  };
  const historyOutput = {
    schema: STATE_SCHEMA,
    render: (_args: unknown, value: JsonValue): ContentBlock[] => [
      { type: "text", text: JSON.stringify(value, null, 1) },
    ],
  };
  const stateOutput = {
    ...historyOutput,
    presentationMeta: (_args: unknown, value: JsonValue): JsonValue => seenMeta(value),
  };
  const writeOutput = {
    ...historyOutput,
    presentationMeta: (_args: unknown, value: JsonValue): JsonValue => ({
      ...writtenMeta(value),
      ...seenMeta(value),
    }),
  };
  return [
    defineTool({
      name: "cs_proj_create",
      description:
        "Make this conversation's folder a project, only when the conversation has no project yet. " +
        "The project's files are kept in the folder's hidden .comfy-studio directory; the other files are left as " +
        "they are. Then do the work with the other cs_ tools.",
      parameters: { title: { type: "string", required: true } },
      output: writeOutput,
      execute: async (args, exec) => {
        deps.checkFolder(exec);
        const bound = project.sessionProject(sessionOf(exec));
        if (bound !== null)
          throw new Error(alreadyProjectMessage(project.openProject(bound).title));
        const folder = deps.chatFolder(sessionOf(exec));
        if (folder === null)
          throw new Error("This conversation has no folder to make a project in.");
        const info = await project.createProject(
          folder,
          args.title,
          originOf(deps, exec, `create project ${args.title}`),
        );
        return written(exec, info.id);
      },
    }),
    defineTool({
      name: "cs_proj_rename",
      description:
        "Rename this conversation's project and read its state. A title that another project uses gets the " +
        'suffix 2, 3, … (such as "Ad 2"); the summary\'s title is the stored one.',
      parameters: { title: { type: "string", required: true } },
      output: stateOutput,
      execute: async (args, exec) => {
        const projectId = projectOf(exec);
        await project.renameProject(projectId, args.title);
        return summary(exec, projectId);
      },
    }),
    defineTool({
      name: "cs_proj_state",
      description:
        "Read the project: the items of each component with their IDs and versions, stale records, " +
        "and recent records.",
      parameters: {},
      output: stateOutput,
      execute: (_args, exec) => Promise.resolve(summary(exec, projectOf(exec))),
    }),
    defineTool({
      name: "cs_proj_history_list",
      description:
        "List the project history, newest first: each step with its operation, status, intent, and place: current " +
        "(the state the project shows), before, or after (a step that cs_proj_redo or cs_proj_undo with to brings back).",
      parameters: {
        limit: {
          type: "integer",
          description: `At most this many records; default ${HISTORY_LIMIT}.`,
        },
        operation: {
          type: "string",
          description: "Only records of this operation, such as proj.create.",
        },
      },
      output: historyOutput,
      execute: (args, exec) => {
        const projectId = projectOf(exec);
        const entries = project.listHistory({
          project: projectId,
          limit: args.limit ?? HISTORY_LIMIT,
          ...(args.operation === undefined ? {} : { operation: args.operation }),
        });
        return Promise.resolve(
          toJson(
            entries.map(({ record, place }) => ({
              record: record.id,
              place,
              operation: record.operation ?? record.kind,
              status: record.status,
              actor: record.actor,
              intent: record.intent,
              outputs: record.outputs,
            })),
          ),
        );
      },
    }),
    defineTool({
      name: "cs_proj_undo",
      description:
        "Move the project back to an earlier state. Without to, go back one step. With to, go to that step of " +
        "cs_proj_history_list, before or after the current one: the project shows its state just after that step. A move adds " +
        "no step. The steps after the current one stay until a new change is made; a new change discards them for good. " +
        "When the user asks to roll back, return to an earlier version or undo several changes, use this tool; never rebuild " +
        "the old state with new edits. A move crosses only steps that your own calls in this conversation made: a move " +
        "across a step of the user (an edit in the app, an accepted proposal) or of another conversation, or across a step " +
        "that only the user decides (a step of a tool that proposes, or of an operation without a tool), is refused, and " +
        "the user makes that move in the app.",
      parameters: {
        to: {
          type: "string",
          description: "A record ID from cs_proj_history_list to go to; omit to go back one step.",
        },
      },
      output: stateOutput,
      execute: async (args, exec) => {
        const projectId = projectOf(exec);
        const to = args.to === undefined ? undefined : brandString<RecordId>(args.to);
        // Checked under the project lock, so no step can land between the check and the move.
        const check = (): void => {
          refuseGuardedMove(project, projectId, to ?? "back", sessionOf(exec));
        };
        await (to === undefined
          ? project.undo(projectId, check)
          : project.moveTo(projectId, to, check));
        return summary(exec, projectId);
      },
    }),
    defineTool({
      name: "cs_proj_redo",
      description:
        "Move the project one step forward again, after an undo. A move adds no step. Bringing back a step that your " +
        "own calls in this conversation did not make, or that only the user decides, is refused, as in cs_proj_undo.",
      parameters: {},
      output: stateOutput,
      execute: async (_args, exec) => {
        const projectId = projectOf(exec);
        await project.redo(projectId, () => {
          refuseGuardedMove(project, projectId, "forward", sessionOf(exec));
        });
        return summary(exec, projectId);
      },
    }),
    defineTool({
      name: "cs_proj_stale_accept",
      description:
        "Accept a stale record as it is: its stale mark and the marks it passed to records made from it go away. " +
        "Call it only when the user accepts an out-of-date result instead of running it again.",
      parameters: {
        record: { type: "string", required: true, description: "The stale record ID." },
      },
      output: writeOutput,
      execute: async (args, exec) => {
        const projectId = projectOf(exec);
        await project.acceptStale(
          projectId,
          brandString<RecordId>(args.record),
          originOf(deps, exec, `accept ${args.record}`),
        );
        return written(exec, projectId);
      },
    }),
    defineTool({
      name: "cs_proj_wait",
      description:
        "Wait until the records you name have finished or failed, then read each one: its status, its summary or " +
        "error, and its outputs.",
      parameters: {
        records: {
          type: "array",
          required: true,
          items: { type: "string" },
          description:
            "The record IDs to wait for: the records a result listed under scheduled, or a record whose status was pending.",
        },
      },
      output: {
        schema: WAIT_SCHEMA,
        render: (_args: unknown, value: WaitValue): ContentBlock[] => [
          { type: "text", text: waitText(value) },
        ],
        presentationMeta: (_args: unknown, value: WaitValue): JsonValue => {
          const shown: ProjectShown = {
            project: brandString<ProjectId>(value.project),
            records: Object.fromEntries(
              // The status was copied from a record, so it is one of the record statuses.
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion
              value.records.map((entry) => [entry.record, entry.status as RecordStatus]),
            ),
          };
          return { [SEEN_META_KEY]: toJson(shown) };
        },
      },
      execute: async (args, exec) => {
        const projectId = projectOf(exec);
        const records = args.records.map((id) => brandString<RecordId>(id));
        if (records.length === 0) throw new Error("Name at least one record ID to wait for.");
        await project.wait(projectId, records);
        const assets = deps.assets();
        return {
          project: projectId,
          records: records.map((id) =>
            waitedRecord(project, assets, project.getRecord(projectId, id)),
          ),
        };
      },
    }),
  ];
}
