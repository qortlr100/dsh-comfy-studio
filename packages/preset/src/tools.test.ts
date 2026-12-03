import { asError, defined, standIn } from "@cs/project/testing/support";
import type { ToolDefinition, ToolRunContext } from "@deepseek-ai/dsh-tools";
import { describe, expect, it } from "vitest";
import { PresetError, PresetStore } from "./store.ts";
import { memoryTables } from "./testing/memory-tables.ts";
import {
  CREATE_DESCRIPTION,
  UPDATE_DESCRIPTION,
  delegationDepth,
  presetTools,
  type PresetToolValue,
} from "./tools.ts";
import { PRESET_LIMITS, PRESET_TOOLS } from "./types.ts";

/** A top-level agent as a tool call sees it: what the tools read of it. */
const TOP_LEVEL = { id: "s1", session: { header: {} }, options: {} };

/** A delegated child agent, at depth 1 in its persisted session header. */
const CHILD = {
  id: "c1",
  session: { header: { delegationDepth: 1 } },
  options: { subagentDepth: 1 },
};

/** The tools on a memory store; a call with an agent is in turn 1 of its session. */
function setup() {
  let next = 0;
  const store = new PresetStore(memoryTables(), {
    newId: () => `id${String(next++).padStart(8, "0")}`,
  });
  const tools = presetTools({ store, turnOf: (exec) => (exec.agent === undefined ? null : "1") });
  const tool = (name: string): ToolDefinition =>
    defined(tools.find((definition) => definition.name === name));
  /** Call a tool as an agent (the top-level agent of session s1 by default), or without one (null). */
  const call = async (
    name: string,
    args: unknown,
    agent: object | null = TOP_LEVEL,
  ): Promise<PresetToolValue> => {
    const exec = standIn<ToolRunContext>({
      callId: "call-1",
      signal: new AbortController().signal,
      ...(agent === null ? {} : { agent }),
    });
    return standIn<PresetToolValue>(await tool(name).execute(args, exec));
  };
  return { store, tool, call };
}

/** The error a promise rejects with. */
async function failureOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return asError(error, Error);
  }
  throw new Error("expected a failure");
}

/** The number of words of a text. */
function words(text: string): number {
  return text.split(/\s+/).filter((word) => word !== "").length;
}

describe("preset tools", () => {
  it("defines both tools with short descriptions", () => {
    const { tool } = setup();
    expect(tool(PRESET_TOOLS.update).description).toBe(UPDATE_DESCRIPTION);
    expect(tool(PRESET_TOOLS.create).description).toBe(CREATE_DESCRIPTION);
    expect(words(UPDATE_DESCRIPTION)).toBeLessThanOrEqual(110);
    expect(words(CREATE_DESCRIPTION)).toBeLessThanOrEqual(110);
    const parameters = standIn<{ required: string[]; properties: Record<string, unknown> }>(
      tool(PRESET_TOOLS.update).parameters,
    );
    expect(parameters.required.toSorted()).toEqual(["note", "preset"]);
    expect(Object.keys(parameters.properties).toSorted()).toEqual([
      "content",
      "description",
      "edits",
      "families",
      "kinds",
      "name",
      "note",
      "preset",
      "roles",
    ]);
  });

  it("gives the chat card the proposal's ID and status, and nothing of the text", async () => {
    const { store, tool, call } = setup();
    const preset = await store.create({ name: "Rules", content: "- one\n" });
    const value = await call(PRESET_TOOLS.update, {
      preset: preset.id,
      edits: [{ old_text: "one", new_text: "two" }],
      note: "why",
    });
    const meta = tool(PRESET_TOOLS.update).output?.presentationMeta?.({}, value);
    expect(meta).toEqual({ proposal: value.proposal, status: "proposed", preset: preset.id });
    expect(store.proposals().map((proposal) => proposal.id)).toContain(value.proposal);
  });

  it("checks the arguments before the store sees them", async () => {
    const { store, call } = setup();
    const preset = await store.create({ name: "Rules", content: "- one\n" });
    expect(
      (await failureOf(call(PRESET_TOOLS.update, { preset: preset.id, content: "x" }))).message,
    ).toContain("note");
    expect(
      (
        await failureOf(
          call(PRESET_TOOLS.update, { preset: preset.id, edits: [{ old_text: "one" }], note: "n" }),
        )
      ).message,
    ).toContain("new_text");
    const both = await failureOf(
      call(PRESET_TOOLS.update, {
        preset: preset.id,
        edits: [{ old_text: "one", new_text: "1" }],
        content: "x",
        note: "n",
      }),
    );
    expect(asError(both, PresetError).code).toBe("invalid_params");
    expect(
      (await failureOf(call(PRESET_TOOLS.create, { name: "N", content: "c", note: "n" }))).message,
    ).toContain("description");
    expect(store.proposals()).toEqual([]);
  });

  it("names a preset by ID, by skill name or by exact name", async () => {
    const { store, call } = setup();
    const preset = await store.create({ name: "Lighting rules", content: "- soft\n" });
    for (const ref of [preset.id, `preset-${preset.id}`, "Lighting rules"]) {
      const value = await call(PRESET_TOOLS.update, { preset: ref, content: ref, note: "n" });
      expect(value.preset).toBe(preset.id);
    }
    const unknown = await failureOf(
      call(PRESET_TOOLS.update, { preset: "preset-nothing00", content: "x", note: "n" }),
    );
    expect(asError(unknown, PresetError).code).toBe("unknown_preset");
    expect(unknown.message).toContain("skill list");
  });

  it("says that a proposal waits, and names it", async () => {
    const { store, call, tool } = setup();
    const preset = await store.create({ name: "Rules", content: "- one\n" });
    const value = await call(PRESET_TOOLS.update, {
      preset: preset.id,
      edits: [{ old_text: "one", new_text: "1" }],
      note: "n",
    });
    expect(value).toMatchObject({ status: "proposed", preset: preset.id, rev: "", auto_left: 0 });
    expect(value.summary).toContain(`waits as proposal ${value.proposal}`);
    expect(value.summary).toContain("nothing has changed yet");
    expect(tool(PRESET_TOOLS.update).output.render({}, value)).toEqual([
      { type: "text", text: value.summary },
    ]);
    const created = await call(PRESET_TOOLS.create, {
      name: "New",
      description: "When new",
      content: "c",
      note: "n",
    });
    expect(created).toMatchObject({ status: "proposed", preset: "" });
    expect(created.summary).toContain('The new preset "New" waits as proposal');
  });

  it("says an automatic change was applied, its rev and the changes left", async () => {
    const { store, call } = setup();
    const preset = await store.create({ name: "Notes", content: "a", auto_improve: true });
    const edit = (from: string, to: string) => ({
      preset: preset.id,
      edits: [{ old_text: from, new_text: to }],
      note: "n",
    });
    const first = await call(PRESET_TOOLS.update, edit("a", "b"));
    const rev = defined(store.get(preset.id)).rev;
    expect(first).toMatchObject({ status: "applied", rev, auto_left: 2 });
    expect(first.summary).toContain("Applied without approval");
    expect(first.summary).toContain(`now rev ${rev}`);
    expect(first.summary).toContain("2 automatic changes of this preset left in this turn");
    await call(PRESET_TOOLS.update, edit("b", "c"));
    const last = await call(PRESET_TOOLS.update, edit("c", "d"));
    expect(last.summary).toContain("0 automatic changes");
    const fallback = await call(PRESET_TOOLS.update, edit("d", "e"));
    expect(fallback.status).toBe("proposed");
    expect(fallback.summary).toContain("for this turn are used up");
    expect(fallback.summary).toContain(`waits as proposal ${fallback.proposal}`);
    const noTurn = await call(PRESET_TOOLS.update, edit("d", "e"), null);
    expect(noTurn.status).toBe("proposed");
    expect(noTurn.summary).toContain("belongs to no chat turn");
    expect(store.proposal(noTurn.proposal)).toMatchObject({ session: null, turn: null });
  });

  it("proposes a delegated agent's change, and one whose depth it cannot read", async () => {
    const { store, call } = setup();
    const preset = await store.create({ name: "Notes", content: "a", auto_improve: true });
    const args = { preset: preset.id, edits: [{ old_text: "a", new_text: "b" }], note: "n" };
    for (const agent of [CHILD, { id: "s2", session: { id: "s2" } }]) {
      const value = await call(PRESET_TOOLS.update, args, agent);
      expect(value.status).toBe("proposed");
      expect(value.summary).toContain(
        "A delegated agent cannot change presets on its own, so this change waits as proposal",
      );
    }
    expect(defined(store.get(preset.id)).content).toBe("a");
    expect((await call(PRESET_TOOLS.update, args)).status).toBe("applied");
  });

  it("says why a change of a long inline preset waits", async () => {
    const { store, call } = setup();
    const preset = await store.create({
      name: "Notes",
      content: "a",
      inline: true,
      auto_improve: true,
    });
    const value = await call(PRESET_TOOLS.update, {
      preset: preset.id,
      edits: [{ old_text: "a", new_text: "a".repeat(PRESET_LIMITS.inlineAutoChars + 1) }],
      note: "n",
    });
    expect(value.status).toBe("proposed");
    expect(value.summary).toContain(
      `over ${String(PRESET_LIMITS.inlineAutoChars)} characters, more than an automatic change may, so it waits as proposal`,
    );
  });

  it("answers a refusal as a tool error with the reason", async () => {
    const { store, call } = setup();
    const preset = await store.create({ name: "Rules", content: "- one\n" });
    const error = await failureOf(
      call(PRESET_TOOLS.update, {
        preset: preset.id,
        edits: [{ old_text: "two", new_text: "2" }],
        note: "n",
      }),
    );
    expect(error.message).toContain("not in the text");
    expect(error.message).toContain(`preset-${preset.id}`);
  });
});

describe("delegationDepth", () => {
  it("reads the larger of the session header's depth and the agent options' depth", () => {
    expect(delegationDepth(TOP_LEVEL)).toBe(0);
    expect(delegationDepth(CHILD)).toBe(1);
    expect(
      delegationDepth({
        session: { header: { delegationDepth: 2 } },
        options: { subagentDepth: 1 },
      }),
    ).toBe(2);
    // A resumed child may come back with fresh options; the header still counts.
    expect(delegationDepth({ session: { header: { delegationDepth: 1 } }, options: {} })).toBe(1);
    expect(delegationDepth({ session: { header: {} }, options: { subagentDepth: 1 } })).toBe(1);
  });

  it("answers null when it cannot read the depth", () => {
    for (const agent of [
      undefined,
      {},
      { session: {} },
      { session: { header: {} } },
      { session: { header: { delegationDepth: -1 } }, options: {} },
      { session: { header: { delegationDepth: "1" } }, options: {} },
      { session: { header: {} }, options: { subagentDepth: 0.5 } },
    ])
      expect(delegationDepth(agent)).toBeNull();
  });
});

describe("preset tools with context tags", () => {
  it("proposes a create with tags and stores them on the proposal", async () => {
    const { store, call } = setup();
    const value = await call(PRESET_TOOLS.create, {
      name: "Shots",
      description: "d",
      content: "c",
      kinds: ["shot"],
      roles: ["planner"],
      note: "n",
    });
    expect(value.status).toBe("proposed");
    expect(store.proposals()[0]).toMatchObject({ kinds: ["shot"], roles: ["planner"] });
  });

  it("makes a call with a tag a proposal even when auto-improve would apply the edits", async () => {
    const { store, call } = setup();
    const preset = await store.create({ name: "Rules", content: "- one\n", auto_improve: true });
    const edits = [{ old_text: "- one", new_text: "- two" }];
    const withTag = await call(PRESET_TOOLS.update, {
      preset: preset.id,
      edits,
      kinds: ["audio"],
      note: "n",
    });
    expect(withTag.status).toBe("proposed");
    expect(store.require(preset.id).content).toBe("- one\n");
    const withEmptyTag = await call(PRESET_TOOLS.update, {
      preset: preset.id,
      edits,
      roles: [],
      note: "n",
    });
    expect(withEmptyTag.status).toBe("proposed");
    const plain = await call(PRESET_TOOLS.update, { preset: preset.id, edits, note: "n" });
    expect(plain.status).toBe("applied");
  });

  it("refuses an unknown tag value", async () => {
    const { store, call } = setup();
    const preset = await store.create({ name: "Rules", content: "c" });
    const error = await failureOf(
      call(PRESET_TOOLS.update, { preset: preset.id, kinds: ["music"], note: "n" }),
    );
    // dsh checks the enum of the schema before the store runs.
    expect(error.message).toContain("kinds");
    expect(store.proposals()).toEqual([]);
  });
});
