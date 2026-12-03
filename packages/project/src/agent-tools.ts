/**
 * The agent tools of operations: the shared helper that turns each registered operation into its DSH tool
 * `cs_<operation name with _>`. A tool call is one `run` as the agent: the `reason` argument is the record's intent,
 * `inputs` names assets, versions of the registered reference kinds, or outputs of earlier records by role, and the
 * result names the record, its outputs with their URLs, and the records the call scheduled. Image outputs also reach
 * the model as image blocks through the attachment service. The result's presentation metadata also stores, as
 * `cs_seen` (a `ProjectShown`), the record in the status the result returned, each scheduled record as `pending`, and
 * the newest of them as the position, so the project updates do not repeat them; a read stores none.
 *
 * An operation whose `agent` is `propose` has a tool whose call writes a proposal (`csProject.propose`) instead of
 * running; its result has the status `proposed` and stores the proposal record as `done`. An operation whose `agent`
 * is `none` has no tool (the service registers none). An operation whose `agent` is a function has a tool, which asks
 * the function with the project's current state at each call: `propose` writes a proposal, `run` runs, and `none` is
 * refused by `run` (`agent_not_allowed`). A call of a `background` operation, like a call scheduled behind an
 * unfinished producer, returns its record as `pending`.
 *
 * A call is refused before anything else when its session works outside the folder it was created in (the folder
 * fence), and a call of an operation that is not a read is refused when a registered call guard gives a reason; both
 * refusals (`agent_not_allowed`) come before the operation prepares the call and before any proposal, so nothing is
 * written (the `call-guards` module).
 *
 * The record's turn is the DSH turn number of the calling agent's session, read from the DSH agent registry
 * (`agents.turnBoundaryOf`).
 *
 * Calls the sessions module (held work), the asset store (output types, bytes, URLs), and the
 * service's run, state, record, operation and history reads through {@link AgentToolDeps}. Called by the service,
 * which registers and removes the tools while the DSH `tools` registry is mounted.
 *
 * @module @cs/project/agent-tools
 */
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-agent";
import type { ImageAttachmentRef, ImageMediaType } from "@deepseek-ai/dsh-attachment";
import type {} from "@deepseek-ai/dsh-attachment";
import { brandString } from "@deepseek-ai/dsh-brand";
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import {
  defineTool,
  type ParameterSchemaSpec,
  type ToolDefinition,
  type ToolRunContext,
} from "@deepseek-ai/dsh-tools";
import type {} from "@deepseek-ai/dsh-session-projection";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { refuseForeignFolder } from "./call-guards.ts";
import { callerSession, type CallerSession } from "./dsh-session.ts";
import { splitInputRef } from "./grammar.ts";
import type { AgentCallInfo, OperationSpec } from "./operation-types.ts";
import type { Sessions } from "./sessions.ts";
import { agentCallOf, ProjectError, SEEN_META_KEY } from "./shared.ts";
import type {
  AssetId,
  AssetStore,
  HistoryEntry,
  HistoryQuery,
  OperationOutput,
  ProjectId,
  OperationImage,
  ProjectRecord,
  ProjectState,
  RecordId,
  ProjectShown,
  RecordInputRef,
  RecordOrigin,
  RecordStatus,
  RunRequest,
  RunResult,
  SessionId,
  TurnId,
} from "./types.ts";

/** What the agent tools read and call. */
export interface AgentToolDeps {
  sessions: Sessions;
  /** The project of a chat session, or null while it has none. */
  sessionProject(session: SessionId): ProjectId | null;
  /** The registered asset store; throws when none is registered. */
  assets(): AssetStore;
  /** The service's read of the project's current state, which every write follows. */
  currentState(project: ProjectId): ProjectState;
  /** The registered reference kinds, in registration order. */
  listReferenceKinds(): readonly string[];
  /** The reference kinds that have version `version` of `id` in the state, in registration order. */
  kindsWithVersion(state: ProjectState, id: string, version: number): string[];
  run(request: RunRequest): Promise<RunResult>;
  /** Write a proposal of the call instead of running it; returns the `proj.propose` record. */
  propose(request: RunRequest): Promise<ProjectRecord>;
  getRecord(project: ProjectId, record: RecordId): ProjectRecord;
  listHistory(query: HistoryQuery): HistoryEntry[];
  /** Ask the registered call guards; returns the first reason one gives, or null. */
  guardCall(call: AgentCallInfo): string | null;
}

/** The session of a call without an agent: direct SDK calls. */
const ANONYMOUS_SESSION = "anonymous";

/** The raster formats that can reach the model as image blocks. */
const IMAGE_MEDIA_TYPES: ReadonlySet<string> = new Set<ImageMediaType>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

/** The arguments every operation tool takes besides the operation's params; they never reach the run's params. */
const SHARED_ARGS = ["reason", "inputs", "supersedes", "based_on"] as const;

/** The reference kinds as reference parsing reads them. */
export type ReferenceKindLookup = Pick<AgentToolDeps, "listReferenceKinds" | "kindsWithVersion">;

/** One output of a record in a tool result: its role, asset ID, media type and URL. */
export const OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    role: { type: "string", required: true },
    asset_id: { type: "string", required: true },
    mime: { type: "string", required: true },
    url: { type: "string", required: true },
  },
} as const;

/** The last sentence of the description of a tool whose operation's `agent` is `propose`. */
export const PROPOSE_HINT =
  "Calling this tool does not run it: the call writes a proposal that the user accepts or rejects in the app.";

/** The last sentence of the description of a tool whose operation's `agent` is a function of the project's state. */
export const BY_STATE_HINT =
  "Whether this call runs or only writes a proposal depends on the project's settings; the result's status says which.";

/** The status of the result of a call that wrote a proposal. */
export const PROPOSED = "proposed";

/**
 * The summary of the result of a call that wrote a proposal.
 * @param tool - the tool name.
 * @returns the text.
 */
export function proposedSummary(tool: string): string {
  return (
    `the call of ${tool} waits for the user to accept or reject it in the app; nothing has changed yet. ` +
    "The user's decision reaches you as a project update; do not propose the same call again while it waits."
  );
}

/** The value every operation tool returns to the model. */
const RESULT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    project: {
      type: "string",
      required: true,
      description: "The project of this call; not shown to the model.",
    },
    record: {
      type: "string",
      required: true,
      description: "The record of this call; empty for a read, which writes no record.",
    },
    status: {
      type: "string",
      required: true,
      description:
        "done; pending (scheduled: behind records that have not finished, or for an operation that always runs in " +
        "the background); or proposed (a proposal that the user accepts or rejects; nothing ran).",
    },
    summary: { type: "string", required: true },
    outputs: { type: "array", required: true, items: OUTPUT_SCHEMA },
    scheduled: {
      type: "array",
      required: true,
      items: { type: "string" },
      description: "Records this call scheduled to run later, after the records they wait for.",
    },
    params: { type: "json", required: true, description: "The recorded params." },
    report: {
      type: "json",
      description:
        "What the operation found beyond its outputs: the seed it drew, the metadata it read, an answer.",
    },
    images: {
      type: "array",
      items: { type: "json" },
      description: "Attachment references of the image outputs, shown to you as images.",
    },
  },
} as const;

/** The result value of an operation tool call; a type literal so a validated `JsonValue` can be asserted to it. */
export type OperationToolValue = {
  project: string;
  record: string;
  status: string;
  summary: string;
  outputs: ToolOutput[];
  scheduled: string[];
  params: JsonValue;
  report?: JsonValue;
  images?: JsonValue[];
};

/** One output of a record in a tool result. */
export type ToolOutput = { role: string; asset_id: string; mime: string; url: string };

/**
 * The outputs of a record in a tool result, in the record's order.
 * @param outputs - the record's operation's declared outputs; a record output past them gets the role `output_<index>`.
 * @param record - the record.
 * @param assets - the asset store, for each output's media type and URL.
 * @returns one entry per record output.
 */
export function outputsOf(
  outputs: readonly OperationOutput[],
  record: ProjectRecord,
  assets: AssetStore,
): ToolOutput[] {
  return record.outputs.map((id, index) => ({
    role: outputs[index]?.role ?? `output_${index}`,
    asset_id: id,
    mime: assets.get(id).mime,
    url: assets.url(id),
  }));
}

/**
 * The result line of one output.
 * @param output - the output.
 * @returns `- <role>: <asset ID> (<media type>) <URL>`.
 */
export function outputLine(output: ToolOutput): string {
  return `- ${output.role}: ${output.asset_id} (${output.mime}) ${output.url}`;
}

/**
 * The DSH tool name of an operation: dots become underscores because provider function names allow no dots.
 * @param spec - the operation.
 * @returns `cs_<name with _>`.
 */
export function toolNameOf(spec: Pick<OperationSpec, "name">): string {
  return `cs_${spec.name.replaceAll(".", "_")}`;
}

/**
 * The chat session a tool call belongs to.
 * @param exec - the call.
 * @returns the calling agent's session ID, or the shared anonymous session for a call without an agent.
 */
export function sessionOf(exec: Pick<ToolRunContext, "agent">): SessionId {
  return brandString<SessionId>(exec.agent?.id ?? ANONYMOUS_SESSION);
}

/**
 * The `parent_session` origin field of a call: the top session of its delegation chain, for a delegated session.
 * @param caller - what DSH says about the calling session.
 * @returns `{parent_session}`, or an empty object for a session a delegation did not start.
 */
export function parentSessionOf(
  caller: Pick<CallerSession, "parentSession">,
): Pick<RecordOrigin, "parent_session"> {
  return caller.parentSession === null
    ? {}
    : { parent_session: brandString<SessionId>(caller.parentSession) };
}

/**
 * The agent turn a tool call belongs to: the DSH turn number of the calling agent's session, which the DSH agent
 * registry reads from the session's committed events.
 * @param ctx - a context that may hold the `agents` registry.
 * @param exec - the call.
 * @returns the turn, or null for a call without an agent or outside any turn.
 */
export function turnOf(ctx: Context, exec: Pick<ToolRunContext, "agent">): TurnId | null {
  const session = exec.agent?.session;
  const turn =
    session === undefined ? undefined : ctx.get("agents")?.turnBoundaryOf(session).lastTurn;
  return turn === undefined || turn === 0 ? null : brandString<TurnId>(String(turn));
}

/**
 * Turn one input reference text into a record input reference: the syntax of `splitInputRef`, with the kind of a
 * version found among the registered reference kinds.
 * @param ref - the reference text.
 * @param state - the state the version is looked up in.
 * @param kinds - the registered reference kinds.
 * @returns the reference.
 * @throws ProjectError `invalid_inputs` for `<id>@<n>` that no reference kind, or more than one, has.
 */
export function parseInputRef(
  ref: string,
  state: ProjectState,
  kinds: ReferenceKindLookup,
): RecordInputRef {
  const syntax = splitInputRef(ref);
  if ("asset" in syntax) return { asset: brandString<AssetId>(syntax.asset) };
  if ("record" in syntax)
    return { record: brandString<RecordId>(syntax.record), output: syntax.output };
  const { id, version } = syntax;
  const [kind, ...others] = kinds.kindsWithVersion(state, id, version);
  const known = kinds.listReferenceKinds().join(", ") || "none";
  if (kind === undefined)
    throw new ProjectError(
      "invalid_inputs",
      `Unknown version '${ref}'; reference kinds: ${known}.`,
    );
  if (others.length > 0) {
    throw new ProjectError(
      "invalid_inputs",
      `Version '${ref}' names more than one reference kind: ${[kind, ...others].join(", ")}.`,
    );
  }
  const fields: Record<string, string | number> = { [kind]: id, version };
  // `kind` was checked against the known reference kinds above, and `version` is set, so the fields form a reference.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return fields as RecordInputRef;
}

/**
 * Turn the `inputs` argument of a tool call or a view request into run inputs, checking roles against the operation.
 * @param spec - the operation.
 * @param raw - role → reference text or a list of them; undefined for none.
 * @param state - the state the references are read against.
 * @param kinds - the registered reference kinds.
 * @param callerName - the name the error messages give the call: the tool name for an agent tool call, the operation
 *   name for a view request.
 * @returns the inputs in argument order.
 * @throws Error naming the role and `callerName` for an unknown role, a list on a single role, a non-string reference,
 *   or a missing required role; ProjectError `invalid_inputs` for an unknown or ambiguous version.
 */
export function parseInputs(
  spec: OperationSpec,
  raw: unknown,
  state: ProjectState,
  kinds: ReferenceKindLookup,
  callerName: string,
): RunRequest["inputs"] {
  const inputs: RunRequest["inputs"] = [];
  if (raw !== undefined) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      throw new Error("inputs must be an object of role to reference(s).");
    for (const [role, value] of Object.entries(raw)) {
      // Own keys only: `constructor` or `__proto__` is no role of any operation.
      const input = Object.hasOwn(spec.inputs, role) ? spec.inputs[role] : undefined;
      if (input === undefined) {
        throw new Error(
          `Unknown input role "${role}" for ${callerName}; roles: ${Object.keys(spec.inputs).join(", ") || "none"}.`,
        );
      }
      const refs: unknown[] = Array.isArray(value) ? value : [value];
      if (refs.length > 1 && input.many !== true)
        throw new Error(`Input "${role}" of ${callerName} takes one reference.`);
      for (const ref of refs) {
        if (typeof ref !== "string" || ref === "") {
          throw new Error(
            `Input "${role}" of ${callerName} must be <asset>, <record>#<output>, or <id>@<version>.`,
          );
        }
        inputs.push({ role, ref: parseInputRef(ref, state, kinds) });
      }
    }
  }
  for (const [role, input] of Object.entries(spec.inputs)) {
    if (input.required === true && !inputs.some((entry) => entry.role === role))
      throw new Error(`${callerName} needs input "${role}".`);
  }
  return inputs;
}

/** A JSON copy of a record's params, report, a project summary, or an attachment reference. */
export function toJson(value: object): JsonValue {
  // The value is a plain data object, so its JSON round trip is a JSON value.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

/** A string argument, or undefined when absent or empty. */
export function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * Refuse a call for a reason the model reads.
 * @param reason - why, or null to let the call go on.
 * @throws ProjectError `agent_not_allowed` with the reason as its message.
 */
export function refuseWith(reason: string | null): void {
  if (reason !== null) throw new ProjectError("agent_not_allowed", reason);
}

/**
 * The project a tool call works on: the project of the call's chat session.
 * @param bound - the project the call's chat session is bound to, or null.
 * @returns the bound project.
 * @throws Error telling the model to create a project first when the session has none.
 */
export function callProject(bound: ProjectId | null): ProjectId {
  if (bound === null)
    throw new Error("This conversation has no project yet: call cs_proj_create first.");
  return bound;
}

/**
 * The registered reference kinds as one phrase of agent text, such as "test_location, test_style or test_character".
 * @param kinds - the kinds in registration order.
 * @returns the phrase; empty when no kind is registered.
 */
export function kindListText(kinds: readonly string[]): string {
  return [kinds.slice(0, -1).join(", "), ...kinds.slice(-1)]
    .filter((part) => part !== "")
    .join(" or ");
}

/**
 * The params every operation tool shares, as the model sees them.
 * @param spec - the operation.
 * @param kinds - the registered reference kinds, which the `inputs` text lists.
 * @returns the shared params.
 */
function sharedParams(spec: OperationSpec, kinds: readonly string[]): ParameterSchemaSpec {
  // The `inputs` text names `<id>@<version>` only while a reference kind is registered, such as "a prop version".
  const versionText =
    kinds.length === 0
      ? ""
      : `, or <id>@<version> (a ${kindListText(kinds)} version; cs_proj_state lists IDs)`;
  const roles = Object.entries(spec.inputs).map(
    ([role, input]) =>
      `${role}${input.required === true ? "" : "?"}: ${input.type}` +
      `${input.many === true ? "[]" : ""}${input.versioned === true ? " (<asset> or <id>@<version>)" : ""}`,
  );
  return {
    reason: {
      type: "string",
      required: true,
      description:
        "Why you call this, in the user's words or your own summary; recorded as the intent of the record.",
    },
    ...(Object.keys(spec.inputs).length === 0
      ? {}
      : {
          inputs: {
            type: "object",
            additionalProperties: true,
            description:
              "Input references by role: <asset> (an asset ID), <record>#<output> (an output of an earlier record)" +
              `${versionText}; a list for roles marked []. Roles: ${roles.join("; ")}.`,
          },
        }),
    ...(spec.readOnly === true
      ? {}
      : {
          supersedes: {
            type: "array",
            items: { type: "string" },
            description:
              "Records whose outputs this call replaces, such as an earlier attempt; their consumers become stale.",
          },
          based_on: {
            type: "string",
            description:
              "The record this call is a changed copy of; the variants of one original share it.",
          },
        }),
  };
}

/**
 * The content blocks the model reads for an operation tool result: one text block, then the image outputs.
 * @param value - the result.
 * @param spec - the operation; `omitParamsFromResult` leaves out the `params:` line.
 * @returns the content blocks.
 */
export function formatToolResult(
  value: OperationToolValue,
  spec: Pick<OperationSpec, "omitParamsFromResult">,
): ContentBlock[] {
  const lines = [
    value.record === ""
      ? `${value.status}: ${value.summary}`
      : `${value.status} ${value.record}: ${value.summary}`,
  ];
  lines.push(...value.outputs.map(outputLine));
  if (value.scheduled.length > 0) lines.push(`scheduled: ${value.scheduled.join(", ")}`);
  if (spec.omitParamsFromResult !== true) lines.push(`params: ${JSON.stringify(value.params)}`);
  if (value.report !== undefined) lines.push(`report: ${JSON.stringify(value.report)}`);
  const images = (value.images ?? []).flatMap((image): ContentBlock[] =>
    isImageRef(image) ? [{ type: "image", attachment: image }] : [],
  );
  return [{ type: "text", text: lines.join("\n") }, ...images];
}

/** Whether a JSON value is an attachment reference. */
function isImageRef(value: JsonValue): value is JsonValue & ImageAttachmentRef {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value["attachmentId"] === "string" &&
    typeof value["mediaType"] === "string"
  );
}

/** Builds the DSH tool of an operation and runs its calls. */
export class AgentTools {
  private readonly ctx: Context;
  private readonly deps: AgentToolDeps;

  /**
   * @param ctx - the service context; the attachment service is read from it at call time.
   * @param deps - what the tools read and call.
   */
  constructor(ctx: Context, deps: AgentToolDeps) {
    this.ctx = ctx;
    this.deps = deps;
  }

  /**
   * The DSH tool of an operation.
   * @param spec - the operation.
   * @returns the tool definition.
   */
  define(spec: OperationSpec): ToolDefinition {
    const name = toolNameOf(spec);
    const parameters: ParameterSchemaSpec = {
      ...spec.params,
      ...spec.toolParams,
      ...sharedParams(spec, this.deps.listReferenceKinds()),
    };
    // The description ends with where the operation runs and whether it writes a record or reuses earlier results.
    const hints = [
      spec.resource === "gpu" ? "Uses the GPU." : spec.resource === "cpu" ? "Runs on the CPU." : "",
      spec.readOnly === true
        ? "A read that writes no record."
        : spec.deterministic
          ? "Repeating a call with the same inputs and params reuses the earlier result."
          : "",
      spec.agent === "propose"
        ? PROPOSE_HINT
        : typeof spec.agent === "function"
          ? BY_STATE_HINT
          : "",
    ].filter((hint) => hint !== "");
    return defineTool({
      name,
      description: [spec.description, ...hints].join(" "),
      parameters,
      isConcurrencySafe: (args) => spec.isConcurrencySafe?.(args) === true,
      output: {
        schema: RESULT_SCHEMA,
        render: (_args, value) => formatToolResult(value, spec),
        presentationMeta: (_args, value) => {
          const card = {
            record: value.record,
            tool: spec.name,
            status: value.status,
            outputs: value.outputs,
          };
          if (value.record === "") return card;
          // A record outside the history (a setting, a proposal) leaves the current position where it was, so the
          // result shows no position. A proposal record is `done` when it is written.
          const proposed = value.status === PROPOSED;
          const shown: ProjectShown = {
            project: brandString<ProjectId>(value.project),
            ...(spec.outsideHistory === true || proposed
              ? {}
              : { at: brandString<RecordId>(value.scheduled.at(-1) ?? value.record) }),
            records: {
              // Any other status was copied from a record, so it is one of the record statuses.
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion
              [value.record]: proposed ? "done" : (value.status as RecordStatus),
              ...Object.fromEntries(value.scheduled.map((id) => [id, "pending"])),
            },
          };
          return { ...card, [SEEN_META_KEY]: toJson(shown) };
        },
      },
      execute: (args, exec) => this.call(spec, args, exec),
    });
  }

  /**
   * Run one tool call: refuse it when the session works outside its folder, wait for the session's held work, resolve
   * the project, let the call guards refuse a call that is not a read, resolve the inputs against the project's
   * current state, let the operation prepare the call, run it as the agent, and describe the record.
   */
  private async call(
    spec: OperationSpec,
    args: Record<string, unknown>,
    exec: ToolRunContext,
  ): Promise<OperationToolValue> {
    const { sessions } = this.deps;
    const session = sessionOf(exec);
    const caller = callerSession(this.ctx, exec, (message) => {
      this.ctx.logger("csProject").warn(message);
    });
    refuseWith(refuseForeignFolder(caller));
    await sessions.ready(session);
    const project = callProject(this.deps.sessionProject(session));
    const origin: RecordOrigin = {
      actor: "agent",
      surface: "chat",
      session,
      ...parentSessionOf(caller),
      turn: turnOf(this.ctx, exec),
      tool_call: exec.callId,
      intent: optionalString(args["reason"]) ?? spec.name,
    };
    const state = this.deps.currentState(project);
    // Before the operation prepares the call and before any proposal: a refused call writes nothing.
    if (spec.readOnly !== true) {
      refuseWith(
        this.deps.guardCall({
          operation: spec.name,
          pipelineStage: spec.pipelineStage,
          session: { id: session, presetId: caller.presetId, delegated: caller.delegated },
          state,
        }),
      );
    }
    const toolOnly = new Set<string>([...SHARED_ARGS, ...Object.keys(spec.toolParams ?? {})]);
    const params = Object.fromEntries(Object.entries(args).filter(([key]) => !toolOnly.has(key)));
    // The registry accepts undeclared arguments; one stored in params would end deterministic reuse.
    const undeclared = Object.keys(params).filter((key) => !Object.hasOwn(spec.params, key));
    if (undeclared.length > 0)
      throw new ProjectError(
        "invalid_params",
        `${toolNameOf(spec)} has no argument ${undeclared.join(", ")}.`,
      );
    const basedOn = optionalString(args["based_on"]);
    const supersedes = args["supersedes"];
    const request: RunRequest = {
      ...origin,
      project,
      operation: spec.name,
      params,
      inputs: parseInputs(spec, args["inputs"], state, this.deps, toolNameOf(spec)),
      signal: exec.signal,
      ...(basedOn === undefined ? {} : { based_on: brandString<RecordId>(basedOn) }),
      ...(Array.isArray(supersedes)
        ? { supersedes: supersedes.map((id) => brandString<RecordId>(String(id))) }
        : {}),
    };
    await spec.prepareToolCall?.({ args, request, state, exec });
    if (this.waitsForProducer(project, spec, request.inputs)) request.after = [];
    // A proposing operation writes a proposal for the user instead of running; nothing else changes. An `agent`
    // function decides on the state now; a call it makes `none` goes to `run`, which refuses it as it refuses any
    // agent's call of such an operation.
    const agentCall =
      typeof spec.agent === "function"
        ? agentCallOf(spec, this.deps.currentState(project))
        : (spec.agent ?? "run");
    if (agentCall === "propose") {
      const proposal = await this.deps.propose(request);
      // The params the proposal stores (an operation's `proposed` may add to those of the call) are what the user
      // decides on, so they are what the agent is shown.
      const stored = proposal.params["params"];
      return {
        project,
        record: proposal.id,
        status: PROPOSED,
        summary: proposedSummary(toolNameOf(spec)),
        outputs: [],
        scheduled: [],
        params: toJson(
          typeof stored === "object" && stored !== null && !Array.isArray(stored)
            ? stored
            : request.params,
        ),
      };
    }
    const before = new Set(this.deps.listHistory({ project }).map((entry) => entry.record.id));
    const result = await this.deps.run(request);
    const record = result.record;
    // A read writes no record: its answer is the report, and the pictures it shows.
    if (record === null) {
      const returned = result.images ?? [];
      const shown = await this.shownImages(returned);
      const missing = returned.length - shown.length;
      return {
        project,
        record: "",
        status: "done",
        // The report may speak of pictures: say so when some of them could not be attached.
        summary:
          missing === 0
            ? `${toolNameOf(spec)} answered`
            : `${toolNameOf(spec)} answered; ${String(missing)} of its ${String(returned.length)} pictures could not be attached and are not shown`,
        outputs: [],
        scheduled: [],
        params: toJson(request.params),
        ...(result.report === null ? {} : { report: toJson(result.report) }),
        ...(shown.length === 0 ? {} : { images: shown.map(toJson) }),
      };
    }
    if (record.status === "failed" || record.status === "cancelled") throw failureOf(spec, record);
    // The records this call scheduled: `system` records of the same session that did not exist before the call.
    const scheduled = this.deps
      .listHistory({ project, actor: "system", kind: "operation" })
      .map((entry) => entry.record)
      .filter((other) => !before.has(other.id) && other.session === session)
      .map((other) => other.id)
      .toReversed();
    return await this.valueOf(spec, project, record, scheduled);
  }

  /**
   * Whether an input names the output of a record that has not finished, so the call must be scheduled behind it; an
   * input of one of the operation's `pendingInputRoles` never makes the call wait.
   */
  private waitsForProducer(
    project: ProjectId,
    spec: OperationSpec,
    inputs: RunRequest["inputs"],
  ): boolean {
    return inputs.some((input) => {
      if (!("record" in input.ref) || spec.pendingInputRoles?.includes(input.role) === true)
        return false;
      try {
        return this.deps.getRecord(project, input.ref.record).status !== "done";
      } catch {
        // An unknown record is refused by the run itself, with its own message.
        return false;
      }
    });
  }

  /**
   * Attachment references of the pictures a read returned, when an attachment service is mounted. They are saved in
   * DSH's attachment store, the only place a tool result's image can live; without the service the read's text is all
   * the caller gets. A picture the store refuses is left out.
   */
  private async shownImages(images: OperationImage[]): Promise<ImageAttachmentRef[]> {
    const attachments = this.ctx.get("attachments");
    if (attachments === undefined) return [];
    const refs: ImageAttachmentRef[] = [];
    for (const image of images) {
      try {
        refs.push(
          await attachments.saveImage({
            data: image.data,
            mediaType: image.mediaType,
            ...(image.name === undefined ? {} : { name: image.name }),
          }),
        );
      } catch (error) {
        // The store refuses bytes that are not the declared type, or are too large: the read's text still answers.
        this.ctx
          .logger("csProject")
          .warn(
            "could not attach a picture of a read: %s",
            error instanceof Error ? error.message : String(error),
          );
      }
    }
    return refs;
  }

  /** Attachment references of the image outputs, when an attachment service is mounted. */
  private async imagesOf(outputs: AssetId[]): Promise<ImageAttachmentRef[]> {
    const attachments = this.ctx.get("attachments");
    if (attachments === undefined) return [];
    const assets = this.deps.assets();
    const refs: ImageAttachmentRef[] = [];
    for (const id of outputs) {
      const meta = assets.get(id);
      if (!IMAGE_MEDIA_TYPES.has(meta.mime)) continue;
      refs.push(
        await attachments.saveImage({
          data: assets.read(id),
          // IMAGE_MEDIA_TYPES holds exactly the ImageMediaType values and the check above skipped any other mime.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion
          mediaType: meta.mime as ImageMediaType,
          name: meta.name,
        }),
      );
    }
    return refs;
  }

  /** The result value of a record. */
  private async valueOf(
    spec: OperationSpec,
    project: ProjectId,
    record: ProjectRecord,
    scheduled: RecordId[],
  ): Promise<OperationToolValue> {
    const assets = this.deps.assets();
    const images = record.status === "done" ? await this.imagesOf(record.outputs) : [];
    return {
      project,
      record: record.id,
      status: record.status,
      summary:
        record.status === "done" ? spec.summarize(record) : `${toolNameOf(spec)} ${record.status}`,
      outputs: outputsOf(spec.outputs, record, assets),
      scheduled,
      params: toJson(record.params),
      ...(record.report === undefined ? {} : { report: toJson(record.report) }),
      ...(images.length === 0 ? {} : { images: images.map(toJson) }),
    };
  }
}

/**
 * The error a call reports when its record did not finish `done`: the failure message, or that the turn was stopped.
 * @param spec - the operation.
 * @param record - the record in its final status.
 * @returns the error.
 */
function failureOf(spec: OperationSpec, record: ProjectRecord): Error {
  if (record.error?.code === "stopped")
    return new Error(`${toolNameOf(spec)} was stopped before it finished.`);
  return new Error(record.error?.message ?? `${toolNameOf(spec)} ${record.status}`);
}
