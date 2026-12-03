/**
 * The operation spec and the parsed agent tool call of an operation. Both use DSH tool types
 * (`@deepseek-ai/dsh-tools`), so they live apart from `types.ts`, which is the client face `@cs/project/types` and
 * imports no host module.
 *
 * @module @cs/project/operation-types
 */
import type { ParameterSchemaSpec, ToolRunContext } from "@deepseek-ai/dsh-tools";
import type {
  AgentCall,
  OperationContext,
  OperationInput,
  OperationOutput,
  OperationResult,
  ProjectRecord,
  ProjectState,
  RecordId,
  RecordInputRef,
  RunRequest,
  SessionId,
} from "./types.ts";

/**
 * Which stage of the production pipeline a call of an operation is: `production` makes a result (an image, a sound, a
 * render), `review` judges results. Call guards read it; Project itself gives it no meaning.
 */
export type PipelineStage = "production" | "review";

/**
 * An agent's call of an operation as a call guard sees it: after Project found the session's project and before it
 * prepares the call or writes a proposal.
 */
export interface AgentCallInfo {
  /** The operation's name, such as `gen.run`. */
  operation: string;
  /** The operation's declared stage, or undefined when it declares none. */
  pipelineStage: PipelineStage | undefined;
  /** The calling chat session. */
  session: {
    /** The session's ID; the shared anonymous session for a call without an agent. */
    id: SessionId;
    /** The agent preset the session runs now, or null when DSH does not say (no preset service, no session). */
    presetId: string | null;
    /** Whether a delegation started the session (a subagent). */
    delegated: boolean;
  };
  /** The project's current state, which the call would write after. */
  state: ProjectState;
}

/**
 * A rule another plugin registers with `csProject.registerCallGuard`. It runs for every agent tool call of an operation
 * that is not a read.
 * @param call - the call.
 * @returns null to let the call go on, or why it is refused: one or two English sentences the model reads as the tool
 *   error, so they say what to do instead. A refused call is refused with `agent_not_allowed` and writes nothing, not
 *   even a proposal. It must stay fast and must not call `csProject`.
 */
export type AgentCallGuard = (call: AgentCallInfo) => string | null;

/** The fields of a call (`RunRequest` or resumed `ProjectRecord`) that `OperationSpec.resourceKey` reads. */
export interface ResourceKeyCall {
  params: Record<string, unknown>;
  inputs: ReadonlyArray<{ role: string; ref: RecordInputRef }>;
}

/**
 * One agent tool call of an operation, after Project parsed it and before Project runs it. An operation's
 * `prepareToolCall` receives it.
 */
export interface OperationToolCall {
  /** The tool arguments as the model sent them, including the operation's `toolParams`. */
  args: Record<string, unknown>;
  /** The run request Project will send; `prepareToolCall` may change its `params` and `inputs`. */
  request: RunRequest;
  /** The project's current state, which the inputs were parsed against. */
  state: ProjectState;
  /** The DSH tool call: the calling agent, the call ID and the stop signal. */
  exec: ToolRunContext;
}

/**
 * An operation a component implements and registers with `csProject.registerOperation`. Each operation is run only
 * through `csProject.run`. The spec also declares the operation's agent tool and form in a view: `description`, `inputs`,
 * `outputs` and `summarize`.
 */
export interface OperationSpec {
  /** `<component key>.<verb>` or `<component key>.<object>_<verb>`, for example `asset.tag_add`. */
  name: string;
  /** The owning component's key; it equals the part of `name` before the dot. */
  component: string;
  /** The version of the parameter schema, written to each record's `operation_version`. */
  version: string;
  /** What the operation does, for the model (its tool description) and the form in a view. */
  description: string;
  /** The name that views show for the operation; Project only stores it. */
  label?: string;
  /** The parameter schema in the DSH tool parameter format; the runner validates `params` against it. */
  params: ParameterSchemaSpec;
  /** The input roles the operation accepts; the runner refuses an input with any other role. */
  inputs: Record<string, OperationInput>;
  /**
   * Additional input references derived from the call's parameters against the state (such as `from` documents or
   * named `characters`), merged without duplicates after `request.inputs` before input resolution and `precondition`.
   */
  deriveInputs?(
    params: Record<string, unknown>,
    state: ProjectState,
    inputs: ReadonlyArray<{ role: string; ref: RecordInputRef }>,
  ): Array<{ role: string; ref: RecordInputRef }>;
  /**
   * Input roles whose `{record, output}` reference may name a record that has not finished `done`. The runner and the
   * scheduler do not wait for those producers and do not fail the record on a null `resolved_asset` for those roles;
   * the record's current form fills `resolved_asset` when the producer is done, and a failed producer leaves it null.
   */
  pendingInputRoles?: string[];
  /** The outputs, in the order `execute` returns them. */
  outputs: OperationOutput[];
  /** Whether identical inputs and parameters always give identical outputs; the runner then reuses earlier outputs. */
  deterministic: boolean;
  /** The scheduler's concurrency class: `gpu` and `cpu` calls share a configured limit each; `none` is unlimited. */
  resource: "none" | "cpu" | "gpu";
  /**
   * Optional dynamic slot key within the `gpu` resource class (for example `gpu:comfy/<target>`). Calls returning the
   * same non-empty key share `gpuPerTargetConcurrency` (default 1) while all running `gpu` calls together respect
   * `gpuTotalConcurrency` (default 4). When omitted or returning `null`, the call uses the untargeted `gpu` bucket
   * (`gpuConcurrency`). On a resumed execution after a restart, `checkpoint` holds the saved checkpoint.
   */
  resourceKey?(request: ResourceKeyCall, state: ProjectState, checkpoint?: unknown): string | null;
  /** A read: the runner writes no record and takes no lock. */
  readOnly?: boolean;
  /**
   * Which stage of the production pipeline a call of this operation is, for the call guards
   * (`csProject.registerCallGuard`); omit it for an operation that belongs to no stage. Registration refuses it on a
   * `readOnly` operation (`invalid_params`), whose calls no guard sees.
   */
  pipelineStage?: PipelineStage;
  /**
   * What an agent's call of the operation's tool does; a function is asked with the project's current state at each
   * call (`agentCallOf`). `run` (the default) runs the operation at once. `propose` writes a proposal that the user
   * accepts or rejects; the operation runs only when the user accepts, as the user. `none` gives agents no tool; an
   * operation whose `agent` is a function always has one, and a call that the state makes `none` is refused. `run`
   * and `check` refuse a request with actor `agent` when the call is `propose` or `none` (`agent_not_allowed`), and
   * registration refuses `propose` or a function on a `readOnly` operation (`invalid_params`).
   */
  agent?: AgentCall | ((state: ProjectState) => AgentCall);
  /**
   * The params a proposal of this call stores, from the params of the call and the state it was checked against:
   * what the operation wants an accepted proposal to know about the moment it was proposed (the values it would
   * replace, so that the accepted call can leave alone what the user changed since, and a view can show before and
   * after). `propose` calls it after the call passed its checks and checks the returned params the same way; a
   * `ProjectError` it throws refuses the proposal. Without it a proposal stores the params as given. `inputs` are the
   * call's inputs as given (role and reference, not resolved), for a hook that stores something only when an input
   * of some role is there.
   */
  proposed?(
    params: Record<string, unknown>,
    state: ProjectState,
    inputs: ReadonlyArray<{ role: string }>,
  ): Record<string, unknown>;
  /**
   * Always scheduled: `run` writes the record as `pending` and returns at once, as for a request with `after: []`; the
   * scheduler executes it within the resource limits, without the request's stop signal (`csProject.cancel` stops it).
   * Registration refuses it on a `readOnly` or an `outsideHistory` operation (`invalid_params`).
   */
  background?: boolean;
  /**
   * Whether a record of this operation that was running when the host stopped is executed again after a restart,
   * instead of ending `cancelled`. While it runs, `execute` saves where it has got with `context.saveCheckpoint`; at
   * the next start the record stays `running` and waits, and once this operation is registered (with the same
   * `version`) the runner calls `execute` again for the same record with that value as `context.checkpoint`. A record
   * without a readable checkpoint ends `cancelled` at start as for any other operation, and so does one whose
   * operation is not registered within the service's grace period. Ignored on a `readOnly` operation, which writes no
   * record.
   */
  resumable?: boolean;
  /** Whether this call may overlap other agent tool calls; the provider must own resource reservation. */
  isConcurrencySafe?(params: Record<string, unknown>): boolean;
  /**
   * A durable setting outside the undo history, such as a conversation's default workflow: the runner writes the record
   * after the current position without making it a step, so the call discards no step and cancels no record, and
   * undo, redo and moves never change its effect. The owning reducer receives every such record of the project, in
   * write order, after the history list up to the current position.
   */
  outsideHistory?: boolean;
  /**
   * The records a call of this operation replaces; the runner adds them to the record's `supersedes`.
   * @param params - the call's parameters.
   * @param state - the project's current state, which the call writes after.
   * @returns the replaced records; omit the function for operations that replace nothing by themselves.
   */
  supersedes?(params: Record<string, unknown>, state: ProjectState): RecordId[];
  /**
   * The record a call of this operation is a changed copy of, for a call whose caller names no `based_on`.
   * @param params - the call's parameters.
   * @param state - the project's current state, which the call writes after.
   * @returns the record, or null for none; omit the function for operations whose calls copy no record by themselves.
   */
  basedOn?(params: Record<string, unknown>, state: ProjectState): RecordId | null;
  /**
   * One line for a chat card or a card in a view.
   * @param record - a finished record of this operation.
   * @returns the line.
   */
  summarize(record: ProjectRecord): string;
  /**
   * Whether the agent tool's model-visible result leaves out its `params:` line. Set it for an operation whose params
   * are the model's own long arguments, which the model's tool call already holds; the logged result value keeps
   * `params`.
   */
  omitParamsFromResult?: boolean;
  /** Tool-only arguments besides `params`; Project removes them from the run request's params before `prepareToolCall`. */
  toolParams?: ParameterSchemaSpec;
  /**
   * Check or change an agent tool call before Project runs it, for example to turn a tool-only argument into an input.
   * @param call - the parsed call; throw to refuse it with the error's message.
   */
  prepareToolCall?(call: OperationToolCall): Promise<void>;
  /**
   * Refuse a call of any caller before Project writes a record, for a rule the operation itself enforces (a run
   * needs a reference image). The runner calls it under the project lock, after the params and inputs are valid, so
   * it must stay fast and must never call `csProject.run`.
   * @param request - the call.
   * @param state - the project's current state, which the call writes after (or reads, for a read-only operation).
   * @throws Error that rejects `run` unchanged; nothing is written.
   */
  precondition?(request: RunRequest, state: ProjectState): Promise<void>;
  /**
   * Run the operation. A throw fails the record with the error's message and the code `operation_failed`, or the
   * code of a thrown `OperationFailure`.
   * @param context - the record, resolved inputs, parameters, state, and asset storage.
   * @returns the outputs and the report.
   */
  execute(context: OperationContext): Promise<OperationResult>;
}
