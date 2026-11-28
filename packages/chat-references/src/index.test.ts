/**
 * The `csChatReferences` service on a Cordis context with a stand-in `csProject`: the `agent/pre-step` listener adds
 * one message that describes the citations of the user's text, and leaves a step without citations, a rejected step and
 * an expansion that fails alone.
 */
import { Context, type Events } from "@deepseek-ai/cordis";
import type { Agent, ModelSelection, PreStepDecision } from "@deepseek-ai/dsh-agent";
import { createUserMessage, type UserMessage } from "@deepseek-ai/dsh-llm";
import { formatCitation } from "@cs/project/grammar";
import type { ProjectState } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { afterEach, describe, expect, it } from "vitest";
import { BLOCK_HEAD } from "./expand.ts";
import CsChatReferences, { MENTIONS_KIND } from "./index.ts";

const contexts: Context[] = [];

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose();
});

const state = standIn<ProjectState>({ components: { proj: { records: [] } } });

/** What the stand-in `csProject` answers. */
interface Stand {
  /** The project of a session; null for none. */
  project: string | null;
  /** What `describeMention` does. */
  describe: (kind: string, id: string) => Promise<string | null>;
}

/** Mount the service beside a stand-in `csProject`. */
async function start(stand: Partial<Stand> = {}) {
  const context = new Context();
  contexts.push(context);
  const calls: string[] = [];
  const warnings: Array<{ name: string; args: unknown[] }> = [];
  context.logger.exporter({
    export: (message) => {
      if (message.type === "warn") warnings.push({ name: message.name, args: message.args });
    },
  });
  const csProject = {
    sessionProject: (session: string) => {
      calls.push(session);
      return stand.project === undefined ? "p1" : stand.project;
    },
    getState: () => state,
    describeMention: (_state: ProjectState, kind: string, id: string) =>
      stand.describe === undefined
        ? Promise.resolve(`${kind} ${id}: described`)
        : stand.describe(kind, id),
  };
  context.provide("csProject", standIn(csProject));
  const fiber = context.plugin(CsChatReferences, {});
  await fiber.await();
  return {
    context,
    fiber,
    calls,
    warnings,
    /** Run the `agent/pre-step` waterfall for one step of `session`, as the agent loop does. */
    step(
      session: string,
      messages: UserMessage[],
      decide: () => PreStepDecision = () => ({ kind: "enter", messages }),
    ): Promise<PreStepDecision> {
      const agent = standIn<Agent>({ id: session, session: { id: session } });
      return context.waterfall(
        standIn<ThisParameterType<Events["agent/pre-step"]>>(agent),
        "agent/pre-step",
        {
          agent,
          messages,
          turn: 1,
          step: 1,
          signal: new AbortController().signal,
          modelSelection: standIn<ModelSelection>({}),
        },
        () => Promise.resolve(decide()),
      );
    },
  };
}

const userMessage = (text: string): UserMessage =>
  createUserMessage({ content: [{ type: "text", text }], source: { kind: "user" } });

const otherMessage = (text: string): UserMessage =>
  createUserMessage({
    content: [{ type: "text", text }],
    source: {
      kind: "cs-project",
      form: "notice",
      summary: "s",
      shown: { project: standIn("p1"), records: {} },
    },
  });

/** @returns the messages of an `enter` decision. */
function entered(decision: PreStepDecision): UserMessage[] {
  if (decision.kind !== "enter") throw new Error("the step was rejected");
  return decision.messages;
}

describe("the pre-step listener of the chat references", () => {
  it("adds one message after the user's message that describes its citations", async () => {
    const fixture = await start();
    const own = userMessage(`look at ${formatCitation("Plot", "document", "d1")}`);
    const messages = entered(await fixture.step("s1", [own]));
    expect(messages).toHaveLength(2);
    expect(messages[0]).toBe(own);
    const added = messages[1];
    expect(added?.source.kind).toBe(MENTIONS_KIND);
    expect(added?.source).toMatchObject({ form: "snapshot" });
    const text = added?.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("");
    expect(text).toContain(BLOCK_HEAD);
    expect(text).toContain("- Plot (cs:document/d1):");
    expect(text).toContain("  document d1: described");
    expect(fixture.calls).toEqual(["s1"]);
  });

  it("describes the citations of all the user's messages of the step in one message", async () => {
    const fixture = await start();
    const messages = entered(
      await fixture.step("s1", [
        userMessage(formatCitation("A", "document", "d1")),
        userMessage(formatCitation("B", "character", "c1")),
      ]),
    );
    expect(messages).toHaveLength(3);
    expect(messages.filter((message) => message.source.kind === MENTIONS_KIND)).toHaveLength(1);
  });

  it("adds nothing for a step without a citation", async () => {
    const fixture = await start();
    const own = userMessage("no mention here");
    expect(entered(await fixture.step("s1", [own]))).toEqual([own]);
  });

  it("adds nothing for a citation in a message that the user did not write", async () => {
    const fixture = await start();
    const notice = otherMessage(`quoted ${formatCitation("A", "document", "d1")}`);
    expect(entered(await fixture.step("s1", [notice]))).toEqual([notice]);
  });

  it("tells a session without a project that the mentions name nothing", async () => {
    const fixture = await start({ project: null });
    const messages = entered(
      await fixture.step("s1", [userMessage(formatCitation("A", "document", "d1"))]),
    );
    const text = messages[1]?.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("");
    expect(text).toContain("no project yet");
  });

  it("leaves a rejected step alone", async () => {
    const fixture = await start();
    const decision = await fixture.step(
      "s1",
      [userMessage(formatCitation("A", "document", "d1"))],
      () => ({ kind: "reject" }),
    );
    expect(decision).toEqual({ kind: "reject" });
    expect(fixture.calls).toEqual([]);
  });

  it("does not fail the step when the expansion throws", async () => {
    const fixture = await start({ describe: () => Promise.reject(new Error("boom")) });
    const own = userMessage(formatCitation("A", "document", "d1"));
    expect(entered(await fixture.step("s1", [own]))).toEqual([own]);
    expect(fixture.warnings).toHaveLength(1);
    expect(fixture.warnings[0]?.name).toBe("csChatReferences");
    expect(String(fixture.warnings[0]?.args[2])).toContain("boom");
  });

  it("stops listening when the service is disposed", async () => {
    const fixture = await start();
    const own = userMessage(formatCitation("A", "document", "d1"));
    expect(entered(await fixture.step("s1", [own]))).toHaveLength(2);
    await fixture.fiber.dispose();
    expect(entered(await fixture.step("s1", [own]))).toEqual([own]);
  });
});
