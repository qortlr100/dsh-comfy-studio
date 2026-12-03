/**
 * The checks before an agent's tool call: the call guards other plugins register (order, disposal, a refusal before any
 * record or proposal, reads not guarded, a throwing guard refuses), the facts a guard gets about the calling DSH
 * session, and the folder fence on the operation tools and on `cs_proj_*`.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { SystemPrompt } from "@deepseek-ai/dsh-system-prompt";
import type { ToolExecutionResult } from "@deepseek-ai/dsh-tools";
import { afterEach, describe, expect, it } from "vitest";
import CsProject, {
  GUARD_FAILED,
  GUARD_REFUSED,
  refuseForeignFolder,
  type AgentCallInfo,
  type OperationSpec,
  type ProjectId,
} from "./index.ts";
import { CallGuards } from "./call-guards.ts";
import { MemoryAssets, STAND_IN_COMPONENTS, standIn, tempRoot } from "./testing/support.ts";
import {
  callTool,
  chatProject,
  mountTools,
  provideChatServices,
  type TestChatServices,
} from "./testing/workspaces.ts";

const contexts: Context[] = [];

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose();
});

/** What the stand-in DSH services and sessions answer, by session ID. */
interface DshFacts {
  /** The preset `agentPresets.presetForSession` answers. */
  presets: Map<string, string>;
  /** The folder `workingDirectory.get` answers; the header's folder when absent. */
  working: Map<string, string>;
  /** Sessions whose header says a delegation started them. */
  delegated: Set<string>;
  /** The `parentSession` a delegated session's header names. */
  parents: Map<string, string>;
}

interface Fixture {
  context: Context;
  project: CsProject;
  services: TestChatServices;
  facts: DshFacts;
  /** Run one tool as the agent of chat session `session` (`s1` by default). */
  call(name: string, args: Record<string, unknown>, session?: string): Promise<ToolExecutionResult>;
}

/**
 * Mount the DSH tool registry, `csProject`, and stand-ins of the DSH preset registry and working-directory service.
 * @param dshServices - whether the two stand-in services are mounted.
 * @returns the fixture.
 */
async function start(dshServices = true): Promise<Fixture> {
  const root = tempRoot();
  const context = new Context();
  contexts.push(context);
  const services = provideChatServices(context);
  const facts: DshFacts = {
    presets: new Map(),
    working: new Map(),
    delegated: new Set(),
    parents: new Map(),
  };
  // Each stand-in session carries the header the chat stand-in records for it.
  const headerOf = (id: string): { cwd?: string; origin?: "subagent"; parentSession?: string } => ({
    ...(services.chats.get(id)?.header.cwd === undefined
      ? {}
      : { cwd: services.chats.get(id)?.header.cwd }),
    ...(facts.delegated.has(id) ? { origin: "subagent" as const } : {}),
    ...(facts.parents.has(id) ? { parentSession: facts.parents.get(id) } : {}),
  });
  if (dshServices) {
    context.provide(
      "agentPresets",
      standIn({
        presetForSession: (session: { id: string }) => facts.presets.get(session.id) ?? null,
      }),
    );
    context.provide(
      "workingDirectory",
      standIn({
        get: (session: { id: string; header: { cwd?: string } }) =>
          facts.working.get(session.id) ?? session.header.cwd ?? "/default",
      }),
    );
  }
  context.provide("agents", standIn({ turnBoundaryOf: () => ({ lastTurn: 0 }) }));
  await context.plugin(SystemPrompt, {}).await();
  await mountTools(context);
  await context
    .plugin(CsProject, {
      projectsFolder: join(root, "projects"),
      cpuConcurrency: 4,
      gpuConcurrency: 1,
      promptSectionOrder: 4900,
    })
    .await();
  context.csProject.registerAssetStore(new MemoryAssets());
  for (const key of STAND_IN_COMPONENTS) context.csProject.registerComponent(key);
  let calls = 0;
  return {
    context,
    project: context.csProject,
    services,
    facts,
    call(name, args, session = "s1") {
      calls += 1;
      const agent = { id: session, session: { id: session, header: headerOf(session) } };
      return callTool(context, `call-${calls}`, name, args, agent);
    },
  };
}

/** The record origin of a project the tests create. */
const CREATE = {
  actor: "user" as const,
  surface: "api" as const,
  session: null,
  turn: null,
  tool_call: null,
  intent: "create",
};

/**
 * An operation with test defaults that writes a record and makes nothing.
 * @param overrides - the fields to set; `name` and `component` are required.
 * @returns the spec, and how many times it ran.
 */
function operation(overrides: Partial<OperationSpec> & Pick<OperationSpec, "name" | "component">): {
  spec: OperationSpec;
  runs: () => number;
} {
  let runs = 0;
  return {
    runs: () => runs,
    spec: {
      version: "1",
      description: "A test operation.",
      params: { prompt: { type: "string" } },
      inputs: {},
      outputs: [],
      deterministic: false,
      resource: "none",
      summarize: () => "ran",
      execute: () => {
        runs += 1;
        return Promise.resolve({ outputs: [] });
      },
      ...overrides,
    },
  };
}

/** The message of a refused call. */
function refusal(result: ToolExecutionResult): string {
  if (!result.isError) throw new Error("The call was not refused.");
  return result.error.message;
}

/** A project whose folder chat session `s1` runs in. */
function boundProject(fixture: Fixture, session = "s1"): Promise<ProjectId> {
  return chatProject(fixture.project, fixture.services, "demo", CREATE, session);
}

describe("call guards", () => {
  it("asks the guards in registration order, takes the first reason, and stops asking a removed guard", () => {
    const warnings: string[] = [];
    const guards = new CallGuards((message) => warnings.push(message));
    const asked: string[] = [];
    const call = standIn<AgentCallInfo>({ operation: "gen.run" });
    const removeFirst = guards.register(() => {
      asked.push("first");
      return null;
    });
    const removeSecond = guards.register(() => {
      asked.push("second");
      return "Second says no.";
    });
    guards.register(() => {
      asked.push("third");
      return "Third says no.";
    });
    expect(guards.refusal(call)).toBe("Second says no.");
    expect(asked).toEqual(["first", "second"]);
    removeSecond();
    removeSecond();
    removeFirst();
    expect(guards.size).toBe(1);
    expect(guards.refusal(call)).toBe("Third says no.");
    expect(warnings).toEqual([]);
  });

  it("refuses with a fixed sentence when a guard throws or gives an empty reason, and logs the throw", () => {
    const warnings: string[] = [];
    const guards = new CallGuards((message) => warnings.push(message));
    const call = standIn<AgentCallInfo>({ operation: "gen.run" });
    const remove = guards.register(() => {
      throw new Error("broken rule");
    });
    expect(guards.refusal(call)).toBe(GUARD_FAILED);
    expect(warnings).toEqual(["a call guard threw on gen.run: broken rule"]);
    remove();
    guards.register(() => "  ");
    expect(guards.refusal(call)).toBe(GUARD_REFUSED);
  });

  it("gives a guard the operation, its stage, the session's preset and delegation, and the state", async () => {
    const fixture = await start();
    fixture.project.registerOperation(
      operation({ name: "asset.make", component: "asset", pipelineStage: "production" }).spec,
    );
    fixture.project.registerOperation(operation({ name: "asset.note", component: "asset" }).spec);
    const projectId = await boundProject(fixture);
    fixture.facts.presets.set("s1", "cs-writer");
    fixture.facts.delegated.add("s1");
    const seen: AgentCallInfo[] = [];
    fixture.project.registerCallGuard((call) => {
      seen.push(call);
      return null;
    });
    await fixture.call("cs_asset_make", { reason: "make", prompt: "a" });
    fixture.facts.presets.delete("s1");
    fixture.facts.delegated.delete("s1");
    await fixture.call("cs_asset_note", { reason: "note", prompt: "b" });
    expect(seen).toMatchObject([
      {
        operation: "asset.make",
        pipelineStage: "production",
        session: { id: "s1", presetId: "cs-writer", delegated: true },
        state: { project: { id: projectId } },
      },
      {
        operation: "asset.note",
        pipelineStage: undefined,
        session: { id: "s1", presetId: null, delegated: false },
      },
    ]);
  });

  it("writes the top session of a delegation chain as the parent_session of a delegated call's record and proposal", async () => {
    const fixture = await start();
    fixture.project.registerOperation(operation({ name: "asset.make", component: "asset" }).spec);
    fixture.project.registerOperation(
      operation({ name: "asset.delete", component: "asset", agent: "propose" }).spec,
    );
    const projectId = await boundProject(fixture);
    // s1 is the child of "mid", itself the child of the chat "top" the user reads.
    const folder = fixture.services.chats.get("s1")?.header.cwd ?? "";
    fixture.services.chats.open("mid", folder);
    fixture.services.chats.setHeader("mid", { origin: "subagent", parentSession: "top" });
    fixture.services.chats.open("top", folder);
    fixture.facts.delegated.add("s1");
    fixture.facts.parents.set("s1", "mid");
    await fixture.call("cs_asset_make", { reason: "make", prompt: "a" });
    const proposed = await fixture.call("cs_asset_delete", { reason: "delete" });
    expect(proposed.isError).toBe(false);
    // A header that names a parent without a delegation's origin (an ordinary fork) has no parent session.
    fixture.facts.delegated.delete("s1");
    await fixture.call("cs_asset_make", { reason: "make", prompt: "b" });
    const made = fixture.project
      .listRecords(projectId)
      .filter((record) => record.operation === "asset.make");
    expect(made.map((record) => [record.session, record.parent_session])).toEqual([
      ["s1", "top"],
      ["s1", undefined],
    ]);
    expect(Object.hasOwn(made[1] ?? {}, "parent_session")).toBe(false);
    const [proposal] = Object.values(fixture.project.getState(projectId).components.proj.proposals);
    expect(proposal).toMatchObject({ session: "s1", parent_session: "top", status: "pending" });
  });

  it("refuses a call a guard refuses before it runs or proposes, writes nothing, and lets it through once removed", async () => {
    const fixture = await start();
    const made = operation({ name: "asset.make", component: "asset", pipelineStage: "production" });
    const deleted = operation({ name: "asset.delete", component: "asset", agent: "propose" });
    fixture.project.registerOperation(made.spec);
    fixture.project.registerOperation(deleted.spec);
    const projectId = await boundProject(fixture);
    const records = fixture.project.listRecords(projectId).length;
    let prepared = 0;
    fixture.project.registerOperation(
      operation({
        name: "asset.prepared",
        component: "asset",
        prepareToolCall: () => {
          prepared += 1;
          return Promise.resolve();
        },
      }).spec,
    );
    const remove = fixture.project.registerCallGuard((call) =>
      call.operation === "asset.prepared" || call.pipelineStage === "production"
        ? "Your role does not make results; ask the producer."
        : call.operation === "asset.delete"
          ? "Deleting is not your job."
          : null,
    );
    expect(refusal(await fixture.call("cs_asset_make", { reason: "make" }))).toBe(
      "Your role does not make results; ask the producer.",
    );
    expect(refusal(await fixture.call("cs_asset_delete", { reason: "delete" }))).toBe(
      "Deleting is not your job.",
    );
    expect(refusal(await fixture.call("cs_asset_prepared", { reason: "prepare" }))).toBe(
      "Your role does not make results; ask the producer.",
    );
    // No record, no proposal, no preparation, no run.
    expect(fixture.project.listRecords(projectId)).toHaveLength(records);
    expect(prepared).toBe(0);
    expect(made.runs()).toBe(0);
    remove();
    const result = await fixture.call("cs_asset_make", { reason: "make" });
    expect(result.isError).toBe(false);
    expect(made.runs()).toBe(1);
    const proposed = await fixture.call("cs_asset_delete", { reason: "delete" });
    expect(proposed.isError ? null : proposed.value).toMatchObject({ status: "proposed" });
  });

  it("refuses when a guard throws, and never asks a guard about a read", async () => {
    const fixture = await start();
    fixture.project.registerOperation(operation({ name: "asset.make", component: "asset" }).spec);
    fixture.project.registerOperation(
      operation({ name: "inspect.asset", component: "inspect", readOnly: true }).spec,
    );
    await boundProject(fixture);
    const asked: string[] = [];
    fixture.project.registerCallGuard((call) => {
      asked.push(call.operation);
      throw new Error("broken rule");
    });
    expect(refusal(await fixture.call("cs_asset_make", { reason: "make" }))).toBe(GUARD_FAILED);
    const read = await fixture.call("cs_inspect_asset", { reason: "look" });
    expect(read.isError).toBe(false);
    expect(asked).toEqual(["asset.make"]);
  });

  it("refuses to register a pipeline stage on a read", async () => {
    const fixture = await start();
    expect(() =>
      fixture.project.registerOperation(
        operation({
          name: "inspect.asset",
          component: "inspect",
          readOnly: true,
          pipelineStage: "review",
        }).spec,
      ),
    ).toThrow("Operation inspect.asset is a read, which no call guard sees");
  });

  it("asks guards with no preset and no delegation while DSH has no preset service", async () => {
    const fixture = await start(false);
    fixture.project.registerOperation(operation({ name: "asset.make", component: "asset" }).spec);
    await boundProject(fixture);
    const seen: AgentCallInfo["session"][] = [];
    fixture.project.registerCallGuard((call) => {
      seen.push(call.session);
      return null;
    });
    expect((await fixture.call("cs_asset_make", { reason: "make" })).isError).toBe(false);
    expect(seen).toEqual([{ id: "s1", presetId: null, delegated: false }]);
  });
});

describe("folder fence", () => {
  it("refuses only when both folders are known and differ, and tells a delegated agent to be started without cwd", () => {
    expect(refuseForeignFolder({ startedIn: "/p", workingIn: "/p", delegated: true })).toBeNull();
    expect(refuseForeignFolder({ startedIn: null, workingIn: "/p", delegated: true })).toBeNull();
    expect(refuseForeignFolder({ startedIn: "/p", workingIn: null, delegated: false })).toBeNull();
    const child = refuseForeignFolder({ startedIn: "/p", workingIn: "/other", delegated: true });
    expect(child).toContain("This conversation works in /other");
    expect(child).toContain("started in its project's folder /p");
    expect(child).toContain("A delegated agent must be started without cwd");
    const own = refuseForeignFolder({ startedIn: "/p", workingIn: "/other", delegated: false });
    expect(own).toContain("This conversation works in /other");
    expect(own).not.toContain("without cwd");
  });

  it("refuses every cs_* tool, reads and cs_proj_* included, of a session working outside its folder", async () => {
    const fixture = await start();
    const made = operation({ name: "asset.make", component: "asset" });
    fixture.project.registerOperation(made.spec);
    fixture.project.registerOperation(
      operation({ name: "inspect.asset", component: "inspect", readOnly: true }).spec,
    );
    const projectId = await boundProject(fixture);
    const elsewhere = join(tempRoot(), "elsewhere");
    mkdirSync(elsewhere);
    fixture.facts.working.set("s1", elsewhere);
    fixture.facts.delegated.add("s1");
    const records = fixture.project.listRecords(projectId).length;
    for (const [tool, args] of [
      ["cs_asset_make", { reason: "make" }],
      ["cs_inspect_asset", { reason: "look" }],
      ["cs_proj_state", {}],
      ["cs_proj_undo", {}],
      ["cs_proj_create", { title: "other" }],
    ] as const) {
      const message = refusal(await fixture.call(tool, args));
      expect(message).toContain(`This conversation works in ${elsewhere}`);
      expect(message).toContain("A delegated agent must be started without cwd");
    }
    expect(made.runs()).toBe(0);
    expect(fixture.project.listRecords(projectId)).toHaveLength(records);
    // Back in its own folder, the same session works again.
    fixture.facts.working.delete("s1");
    expect((await fixture.call("cs_asset_make", { reason: "make" })).isError).toBe(false);
    expect((await fixture.call("cs_proj_state", {})).isError).toBe(false);
  });

  it("lets every call through while DSH has no working-directory service", async () => {
    const fixture = await start(false);
    fixture.project.registerOperation(operation({ name: "asset.make", component: "asset" }).spec);
    await boundProject(fixture);
    expect((await fixture.call("cs_asset_make", { reason: "make" })).isError).toBe(false);
    expect((await fixture.call("cs_proj_state", {})).isError).toBe(false);
  });
});
