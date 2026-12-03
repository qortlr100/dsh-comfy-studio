import { Context, type Events } from "@deepseek-ai/cordis";
import type { Agent, ModelSelection, PreStepDecision } from "@deepseek-ai/dsh-agent";
import { createUserMessage, type UserMessage } from "@deepseek-ai/dsh-llm";
import type { SkillRegistration } from "@deepseek-ai/dsh-skill";
import { defined, standIn } from "@cs/project/testing/support";
import { afterEach, describe, expect, it } from "vitest";
import {
  DECISIONS_HEAD,
  DECISIONS_KIND,
  NOTES_MARK,
  decisionsMessage,
  decisionsText,
  planSkills,
  presetSection,
  registerDecisionMessages,
  registerPresetSkills,
  skillDescription,
  skillOf,
} from "./agent-context.ts";
import { PresetStore } from "./store.ts";
import { memoryTables } from "./testing/memory-tables.ts";
import { PRESET_LIMITS, type Preset, type PresetProposal } from "./types.ts";

const contexts: Context[] = [];

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose();
});

/** A preset with every field. */
function preset(fields: Partial<Preset> = {}): Preset {
  return {
    id: "p000000001",
    name: "Rules",
    description: "Always",
    content: "- one\n",
    enabled: true,
    inline: false,
    auto_improve: false,
    rev: "0a1b2c3d",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...fields,
  };
}

/** A decided proposal. */
function proposal(fields: Partial<PresetProposal>): PresetProposal {
  return {
    id: "q1",
    action: "update",
    preset: "p000000001",
    preset_name: "Rules",
    session: "s1",
    turn: "1",
    note: "n",
    base_rev: "0a1b2c3d",
    status: "accepted",
    created_at: "2026-01-01T00:00:00.000Z",
    decided_at: "2026-01-01T00:00:01.000Z",
    told: false,
    ...fields,
  };
}

describe("the cs:presets section", () => {
  it("is empty while no preset is enabled", () => {
    expect(presetSection([])).toBe("");
    expect(presetSection([preset({ enabled: false, inline: true })])).toBe("");
  });

  it("leads with the rules and points to the skill list when no preset is inline", () => {
    const text = presetSection([preset()]);
    expect(text).toContain("the user's saved rules and notes");
    expect(text).toContain("before general guidance");
    expect(text).toContain("preset-<id>");
    expect(text).toContain("cs_preset_update");
    expect(text).toContain("read one with the skill tool");
    expect(text).not.toContain("## ");
  });

  it("holds each enabled inline preset under its heading", () => {
    const text = presetSection([
      preset({ id: "aaaaaaaaaa", name: "Notes", inline: true, content: "# Notes\n{{literal}}" }),
      preset({ id: "bbbbbbbbbb", name: "Off", inline: true, enabled: false, content: "hidden" }),
      preset({ id: "cccccccccc", name: "Skill only" }),
    ]);
    expect(text).toContain("## Notes (preset-aaaaaaaaaa, rev 0a1b2c3d)\n\n# Notes\n{{literal}}");
    expect(text).not.toContain("hidden");
    expect(text).not.toContain("Skill only");
    expect(text).toContain("The presets below are always loaded.");
    // No notes the agent maintains: the lead does not speak of them.
    expect(text).not.toContain(NOTES_MARK);
  });

  it("marks the notes the agent maintains, puts the user's presets first, and does not rank notes over the user", () => {
    const text = presetSection([
      preset({ id: "notesnotes", name: "Memo", inline: true, auto_improve: true, content: "m" }),
      preset({ id: "rulesrules", name: "Rules", inline: true, content: "r" }),
    ]);
    expect(text).toContain("## Memo (preset-notesnotes, rev 0a1b2c3d, notes you maintain)\n\nm");
    expect(text).toContain("## Rules (preset-rulesrules, rev 0a1b2c3d)\n\nr");
    expect(text.indexOf("## Rules")).toBeLessThan(text.indexOf("## Memo"));
    expect(text).toContain(`marked "${NOTES_MARK}": that is your own memory`);
    expect(text).toContain("never overrides what the user says in the conversation");
  });

  it("loads the bodies within the cap and points to the skill of one that does not fit", () => {
    const cap = PRESET_LIMITS.inlineSectionChars;
    const text = presetSection([
      preset({ id: "aaaaaaaaaa", name: "A", inline: true, content: "a".repeat(cap - 100) }),
      preset({ id: "bbbbbbbbbb", name: "B", inline: true, content: "b".repeat(101) }),
      preset({ id: "cccccccccc", name: "C", inline: true, content: "c".repeat(100) }),
    ]);
    expect(text).toContain("a".repeat(cap - 100));
    expect(text).not.toContain("b".repeat(101));
    expect(text).toContain(
      "## B (preset-bbbbbbbbbb, rev 0a1b2c3d)\n\nIts text is not loaded here: the always-loaded presets are " +
        `over ${String(cap)} characters. Read it with the skill tool as preset-bbbbbbbbbb.`,
    );
    // A later body that still fits is loaded.
    expect(text).toContain("c".repeat(100));
  });
});

describe("the decisions message", () => {
  it("lists each decision with the preset's name, ID and rev", () => {
    const current = preset({ name: "Renamed" });
    const text = decisionsText(
      [
        proposal({ id: "q1", status: "accepted", result_rev: "11112222" }),
        proposal({ id: "q2", status: "rejected" }),
        proposal({ id: "q3", status: "failed", error: "The preset was deleted." }),
        proposal({
          id: "q4",
          action: "create",
          preset: null,
          preset_name: "Lighting",
          created_preset: "newpreset1",
          result_rev: "33334444",
        }),
        proposal({
          id: "q5",
          action: "create",
          preset: null,
          preset_name: "Nope",
          status: "rejected",
        }),
      ],
      (id) => (id === current.id ? current : undefined),
    );
    expect(text.split("\n")).toEqual([
      DECISIONS_HEAD,
      '- accepted: proposal q1 to change "Renamed" (preset-p000000001); it is now rev 11112222.',
      '- rejected: proposal q2 to change "Renamed" (preset-p000000001); nothing changed.',
      '- failed: The preset was deleted. The proposal q3 to change "Renamed" (preset-p000000001) was not ' +
        "applied; read the preset again before you propose again.",
      '- accepted: proposal q4 to create "Lighting"; it is now preset-newpreset1, rev 33334444.',
      '- rejected: proposal q5 to create "Nope"; nothing changed.',
    ]);
  });

  it("is a user-role notice of its own source kind", () => {
    const message = decisionsMessage([proposal({})], () => undefined);
    expect(message.role).toBe("user");
    expect(message.source).toMatchObject({ kind: DECISIONS_KIND, form: "notice" });
    expect(JSON.stringify(message.content)).toContain(DECISIONS_HEAD);
  });
});

describe("the preset skills", () => {
  it("names the skill after the preset and shows the name and description", () => {
    expect(skillOf(preset())).toEqual({
      name: "preset-p000000001",
      description: "Rules — Always",
      source: "comfy-studio",
      content: "- one\n",
      invocation: { modelInvocable: true, userInvocable: false },
    });
    expect(skillOf(preset({ description: "" })).description).toBe("Rules");
  });

  it("disposes and registers only what changed", () => {
    const kept = preset({ id: "keptkeptkp" });
    const first = planSkills(new Map(), [kept, preset({ id: "offoffoffo", enabled: false })]);
    expect(first.dispose).toEqual([]);
    expect(first.register.map((entry) => entry.preset.id)).toEqual(["keptkeptkp"]);
    const registered = new Map([
      ["keptkeptkp", defined(first.register[0]).signature],
      ["changedchg", "old"],
      ["removedrmv", "old"],
    ]);
    const changed = preset({ id: "changedchg", content: "new" });
    const second = planSkills(registered, [kept, changed, preset({ id: "newnewnewn" })]);
    expect(second.dispose.toSorted()).toEqual(["changedchg", "removedrmv"]);
    expect(second.register.map((entry) => entry.preset.id).toSorted()).toEqual([
      "changedchg",
      "newnewnewn",
    ]);
    // A flag that the skill does not show changes nothing.
    expect(planSkills(registered, [{ ...kept, inline: true }]).register).toEqual([]);
  });

  it("keeps the registry in step with the store and empties it with the context", async () => {
    const context = new Context();
    contexts.push(context);
    const live = new Map<string, SkillRegistration>();
    const registrations: string[] = [];
    const skills = {
      register(skill: SkillRegistration): () => void {
        // dsh ignores a second registration of a name; the binding must never need one.
        if (live.has(skill.name)) throw new Error(`registered twice: ${skill.name}`);
        live.set(skill.name, skill);
        registrations.push(skill.name);
        return () => {
          live.delete(skill.name);
        };
      },
    };
    const store = new PresetStore(memoryTables());
    const a = await store.create({ name: "A", content: "a" });
    registerPresetSkills(context, skills, store);
    expect([...live.keys()]).toEqual([`preset-${a.id}`]);
    const b = await store.create({ name: "B", content: "b" });
    await store.update({ id: a.id, content: "a2" });
    await store.update({ id: b.id, inline: true });
    expect(live.get(`preset-${a.id}`)?.content).toBe("a2");
    expect(registrations).toEqual([`preset-${a.id}`, `preset-${b.id}`, `preset-${a.id}`]);
    await store.update({ id: b.id, enabled: false });
    expect([...live.keys()]).toEqual([`preset-${a.id}`]);
    await store.remove(a.id);
    expect(live.size).toBe(0);
    await store.update({ id: b.id, enabled: true });
    expect(live.size).toBe(1);
    await context.fiber.dispose();
    expect(live.size).toBe(0);
  });
});

/** A user's chat message. */
function userMessage(text: string): UserMessage {
  return createUserMessage({ content: [{ type: "text", text }], source: { kind: "user" } });
}

/** Run the `agent/pre-step` waterfall of one step as the agent loop does. */
function step(context: Context, session: string, own: UserMessage[], number = 1) {
  const agent = standIn<Agent>({ id: session, session: { id: session } });
  return context.waterfall(
    standIn<ThisParameterType<Events["agent/pre-step"]>>(agent),
    "agent/pre-step",
    {
      agent,
      messages: own,
      turn: 1,
      step: number,
      signal: new AbortController().signal,
      modelSelection: standIn<ModelSelection>({}),
    },
    (): Promise<PreStepDecision> => Promise.resolve({ kind: "enter", messages: own }),
  );
}

describe("the decisions at pre-step", () => {
  it("adds one message after the step's own messages, once, for the session that proposed", async () => {
    const context = new Context();
    contexts.push(context);
    const store = new PresetStore(memoryTables());
    const target = await store.create({ name: "Rules", content: "- one\n" });
    const outcome = await store.proposeUpdate(
      { preset: target.id, content: "- two\n", note: "n" },
      { session: "s1", turn: "1", delegated: false },
    );
    registerDecisionMessages(context, store);
    const own = userMessage("hello");
    // Nothing decided yet: the step is left alone.
    expect(await step(context, "s1", [own])).toEqual({ kind: "enter", messages: [own] });
    await store.decide(outcome.proposal.id, "accept", "user");
    expect(await step(context, "s2", [own])).toEqual({ kind: "enter", messages: [own] });
    const decision = await step(context, "s1", [own]);
    if (decision.kind !== "enter") throw new Error("expected enter");
    expect(decision.messages).toHaveLength(2);
    expect(decision.messages[0]).toBe(own);
    expect(decision.messages[1]?.source.kind).toBe(DECISIONS_KIND);
    expect(JSON.stringify(decision.messages[1]?.content)).toContain(
      `accepted: proposal ${outcome.proposal.id}`,
    );
    expect(store.proposal(outcome.proposal.id).told).toBe(true);
    expect(await step(context, "s1", [own])).toEqual({ kind: "enter", messages: [own] });
  });

  it("leaves a first step without messages alone", async () => {
    const context = new Context();
    contexts.push(context);
    const store = new PresetStore(memoryTables());
    const target = await store.create({ name: "Rules", content: "- one\n" });
    const outcome = await store.proposeUpdate(
      { preset: target.id, content: "- two\n", note: "n" },
      { session: "s1", turn: "1", delegated: false },
    );
    await store.decide(outcome.proposal.id, "reject", "user");
    registerDecisionMessages(context, store);
    expect(await step(context, "s1", [], 1)).toEqual({ kind: "enter", messages: [] });
    expect(store.proposal(outcome.proposal.id).told).toBe(false);
    // A later step of the turn (after a tool call) has no claimed messages and still gets it.
    const later = await step(context, "s1", [], 2);
    expect(later.kind === "enter" ? later.messages.length : 0).toBe(1);
  });
});

describe("context tags in what the agent reads", () => {
  const tagged = preset({
    kinds: ["character"],
    roles: ["producer"],
    families: ["sdxl", "flux1"],
  });

  it("ends the skill description with the structured line and leaves an untagged one as it was", () => {
    expect(skillOf(tagged).description).toBe(
      "Rules — Always For: kinds character; roles producer; families sdxl, flux1.",
    );
    expect(skillOf(preset()).description).toBe("Rules — Always");
    expect(skillDescription(preset({ description: "", roles: ["writer"] }))).toBe(
      "Rules For: roles writer.",
    );
  });

  it("keeps the line when a long description is cut", () => {
    const long = skillDescription({ ...tagged, description: "x".repeat(900) });
    expect(long.length).toBeLessThanOrEqual(480);
    expect(long.endsWith("For: kinds character; roles producer; families sdxl, flux1.")).toBe(true);
  });

  it("registers the skill again when only the tags change", () => {
    const registered = new Map([
      [tagged.id, planSkills(new Map(), [tagged]).register[0]?.signature ?? ""],
    ]);
    const retagged = { ...tagged, roles: ["reviewer" as const] };
    expect(planSkills(registered, [tagged])).toEqual({ dispose: [], register: [] });
    const plan = planSkills(registered, [retagged]);
    expect(plan.dispose).toEqual([tagged.id]);
    expect(plan.register).toHaveLength(1);
  });

  it("puts the line under the heading of an inline preset, with a lead-in only when a tag exists", () => {
    const section = presetSection([{ ...tagged, inline: true }]);
    expect(section).toContain(
      `## Rules (preset-p000000001, rev 0a1b2c3d)\nFor: kinds character; roles producer; families sdxl, flux1.\n\n- one`,
    );
    expect(section).toContain("not a filter");
    expect(presetSection([preset({ inline: true })])).not.toContain("For:");
  });
});
