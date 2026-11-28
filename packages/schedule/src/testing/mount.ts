/**
 * A mounted stack for the tests of the schedule component: the real project layer and schedule component on one Cordis
 * context, with one project, and the fake schedule service mounted or not as a test says.
 *
 * @module @cs/schedule/testing/mount
 */
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { onTestFinished } from "vitest";
import CsProject from "@cs/project";
import type { OperationToolCall } from "@cs/project";
import type {
  ProjectId,
  ProjectRecord,
  RecordId,
  RunRequest,
  RunResult,
  SessionId,
} from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import {
  MemoryAssets,
  agentOrigin,
  defined,
  standIn,
  tempRoot,
  userOrigin,
} from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import CsSchedule from "../index.ts";
import type { SchedSlice } from "../types.ts";
import { FakeSchedule } from "./fake.ts";

/** What a test says about one call beyond the operation and its params. */
export interface CallOptions {
  /** Call as the agent of a chat turn instead of as the user. */
  agent?: boolean;
  /** Call without a chat session, as a view does. */
  noSession?: boolean;
  /** Call from this chat session instead of `SESSION`. */
  session?: string;
}

/** What a test says about an agent tool call beyond the operation and its params. */
export interface ToolCallOptions {
  /** The calling agent's session; `SESSION` by default. */
  session?: string;
  /** The delegation depth in the agent's session header. */
  headerDepth?: number;
  /** The delegation depth in the agent's options (`subagentDepth`). */
  optionsDepth?: number;
  /** A call without an agent. */
  noAgent?: boolean;
}

/** @returns a promise that settles on a later tick, once services that came or went have taken effect. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * @param call - what a test says about the call.
 * @returns the origin of the call.
 */
function originOf(call: CallOptions) {
  const origin = call.agent === true ? agentOrigin() : userOrigin();
  if (call.noSession === true) return { ...origin, session: null };
  return call.session === undefined
    ? origin
    : { ...origin, session: brandString<SessionId>(call.session) };
}

/**
 * @param call - what a test says about the tool call.
 * @returns the dsh tool call's run context: an agent with the session header and options the depths say.
 */
function execOf(call: ToolCallOptions): OperationToolCall["exec"] {
  if (call.noAgent === true) return standIn<OperationToolCall["exec"]>({});
  return standIn<OperationToolCall["exec"]>({
    agent: {
      options: call.optionsDepth === undefined ? {} : { subagentDepth: call.optionsDepth },
      session: {
        header: call.headerDepth === undefined ? {} : { delegationDepth: call.headerDepth },
      },
    },
  });
}

/**
 * Mount the stack with one project.
 * @param options - `schedule: false` leaves the dsh schedule service unmounted.
 * @returns the handle the tests drive.
 */
export async function mount(options: { schedule?: boolean } = {}) {
  const root = tempRoot();
  const context = new Context();
  onTestFinished(async () => {
    await context.fiber.dispose();
  });
  const services = provideChatServices(context);
  await context
    .plugin(CsProject, {
      projectsFolder: join(root, "projects"),
      cpuConcurrency: 1,
      gpuConcurrency: 1,
      promptSectionOrder: 4900,
    })
    .await();
  context.csProject.registerAssetStore(new MemoryAssets());
  await context.plugin(CsSchedule, {}).await();
  const fake = new FakeSchedule();
  let unmount: (() => void) | null = null;
  const mountSchedule = async (): Promise<void> => {
    unmount ??= context.provide("schedule", standIn(fake));
    await settle();
  };
  if (options.schedule !== false) await mountSchedule();
  const { csProject } = context;
  const project: ProjectId = await chatProject(csProject, services, "Schedules", userOrigin());

  const f = {
    context,
    csProject,
    fake,
    project,
    /** Mount the fake schedule service. */
    mountSchedule,
    /** Unmount the fake schedule service. */
    async unmountSchedule(): Promise<void> {
      unmount?.();
      unmount = null;
      await settle();
    },
    /** The names of the registered operations of the component. */
    operationNames(): string[] {
      return csProject
        .listOperations()
        .map((spec) => spec.name)
        .filter((name) => name.startsWith("sched."));
    },
    /** Call an operation. */
    run(
      operation: string,
      params: Record<string, unknown> = {},
      call: CallOptions = {},
    ): Promise<RunResult> {
      return csProject.run({ ...originOf(call), project, operation, params, inputs: [] });
    },
    /** The agent proposes: the record of `proj.propose`. */
    propose(
      operation: string,
      params: Record<string, unknown>,
      call: { session?: string } = {},
    ): Promise<ProjectRecord> {
      const origin =
        call.session === undefined
          ? agentOrigin()
          : agentOrigin("turn-1", { session: brandString<SessionId>(call.session) });
      return csProject.propose({ ...origin, project, operation, params, inputs: [] });
    },
    /**
     * Prepare an agent's tool call as the agent tool does (`prepareToolCall` of the operation, which may refuse it).
     * @returns the run request the tool would send.
     */
    async toolCall(
      operation: string,
      params: Record<string, unknown> = {},
      call: ToolCallOptions = {},
    ): Promise<RunRequest> {
      const spec = defined(
        csProject.listOperations().find((one) => one.name === operation),
        operation,
      );
      const origin =
        call.session === undefined
          ? agentOrigin()
          : agentOrigin("turn-1", { session: brandString<SessionId>(call.session) });
      const request: RunRequest = { ...origin, project, operation, params, inputs: [] };
      await spec.prepareToolCall?.({
        args: params,
        request,
        state: csProject.getState(project),
        exec: execOf(call),
      });
      return request;
    },
    /** The user decides a proposal. */
    decide(proposal: RecordId, decision: "accept" | "reject") {
      return csProject.decideProposal(project, proposal, decision, userOrigin());
    },
    /** The slice of the current state. */
    slice(): SchedSlice {
      return defined(csProject.getState(project).components.sched, "the sched slice");
    },
    /** A report as the type a test names. */
    // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the test names the report type it expects.
    report<T>(result: RunResult): T {
      return standIn<T>(result.report);
    },
  };
  return f;
}

/** The handle `mount` returns. */
export type Mounted = Awaited<ReturnType<typeof mount>>;
