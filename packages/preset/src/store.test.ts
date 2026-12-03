import { createHash } from "node:crypto";
import { asError, defined } from "@cs/project/testing/support";
import { describe, expect, it } from "vitest";
import { PRESET_TEMPLATES } from "./strings.ts";
import {
  KeyedLock,
  PresetError,
  PresetStore,
  presetInfo,
  type CallOrigin,
  type ProposeOutcome,
  type StoreOptions,
} from "./store.ts";
import { memoryTables } from "./testing/memory-tables.ts";
import { PRESET_LIMITS, type Preset, type PresetProposal } from "./types.ts";

/** A store on memory tables with a clock that ticks one second per read and counting IDs. */
function setup(options: StoreOptions = {}) {
  const tables = memoryTables();
  let tick = 0;
  let next = 0;
  const store = new PresetStore(tables, {
    now: () => new Date(Date.UTC(2026, 0, 1) + 1000 * tick++),
    newId: () => `id${String(next++).padStart(8, "0")}`,
    ...options,
  });
  return { tables, store };
}

/** The origin of a top-level agent's call in a turn. */
function inTurn(turn = "1", session = "s1"): CallOrigin {
  return { session, turn, delegated: false };
}

/** The error a promise rejects with. */
async function refusal(promise: Promise<unknown>): Promise<PresetError> {
  try {
    await promise;
  } catch (error) {
    return asError(error, PresetError);
  }
  throw new Error("expected a refusal");
}

/** A preset the user made, with auto-improve on unless said otherwise. */
async function seed(
  store: PresetStore,
  fields: Partial<Preset> & { name?: string; content?: string } = {},
): Promise<Preset> {
  return store.create({
    name: fields.name ?? "Rules",
    content: fields.content ?? "# Rules\n\n- one\n- two\n",
    description: fields.description ?? "Always",
    ...(fields.enabled === undefined ? {} : { enabled: fields.enabled }),
    ...(fields.inline === undefined ? {} : { inline: fields.inline }),
    auto_improve: fields.auto_improve ?? false,
  });
}

/** The proposal of an outcome that must be a pending proposal. */
function proposed(outcome: ProposeOutcome): PresetProposal {
  if (outcome.kind !== "proposed") throw new Error(`expected a proposal, got ${outcome.kind}`);
  return outcome.proposal;
}

describe("KeyedLock", () => {
  it("runs the work of one key one at a time and other keys alongside", async () => {
    const lock = new KeyedLock();
    const order: string[] = [];
    const step = (name: string) => async () => {
      order.push(`${name} start`);
      await new Promise((resolve) => setImmediate(resolve));
      order.push(`${name} end`);
    };
    await Promise.all([
      lock.run("a", step("a1")),
      lock.run("a", step("a2")),
      lock.run("b", step("b1")),
    ]);
    expect(order.indexOf("a1 end")).toBeLessThan(order.indexOf("a2 start"));
    expect(order.indexOf("b1 start")).toBeLessThan(order.indexOf("a1 end"));
  });

  it("keeps going after a failed work", async () => {
    const lock = new KeyedLock();
    await expect(lock.run("a", () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    await expect(lock.run("a", () => 1)).resolves.toBe(1);
  });
});

describe("presets as the user", () => {
  it("creates a preset with trimmed fields, the content as given, and the rev of its content", async () => {
    const { store } = setup();
    const preset = await store.create({ name: "  Style  ", content: "  keep spaces\n" });
    expect(preset).toMatchObject({
      name: "Style",
      description: "",
      content: "  keep spaces\n",
      enabled: true,
      inline: false,
      auto_improve: false,
      rev: createHash("sha256").update("  keep spaces\n", "utf8").digest("hex").slice(0, 8),
    });
    expect(preset.id).toMatch(/^[a-z0-9]{10}$/);
    expect(store.get(preset.id)).toEqual(preset);
  });

  it("checks the name, the description and the content", async () => {
    const { store } = setup();
    for (const name of ["", "   ", "two\nlines", "tab\there", "x".repeat(101)])
      expect((await refusal(store.create({ name, content: "c" }))).code).toBe("invalid_params");
    await store.create({ name: "x".repeat(100), content: "c" });
    expect(
      (await refusal(store.create({ name: "d", description: "a\nb", content: "c" }))).code,
    ).toBe("invalid_params");
    expect(
      (await refusal(store.create({ name: "d", description: "x".repeat(501), content: "c" }))).code,
    ).toBe("invalid_params");
    await store.create({ name: "d", description: "x".repeat(500), content: "c" });
    expect((await refusal(store.create({ name: "e", content: " \n\t" }))).code).toBe(
      "invalid_params",
    );
    // Lengths are UTF-16 code units.
    expect(
      (
        await refusal(
          store.create({ name: "e", content: "x".repeat(PRESET_LIMITS.contentChars + 1) }),
        )
      ).code,
    ).toBe("invalid_params");
    await store.create({ name: "e", content: "x".repeat(PRESET_LIMITS.contentChars) });
  });

  it("keeps names unique, compared trimmed, without case and in NFC", async () => {
    const { store } = setup();
    await store.create({ name: "Café", content: "c" });
    const taken = await refusal(store.create({ name: " CAFÉ ", content: "c" }));
    expect(taken.code).toBe("name_taken");
    const other = await store.create({ name: "Other", content: "c" });
    expect((await refusal(store.update({ id: other.id, name: "café" }))).code).toBe("name_taken");
    // A preset may change the case of its own name.
    const renamed = await store.update({ id: other.id, name: "OTHER" });
    expect(renamed.name).toBe("OTHER");
  });

  it("gives one of two creations of the same name at the same time", async () => {
    const { store } = setup();
    const results = await Promise.allSettled([
      store.create({ name: "Same", content: "a" }),
      store.create({ name: "same", content: "b" }),
    ]);
    expect(results.map((result) => result.status).toSorted()).toEqual(["fulfilled", "rejected"]);
    expect(store.list()).toHaveLength(1);
  });

  it("gives one of two renames to the same name at the same time", async () => {
    const { store } = setup();
    const a = await store.create({ name: "A", content: "a" });
    const b = await store.create({ name: "B", content: "b" });
    const results = await Promise.allSettled([
      store.update({ id: a.id, name: "C" }),
      store.update({ id: b.id, name: "c" }),
    ]);
    expect(results.map((result) => result.status).toSorted()).toEqual(["fulfilled", "rejected"]);
  });

  it("writes a version only when the name or the content changes", async () => {
    const { store } = setup();
    const preset = await seed(store);
    const flags = await store.update({ id: preset.id, inline: true, description: "When asked" });
    expect(store.versions(preset.id)).toEqual([]);
    expect(flags.inline).toBe(true);
    const same = await store.update({ id: preset.id, content: preset.content });
    expect(same).toEqual(flags);
    await store.update({ id: preset.id, content: "new" });
    await store.update({ id: preset.id, name: "Renamed" });
    const versions = store.versions(preset.id);
    expect(
      versions.map(({ seq, name, content, source }) => ({ seq, name, content, source })),
    ).toEqual([
      { seq: 2, name: "Rules", content: "new", source: "user" },
      { seq: 1, name: "Rules", content: preset.content, source: "user" },
    ]);
    expect(defined(store.get(preset.id)).rev).not.toBe(preset.rev);
  });

  it("keeps the newest 20 versions of a preset", async () => {
    const { store } = setup();
    const preset = await seed(store);
    for (let index = 1; index <= 25; index += 1)
      await store.update({ id: preset.id, content: `v${String(index)}` });
    const seqs = store.versions(preset.id).map((version) => version.seq);
    expect(seqs).toHaveLength(PRESET_LIMITS.versions);
    expect(seqs[0]).toBe(25);
    expect(seqs.at(-1)).toBe(6);
    expect((await refusal(Promise.resolve().then(() => store.version(preset.id, 5)))).code).toBe(
      "unknown_version",
    );
  });

  it("restores a version and keeps the replaced text as a version", async () => {
    const { store } = setup();
    const preset = await seed(store);
    await store.update({ id: preset.id, name: "Renamed", content: "second" });
    const restored = await store.restore(preset.id, 1);
    expect(restored).toMatchObject({ name: "Rules", content: preset.content, rev: preset.rev });
    expect(store.versions(preset.id)[0]).toMatchObject({
      seq: 2,
      name: "Renamed",
      content: "second",
      source: "restore",
    });
    await store.create({ name: "Renamed", content: "taken" });
    expect((await refusal(store.restore(preset.id, 2))).code).toBe("name_taken");
    expect((await refusal(store.restore(preset.id, 9))).code).toBe("unknown_version");
  });

  it("deletes a preset with its versions and ends its pending proposals failed", async () => {
    const { store, tables } = setup();
    const preset = await seed(store);
    await store.update({ id: preset.id, content: "two" });
    const waiting = proposed(
      await store.proposeUpdate({ preset: preset.id, content: "three", note: "why" }, inTurn()),
    );
    await store.remove(preset.id);
    expect(store.get(preset.id)).toBeUndefined();
    expect(tables.versions.records.size).toBe(0);
    expect(store.proposal(waiting.id)).toMatchObject({
      status: "failed",
      error: "The preset was deleted.",
      told: false,
    });
    expect(store.undelivered("s1").map((proposal) => proposal.id)).toEqual([waiting.id]);
    expect((await refusal(store.remove(preset.id))).code).toBe("unknown_preset");
  });

  it("adds the built-in presets that are missing and reports what it skipped", async () => {
    const { store } = setup();
    const first = await store.ensureTemplates();
    const names = PRESET_TEMPLATES.map((t) => t.name);
    expect(first.created.map((preset) => preset.name)).toEqual(names);
    expect(first.skipped).toEqual([]);
    for (const [index, preset] of first.created.entries()) {
      expect(preset).toMatchObject({
        inline: PRESET_TEMPLATES[index]?.inline,
        auto_improve: false,
        enabled: true,
      });
    }
    // The notes are inline; the three drama recipes are skills with their tags.
    expect(first.created.map((preset) => preset.inline)).toEqual([true, true, false, false, false]);
    expect(first.created[2]).toMatchObject({ kinds: ["character"], roles: ["producer"] });
    expect(first.created[3]).toMatchObject({ kinds: ["location"], roles: ["producer"] });
    expect(first.created[4]).toMatchObject({ kinds: ["shot"], roles: ["planner", "producer"] });
    expect(first.created[0]?.kinds).toBeUndefined();
    const again = await store.ensureTemplates();
    expect(again.created).toEqual([]);
    expect(again.skipped).toEqual(names);
    expect(store.list()).toHaveLength(names.length);
    await store.remove(defined(first.created[1]).id);
    const third = await store.ensureTemplates();
    expect(third.created.map((preset) => preset.name)).toEqual([PRESET_TEMPLATES[1]?.name]);
    expect(third.skipped).toHaveLength(names.length - 1);
  });

  it("skips a template whose name exists in another case or form", async () => {
    const { store } = setup();
    await seed(store, { name: " 캐릭터 시트 레시피 " });
    await seed(store, { name: "작업 메모".normalize("NFD").toUpperCase(), content: "x" });
    const result = await store.ensureTemplates();
    expect(result.skipped).toEqual(["작업 메모", "캐릭터 시트 레시피"]);
    expect(result.created).toHaveLength(PRESET_TEMPLATES.length - 2);
  });

  it("leaves a built-in note preset that exists as it is, even with auto-improve on", async () => {
    const { store } = setup();
    const { created } = await store.ensureTemplates();
    const memo = defined(created[0]);
    await store.update({ id: memo.id, auto_improve: true, content: "mine" });
    expect((await store.ensureTemplates()).created).toEqual([]);
    expect(store.require(memo.id)).toMatchObject({ auto_improve: true, content: "mine" });
  });

  it("turns an agent's partial edit of a built-in note into a proposal until the user switches it on", async () => {
    const { store } = setup();
    const { created } = await store.ensureTemplates();
    const memo = defined(created[0]);
    const change = edit("여기에 적는다.", "여기에 적는다.\n\n- 시드는 고정한다.");
    const held = await store.proposeUpdate({ preset: memo.id, edits: change, note: "n" }, inTurn());
    expect(held.kind).toBe("proposed");
    expect(store.require(memo.id).content).toBe(memo.content);
    await store.update({ id: memo.id, auto_improve: true });
    const applied = await store.proposeUpdate(
      { preset: memo.id, edits: change, note: "n" },
      inTurn(),
    );
    expect(applied.kind).toBe("applied");
    expect(store.require(memo.id).content).toContain("시드는 고정한다");
  });

  it("tells listeners which presets and proposals changed", async () => {
    const { store } = setup();
    const changes: unknown[] = [];
    const stop = store.onChange((change) => changes.push(change));
    const preset = await seed(store);
    expect(changes).toEqual([{ presets: [preset.id], proposals: [] }]);
    stop();
    await store.update({ id: preset.id, content: "x" });
    expect(changes).toHaveLength(1);
  });
});

describe("an agent's proposals", () => {
  it("writes a pending proposal and changes nothing", async () => {
    const { store } = setup();
    const preset = await seed(store);
    const outcome = await store.proposeUpdate(
      { preset: preset.id, edits: [{ old_text: "- two", new_text: "- 2" }], note: " fix " },
      inTurn("3"),
    );
    expect(outcome).toMatchObject({ kind: "proposed", reason: "approval" });
    expect(proposed(outcome)).toMatchObject({
      action: "update",
      preset: preset.id,
      preset_name: "Rules",
      session: "s1",
      turn: "3",
      note: "fix",
      edits: [{ old_text: "- two", new_text: "- 2" }],
      base_rev: preset.rev,
      status: "pending",
      told: false,
    });
    expect(store.get(preset.id)).toEqual(preset);
  });

  it("names a preset by ID, by skill name or by name, never a disabled one", async () => {
    const { store } = setup();
    const preset = await seed(store);
    const hidden = await seed(store, { name: "Hidden", enabled: false });
    for (const ref of [preset.id, `preset-${preset.id}`, "Rules", " rules "]) {
      const outcome = await store.proposeUpdate(
        { preset: ref, content: `by ${ref}`, note: "n" },
        inTurn(),
      );
      expect(proposed(outcome).preset).toBe(preset.id);
    }
    for (const ref of [hidden.id, `preset-${hidden.id}`, "Hidden", "nothing"]) {
      const error = await refusal(
        store.proposeUpdate({ preset: ref, content: "x", note: "n" }, inTurn()),
      );
      expect(error.code).toBe("unknown_preset");
    }
  });

  it("refuses a call that cannot apply and stores nothing", async () => {
    const { store, tables } = setup();
    const preset = await seed(store);
    await seed(store, { name: "Taken" });
    const cases: Array<[Parameters<PresetStore["proposeUpdate"]>[0], string]> = [
      [{ preset: preset.id, note: "n" }, "Nothing to change"],
      [
        { preset: preset.id, edits: [{ old_text: "one", new_text: "1" }], content: "x", note: "n" },
        "not both",
      ],
      [
        { preset: preset.id, edits: [{ old_text: "zzz", new_text: "1" }], note: "n" },
        "not in the text",
      ],
      [
        { preset: preset.id, edits: [{ old_text: "- ", new_text: "* " }], note: "n" },
        "more than once",
      ],
      [{ preset: preset.id, edits: [], note: "n" }, "Give 1 to 50 edits"],
      [
        { preset: preset.id, edits: [{ old_text: preset.content, new_text: "  " }], note: "n" },
        "empty",
      ],
      [
        {
          preset: preset.id,
          edits: [{ old_text: "one", new_text: "x".repeat(PRESET_LIMITS.contentChars) }],
          note: "n",
        },
        "the most is",
      ],
      [{ preset: preset.id, name: "taken", note: "n" }, "already named"],
      [
        { preset: preset.id, content: preset.content, name: "Rules", note: "n" },
        "exactly as it is now",
      ],
      [
        { preset: preset.id, edits: [{ old_text: "one", new_text: "one" }], note: "n" },
        "exactly as it is now",
      ],
      [{ preset: preset.id, content: "x", note: "" }, "note"],
      [{ preset: preset.id, content: "x", note: "a\nb" }, "note"],
    ];
    for (const [input, message] of cases) {
      const error = await refusal(store.proposeUpdate(input, inTurn()));
      expect(error.message).toContain(message);
    }
    expect(tables.proposals.records.size).toBe(0);
    expect(store.get(preset.id)).toEqual(preset);
  });

  it("proposes a new preset, refuses a taken name, and creates it on accept", async () => {
    const { store } = setup();
    await seed(store);
    expect(
      (
        await refusal(
          store.proposeCreate(
            { name: "RULES", description: "", content: "c", note: "n" },
            inTurn(),
          ),
        )
      ).code,
    ).toBe("name_taken");
    const proposal = proposed(
      await store.proposeCreate(
        {
          name: "Lighting",
          description: "When lighting",
          content: "# L\n",
          inline: true,
          note: "n",
        },
        inTurn(),
      ),
    );
    expect(proposal).toMatchObject({
      action: "create",
      preset: null,
      preset_name: "Lighting",
      base_rev: null,
    });
    expect(store.list()).toHaveLength(1);
    const { proposal: decided, preset } = await store.decide(proposal.id, "accept", "user");
    expect(preset).toMatchObject({
      name: "Lighting",
      description: "When lighting",
      content: "# L\n",
      inline: true,
      auto_improve: false,
      enabled: true,
    });
    expect(decided).toMatchObject({
      status: "accepted",
      created_preset: preset?.id,
      result_rev: preset?.rev,
      told: false,
    });
  });

  it("fails an accepted create whose name was taken meanwhile", async () => {
    const { store } = setup();
    const proposal = proposed(
      await store.proposeCreate(
        { name: "Late", description: "", content: "c", note: "n" },
        inTurn(),
      ),
    );
    await store.create({ name: "late", content: "first" });
    const { proposal: decided, preset } = await store.decide(proposal.id, "accept", "user");
    expect(preset).toBeNull();
    expect(decided.status).toBe("failed");
    expect(decided.error).toContain("already named");
  });

  it("applies edits to the content as it is when the user accepts", async () => {
    const { store } = setup();
    const preset = await seed(store);
    const proposal = proposed(
      await store.proposeUpdate(
        { preset: preset.id, edits: [{ old_text: "- two", new_text: "- 2" }], note: "n" },
        inTurn(),
      ),
    );
    await store.update({ id: preset.id, content: "# Rules\n\n- uno\n- two\n" });
    const { proposal: decided, preset: after } = await store.decide(proposal.id, "accept", "user");
    expect(after?.content).toBe("# Rules\n\n- uno\n- 2\n");
    expect(decided).toMatchObject({
      status: "accepted",
      result_rev: after?.rev,
      previous_version: 2,
    });
    expect(store.versions(preset.id)[0]).toMatchObject({
      seq: 2,
      source: "agent",
      content: "# Rules\n\n- uno\n- two\n",
    });
  });

  it("fails edits that no longer match, as a final state", async () => {
    const { store } = setup();
    const preset = await seed(store);
    const proposal = proposed(
      await store.proposeUpdate(
        { preset: preset.id, edits: [{ old_text: "- two", new_text: "- 2" }], note: "n" },
        inTurn(),
      ),
    );
    await store.update({ id: preset.id, content: "gone" });
    const first = await store.decide(proposal.id, "accept", "user");
    expect(first.proposal.status).toBe("failed");
    expect(first.proposal.error).toContain("no longer match");
    const again = await store.decide(proposal.id, "accept", "user");
    expect(again.proposal).toEqual(first.proposal);
    expect(defined(store.get(preset.id)).content).toBe("gone");
  });

  it("applies a whole content only while the rev is the one it was proposed on", async () => {
    const { store } = setup();
    const preset = await seed(store);
    const stale = proposed(
      await store.proposeUpdate({ preset: preset.id, content: "whole", note: "n" }, inTurn()),
    );
    const fresh = proposed(
      await store.proposeUpdate({ preset: preset.id, content: "whole 2", note: "n" }, inTurn()),
    );
    // Accepting one moves the rev, so the other was made on a rev that is gone.
    expect((await store.decide(fresh.id, "accept", "user")).preset?.content).toBe("whole 2");
    const failed = await store.decide(stale.id, "accept", "user");
    expect(failed.proposal.status).toBe("failed");
    expect(failed.proposal.error).toContain("changed after the proposal");
  });

  it("fails an accepted rename to a name taken meanwhile", async () => {
    const { store } = setup();
    const preset = await seed(store);
    const proposal = proposed(
      await store.proposeUpdate({ preset: preset.id, name: "Better", note: "n" }, inTurn()),
    );
    await store.create({ name: "better", content: "c" });
    const decided = await store.decide(proposal.id, "accept", "user");
    expect(decided.proposal.status).toBe("failed");
    expect(defined(store.get(preset.id)).name).toBe("Rules");
  });

  it("rejects without changing the preset, and returns a decided proposal as it is", async () => {
    const { store } = setup();
    const preset = await seed(store);
    const proposal = proposed(
      await store.proposeUpdate({ preset: preset.id, content: "no", note: "n" }, inTurn()),
    );
    const rejected = await store.decide(proposal.id, "reject", "user");
    expect(rejected).toMatchObject({ proposal: { status: "rejected" }, preset: null });
    expect(store.get(preset.id)).toEqual(preset);
    expect(await store.decide(proposal.id, "accept", "user")).toEqual(rejected);
  });

  it("lets only the user decide", async () => {
    const { store } = setup();
    const preset = await seed(store);
    const proposal = proposed(
      await store.proposeUpdate({ preset: preset.id, content: "no", note: "n" }, inTurn()),
    );
    for (const actor of ["agent", "system"] as const)
      expect((await refusal(store.decide(proposal.id, "accept", actor))).code).toBe(
        "agent_not_allowed",
      );
    expect(store.proposal(proposal.id).status).toBe("pending");
    expect((await refusal(store.decide("missing", "accept", "user"))).code).toBe(
      "unknown_proposal",
    );
  });

  it("answers busy to a second decision while the first runs, and applies once", async () => {
    const { store } = setup();
    const preset = await seed(store);
    const proposal = proposed(
      await store.proposeUpdate({ preset: preset.id, content: "once", note: "n" }, inTurn()),
    );
    const [first, second] = await Promise.allSettled([
      store.decide(proposal.id, "accept", "user"),
      store.decide(proposal.id, "accept", "user"),
    ]);
    expect(first.status).toBe("fulfilled");
    expect(second.status).toBe("rejected");
    if (second.status === "rejected") expect(asError(second.reason, PresetError).code).toBe("busy");
    expect(store.versions(preset.id)).toHaveLength(1);
    expect(defined(store.get(preset.id)).content).toBe("once");
  });

  it("keeps the user's change when it races an accept of edits", async () => {
    const { store } = setup();
    const preset = await seed(store);
    const proposal = proposed(
      await store.proposeUpdate(
        { preset: preset.id, edits: [{ old_text: "- two", new_text: "- 2" }], note: "n" },
        inTurn(),
      ),
    );
    await Promise.all([
      store.update({ id: preset.id, content: "# Rules\n\n- uno\n- two\n" }),
      store.decide(proposal.id, "accept", "user"),
    ]);
    // The user's update ran first (call order); the accept applied its edit to that.
    expect(defined(store.get(preset.id)).content).toBe("# Rules\n\n- uno\n- 2\n");
    expect(store.versions(preset.id).map((version) => version.source)).toEqual(["agent", "user"]);
  });

  it("keeps at most 200 decided proposals and every pending one", async () => {
    const { store, tables } = setup();
    const preset = await seed(store);
    const waiting = proposed(
      await store.proposeUpdate({ preset: preset.id, content: "wait", note: "n" }, inTurn()),
    );
    const decided: string[] = [];
    for (let index = 0; index < PRESET_LIMITS.decidedProposals + 3; index += 1) {
      const proposal = proposed(
        await store.proposeUpdate(
          { preset: preset.id, content: `c${String(index)}`, note: "n" },
          inTurn(),
        ),
      );
      await store.decide(proposal.id, "reject", "user");
      decided.push(proposal.id);
    }
    expect(tables.proposals.records.size).toBe(PRESET_LIMITS.decidedProposals + 1);
    expect(store.proposal(waiting.id).status).toBe("pending");
    expect(tables.proposals.records.has(defined(decided[0]))).toBe(false);
    expect(tables.proposals.records.has(defined(decided[3]))).toBe(true);
  });

  it("tells each session its decisions once", async () => {
    const { store } = setup();
    const preset = await seed(store);
    const mine = proposed(
      await store.proposeUpdate({ preset: preset.id, content: "a", note: "n" }, inTurn("1", "s1")),
    );
    const theirs = proposed(
      await store.proposeUpdate({ preset: preset.id, content: "b", note: "n" }, inTurn("1", "s2")),
    );
    expect(store.undelivered("s1")).toEqual([]);
    await store.decide(mine.id, "reject", "user");
    await store.decide(theirs.id, "accept", "user");
    expect(store.undelivered("s1").map((proposal) => proposal.id)).toEqual([mine.id]);
    await store.markTold([mine.id]);
    expect(store.undelivered("s1")).toEqual([]);
    expect(store.undelivered("s2").map((proposal) => proposal.id)).toEqual([theirs.id]);
  });
});

/** One edit. */
function edit(from: string, to: string) {
  return [{ old_text: from, new_text: to }];
}

describe("auto-improve", () => {
  it("applies edits at once, leaving an auto version and an auto proposal record", async () => {
    const { store } = setup();
    const preset = await seed(store, { auto_improve: true });
    const outcome = await store.proposeUpdate(
      { preset: preset.id, edits: edit("- two", "- 2"), note: "learned" },
      inTurn(),
    );
    if (outcome.kind !== "applied") throw new Error("expected an automatic change");
    expect(outcome.left).toBe(2);
    expect(outcome.preset.content).toBe("# Rules\n\n- one\n- 2\n");
    expect(outcome.proposal).toMatchObject({
      status: "auto",
      told: true,
      base_rev: preset.rev,
      result_rev: outcome.preset.rev,
      previous_version: 1,
    });
    expect(store.versions(preset.id)[0]).toMatchObject({ source: "auto", content: preset.content });
    expect(store.undelivered("s1")).toEqual([]);
  });

  it("takes only edits-only calls of an enabled preset with auto-improve on, in a turn", async () => {
    const { store } = setup();
    const off = await seed(store, { name: "Off", auto_improve: false });
    const on = await seed(store, { name: "On", auto_improve: true });
    const cases: Array<[Parameters<PresetStore["proposeUpdate"]>[0], CallOrigin, string]> = [
      [{ preset: off.id, edits: edit("one", "1"), note: "n" }, inTurn(), "approval"],
      [{ preset: on.id, edits: edit("one", "1"), name: "On 2", note: "n" }, inTurn(), "approval"],
      [
        { preset: on.id, edits: edit("one", "1"), description: "new", note: "n" },
        inTurn(),
        "approval",
      ],
      [{ preset: on.id, content: "whole", note: "n" }, inTurn(), "approval"],
      [
        { preset: on.id, edits: edit("one", "1"), note: "n" },
        { session: "s1", turn: null, delegated: false },
        "no_turn",
      ],
      [
        { preset: on.id, edits: edit("one", "1"), note: "n" },
        { session: null, turn: null, delegated: false },
        "no_turn",
      ],
      [
        { preset: on.id, edits: edit("one", "1"), note: "n" },
        { session: "child", turn: "1", delegated: true },
        "delegated",
      ],
    ];
    for (const [input, origin, reason] of cases)
      expect(await store.proposeUpdate(input, origin)).toMatchObject({ kind: "proposed", reason });
    expect(store.get(on.id)).toEqual(on);
    await store.update({ id: on.id, enabled: false });
    expect(
      (
        await refusal(
          store.proposeUpdate({ preset: on.id, edits: edit("one", "1"), note: "n" }, inTurn()),
        )
      ).code,
    ).toBe("unknown_preset");
  });

  it("allows three automatic changes of one preset per turn, then proposes", async () => {
    const { store } = setup();
    const preset = await seed(store, { auto_improve: true, content: "a" });
    const other = await seed(store, { name: "Other", auto_improve: true, content: "a" });
    const call = (id: string, from: string, to: string, origin = inTurn()) =>
      store.proposeUpdate({ preset: id, edits: edit(from, to), note: "n" }, origin);
    const lefts: number[] = [];
    for (const [from, to] of [
      ["a", "b"],
      ["b", "c"],
      ["c", "d"],
    ] as const) {
      const outcome = await call(preset.id, from, to);
      if (outcome.kind !== "applied") throw new Error("expected an automatic change");
      lefts.push(outcome.left);
    }
    expect(lefts).toEqual([2, 1, 0]);
    expect(await call(preset.id, "d", "e")).toMatchObject({
      kind: "proposed",
      reason: "auto_used_up",
    });
    expect(defined(store.get(preset.id)).content).toBe("d");
    expect((await call(preset.id, "d", "e", inTurn("2"))).kind).toBe("applied");
    expect((await call(preset.id, "e", "f", inTurn("1", "s2"))).kind).toBe("applied");
    expect((await call(other.id, "a", "b")).kind).toBe("applied");
  });

  it("gives the slot back when the write fails", async () => {
    const { store, tables } = setup();
    const preset = await seed(store, { auto_improve: true, content: "a" });
    tables.versions.failPuts(1);
    await expect(
      store.proposeUpdate({ preset: preset.id, edits: edit("a", "b"), note: "n" }, inTurn()),
    ).rejects.toThrow("write failed");
    expect(defined(store.get(preset.id)).content).toBe("a");
    const kinds: string[] = [];
    for (const [from, to] of [
      ["a", "b"],
      ["b", "c"],
      ["c", "d"],
    ] as const)
      kinds.push(
        (
          await store.proposeUpdate(
            { preset: preset.id, edits: edit(from, to), note: "n" },
            inTurn(),
          )
        ).kind,
      );
    expect(kinds).toEqual(["applied", "applied", "applied"]);
  });

  it("gives the last slot of a turn to one of two calls at the same time", async () => {
    const { store } = setup();
    const preset = await seed(store, { auto_improve: true, content: "a b c" });
    for (const [from, to] of [
      ["a", "A"],
      ["b", "B"],
    ] as const)
      await store.proposeUpdate({ preset: preset.id, edits: edit(from, to), note: "n" }, inTurn());
    const outcomes = await Promise.all([
      store.proposeUpdate({ preset: preset.id, edits: edit("c", "C"), note: "n" }, inTurn()),
      store.proposeUpdate({ preset: preset.id, edits: edit("A", "a"), note: "n" }, inTurn()),
    ]);
    expect(outcomes.map((outcome) => outcome.kind).toSorted()).toEqual(["applied", "proposed"]);
    expect(store.proposals("auto")).toHaveLength(3);
  });

  it("proposes an automatic change that would leave an inline preset over 8000 characters", async () => {
    const { store, tables } = setup();
    const inline = await seed(store, {
      name: "Notes",
      inline: true,
      auto_improve: true,
      content: "a",
    });
    const plain = await seed(store, { name: "Plain", auto_improve: true, content: "a" });
    const long = "x".repeat(PRESET_LIMITS.inlineAutoChars);
    const outcome = await store.proposeUpdate(
      { preset: inline.id, edits: edit("a", `a${long}`), note: "n" },
      inTurn(),
    );
    expect(outcome).toMatchObject({ kind: "proposed", reason: "inline_too_long" });
    expect(proposed(outcome)).toMatchObject({ status: "pending", edits: edit("a", `a${long}`) });
    expect(tables.proposals.records.size).toBe(1);
    expect(store.get(inline.id)).toEqual(inline);
    // The proposal used no automatic change: three remain.
    for (const [from, to] of [
      ["a", "b"],
      ["b", "c"],
      ["c", "d"],
    ] as const)
      expect(
        (
          await store.proposeUpdate(
            { preset: inline.id, edits: edit(from, to), note: "n" },
            inTurn(),
          )
        ).kind,
      ).toBe("applied");
    // A preset that is not inline has no cap.
    expect(
      (
        await store.proposeUpdate(
          { preset: plain.id, edits: edit("a", `a${long}`), note: "n" },
          inTurn(),
        )
      ).kind,
    ).toBe("applied");
  });

  it("applies a change that brings an inline preset over 8000 characters down to the cap", async () => {
    const { store } = setup();
    const over = "y".repeat(PRESET_LIMITS.inlineAutoChars + 100);
    const notes = await seed(store, {
      name: "Notes",
      inline: true,
      auto_improve: true,
      content: `${over}\nz`,
    });
    // Shorter, but still over the cap: a proposal, not a refusal.
    expect(
      await store.proposeUpdate({ preset: notes.id, edits: edit("\nz", ""), note: "n" }, inTurn()),
    ).toMatchObject({ kind: "proposed", reason: "inline_too_long" });
    const fit = "y".repeat(PRESET_LIMITS.inlineAutoChars);
    const outcome = await store.proposeUpdate(
      { preset: notes.id, edits: edit(`${over}\nz`, fit), note: "n" },
      inTurn(),
    );
    expect(outcome.kind).toBe("applied");
    expect(defined(store.get(notes.id)).content).toBe(fit);
  });

  it("never applies a delegated agent's call, however many children call", async () => {
    const { store } = setup();
    const preset = await seed(store, { auto_improve: true, content: "a" });
    for (let index = 0; index < 5; index += 1) {
      const outcome = await store.proposeUpdate(
        { preset: preset.id, edits: edit("a", "b"), note: "n" },
        { session: `child${String(index)}`, turn: "1", delegated: true },
      );
      expect(outcome).toMatchObject({ kind: "proposed", reason: "delegated" });
    }
    expect(defined(store.get(preset.id)).content).toBe("a");
    // The top-level agent's turn still has all three.
    for (const [from, to] of [
      ["a", "b"],
      ["b", "c"],
      ["c", "d"],
    ] as const)
      expect(
        (
          await store.proposeUpdate(
            { preset: preset.id, edits: edit(from, to), note: "n" },
            inTurn(),
          )
        ).kind,
      ).toBe("applied");
  });

  it("answers applied when the record of an automatic change cannot be written", async () => {
    const errors: unknown[] = [];
    const { store, tables } = setup({ onWriteError: (error) => errors.push(error) });
    const preset = await seed(store, { auto_improve: true, content: "a" });
    tables.proposals.failPuts(1);
    const outcome = await store.proposeUpdate(
      { preset: preset.id, edits: edit("a", "b"), note: "n" },
      inTurn(),
    );
    expect(outcome).toMatchObject({ kind: "applied", left: 2 });
    expect(defined(store.get(preset.id)).content).toBe("b");
    expect(store.proposals()).toEqual([]);
    expect(errors).toHaveLength(1);
  });

  it("answers applied when pruning after an automatic change fails", async () => {
    const errors: unknown[] = [];
    const { store, tables } = setup({ onWriteError: (error) => errors.push(error) });
    const preset = await seed(store, { auto_improve: true, content: "v0" });
    for (let index = 1; index <= PRESET_LIMITS.versions; index += 1)
      await store.update({ id: preset.id, content: `v${String(index)}` });
    tables.versions.failDeletes(1);
    const outcome = await store.proposeUpdate(
      { preset: preset.id, edits: edit("v20", "auto"), note: "n" },
      inTurn(),
    );
    expect(outcome.kind).toBe("applied");
    expect(defined(store.get(preset.id)).content).toBe("auto");
    expect(errors).toHaveLength(1);
    // The version that was not dropped goes at the next pruning.
    expect(store.versions(preset.id)).toHaveLength(PRESET_LIMITS.versions + 1);
  });

  it("forgets the oldest turn counters past its memory", async () => {
    const { store } = setup({ turnMemory: 2 });
    const preset = await seed(store, { auto_improve: true, content: "0" });
    let value = 0;
    const call = async (turn: string) => {
      const from = String(value);
      value += 1;
      return (
        await store.proposeUpdate(
          { preset: preset.id, edits: edit(from, String(value)), note: "n" },
          inTurn(turn),
        )
      ).kind;
    };
    for (let index = 0; index < 3; index += 1) expect(await call("t1")).toBe("applied");
    expect(await call("t1")).toBe("proposed");
    // The proposal changed nothing, so the content is still the previous value.
    value -= 1;
    await call("t2");
    await call("t3");
    // t1's counter was the oldest of three, so it is forgotten and t1 may change the preset again.
    expect(await call("t1")).toBe("applied");
  });
});

/**
 * Make `count` automatic changes of a preset, three per turn, each replacing the whole content.
 * @param turns - the prefix of the turn names; a later call needs another one.
 */
async function autoChanges(
  store: PresetStore,
  id: string,
  count: number,
  turns = "t",
): Promise<void> {
  for (let index = 1; index <= count; index += 1) {
    const current = defined(store.get(id)).content;
    const outcome = await store.proposeUpdate(
      { preset: id, edits: edit(current, `${turns} ${String(index)}`), note: "n" },
      inTurn(`${turns}${String(Math.ceil(index / 3))}`),
    );
    expect(outcome.kind).toBe("applied");
  }
}

describe("version pruning", () => {
  /** How the user's own text came to be, and that text. */
  const owns: Array<[string, (store: PresetStore, id: string) => Promise<string>]> = [
    ["the preset was created with it", () => Promise.resolve("first")],
    [
      "the user wrote it",
      async (store, id) => {
        await store.update({ id, content: "mine" });
        return "mine";
      },
    ],
    [
      "the user accepted it",
      async (store, id) => {
        const proposal = proposed(
          await store.proposeUpdate({ preset: id, content: "accepted", note: "n" }, inTurn("t0")),
        );
        await store.decide(proposal.id, "accept", "user");
        return "accepted";
      },
    ],
  ];

  it.each(owns)("keeps the user's text when %s and automatic changes follow", async (_, own) => {
    const { store } = setup();
    const preset = await seed(store, { auto_improve: true, content: "first" });
    const text = await own(store, preset.id);
    await autoChanges(store, preset.id, 25);
    const versions = store.versions(preset.id);
    expect(versions).toHaveLength(PRESET_LIMITS.versions);
    // The newest are kept, and the oldest version holding the user's text stays besides them.
    const newest = defined(versions[0]).seq;
    expect(versions.slice(0, -1).map((version) => version.seq)).toEqual(
      Array.from({ length: PRESET_LIMITS.versions - 1 }, (_unused, index) => newest - index),
    );
    expect(versions.at(-1)).toMatchObject({ content: text, source: "auto" });
  });

  it("moves what it keeps to the user's next text", async () => {
    const { store } = setup();
    const preset = await seed(store, { auto_improve: true, content: "first" });
    await store.update({ id: preset.id, content: "mine" });
    await autoChanges(store, preset.id, 25);
    // The user's own change: the text it replaced is a version like any other, and "mine" may now go.
    await store.update({ id: preset.id, content: "mine again" });
    await autoChanges(store, preset.id, 25, "u");
    const contents = store.versions(preset.id).map((version) => version.content);
    expect(contents).toHaveLength(PRESET_LIMITS.versions);
    expect(contents).toContain("mine again");
    expect(contents).not.toContain("mine");
  });
});

describe("the pending proposal limit", () => {
  it("refuses a proposal past 50 waiting ones, and takes one again after a decision", async () => {
    const { store } = setup();
    const preset = await seed(store);
    const notes = await seed(store, { name: "Notes", auto_improve: true, content: "a" });
    const ids: string[] = [];
    for (let index = 0; index < PRESET_LIMITS.pendingProposals; index += 1)
      ids.push(
        proposed(
          await store.proposeUpdate(
            { preset: preset.id, content: `c${String(index)}`, note: "n" },
            inTurn(),
          ),
        ).id,
      );
    for (const call of [
      () => store.proposeUpdate({ preset: preset.id, content: "more", note: "n" }, inTurn()),
      () =>
        store.proposeCreate({ name: "New", description: "", content: "c", note: "n" }, inTurn()),
    ]) {
      const error = await refusal(call());
      expect(error.code).toBe("invalid_params");
      expect(error.message).toContain("50 preset proposals already wait");
    }
    expect(store.proposals("pending")).toHaveLength(PRESET_LIMITS.pendingProposals);
    // An automatic change stores no pending proposal and is not limited.
    expect(
      (await store.proposeUpdate({ preset: notes.id, edits: edit("a", "b"), note: "n" }, inTurn()))
        .kind,
    ).toBe("applied");
    await store.decide(defined(ids[0]), "reject", "user");
    expect(
      (await store.proposeUpdate({ preset: preset.id, content: "more", note: "n" }, inTurn())).kind,
    ).toBe("proposed");
  });

  it("counts the proposals whose write is under way", async () => {
    const { store } = setup();
    const preset = await seed(store);
    for (let index = 0; index < PRESET_LIMITS.pendingProposals - 1; index += 1)
      await store.proposeUpdate(
        { preset: preset.id, content: `c${String(index)}`, note: "n" },
        inTurn(),
      );
    const results = await Promise.allSettled([
      store.proposeCreate({ name: "One", description: "", content: "c", note: "n" }, inTurn()),
      store.proposeCreate({ name: "Two", description: "", content: "c", note: "n" }, inTurn()),
    ]);
    expect(results.map((result) => result.status).toSorted()).toEqual(["fulfilled", "rejected"]);
    expect(store.proposals("pending")).toHaveLength(PRESET_LIMITS.pendingProposals);
  });
});

/** A preset and a pending proposal whose edit's new_text holds its old_text, so applying it twice shows. */
async function withSelfContainingEdit() {
  const fixture = setup();
  const preset = await seed(fixture.store);
  const proposal = proposed(
    await fixture.store.proposeUpdate(
      { preset: preset.id, edits: edit("- two\n", "- two\n- three\n"), note: "n" },
      inTurn(),
    ),
  );
  return { ...fixture, preset, proposal };
}

describe("an accept that stopped part-way", () => {
  const applied = "# Rules\n\n- one\n- two\n- three\n";

  it("finishes the proposal without applying it again", async () => {
    const { store, tables, preset, proposal } = await withSelfContainingEdit();
    tables.proposals.failPuts(1);
    await expect(store.decide(proposal.id, "accept", "user")).rejects.toThrow("write failed");
    expect(store.proposal(proposal.id).status).toBe("pending");
    const after = defined(store.get(preset.id));
    expect(after.content).toBe(applied);
    expect(store.versions(preset.id)[0]?.proposal).toBe(proposal.id);
    const again = await store.decide(proposal.id, "accept", "user");
    expect(again.proposal).toMatchObject({
      status: "accepted",
      result_rev: after.rev,
      previous_version: 1,
    });
    expect(again.preset).toEqual(after);
    expect(store.versions(preset.id)).toHaveLength(1);
  });

  it("finishes it without applying it again after the user changed the preset meanwhile", async () => {
    const { store, tables, preset, proposal } = await withSelfContainingEdit();
    tables.proposals.failPuts(1);
    await expect(store.decide(proposal.id, "accept", "user")).rejects.toThrow("write failed");
    await store.update({ id: preset.id, content: `${applied}- four\n` });
    const again = await store.decide(proposal.id, "accept", "user");
    const now = defined(store.get(preset.id));
    // The rev is the preset's as it is now, the user's change included.
    expect(again.proposal).toMatchObject({ status: "accepted", result_rev: now.rev });
    expect(now.content).toBe(`${applied}- four\n`);
  });

  it("finishes it without applying it again after its version was pruned", async () => {
    const { store, tables, preset, proposal } = await withSelfContainingEdit();
    tables.proposals.failPuts(1);
    await expect(store.decide(proposal.id, "accept", "user")).rejects.toThrow("write failed");
    // Later user edits that keep the edit's old_text, until the accept's version is pruned.
    let content = applied;
    for (let index = 0; index <= PRESET_LIMITS.versions; index += 1) {
      content = `${content}- n${String(index)}\n`;
      await store.update({ id: preset.id, content });
    }
    expect(store.versions(preset.id).some((version) => version.proposal === proposal.id)).toBe(
      false,
    );
    const again = await store.decide(proposal.id, "accept", "user");
    expect(again.proposal.status).toBe("accepted");
    expect(defined(store.get(preset.id)).content).toBe(content);
  });

  it("keeps the user's later description when a description-only accept is retried", async () => {
    const { store, tables } = setup();
    const preset = await seed(store);
    const proposal = proposed(
      await store.proposeUpdate({ preset: preset.id, description: "Agent's", note: "n" }, inTurn()),
    );
    tables.proposals.failPuts(1);
    await expect(store.decide(proposal.id, "accept", "user")).rejects.toThrow("write failed");
    // No version for a description, but the receipt is in the preset record.
    expect(store.versions(preset.id)).toEqual([]);
    expect(defined(store.get(preset.id))).toMatchObject({
      description: "Agent's",
      applied: [proposal.id],
    });
    await store.update({ id: preset.id, description: "User's" });
    const again = await store.decide(proposal.id, "accept", "user");
    expect(again.proposal.status).toBe("accepted");
    expect(defined(store.get(preset.id)).description).toBe("User's");
  });

  it("does not create a preset twice when a create accept is retried", async () => {
    const { store, tables } = setup();
    const proposal = proposed(
      await store.proposeCreate(
        { name: "Lighting", description: "", content: "c", note: "n" },
        inTurn(),
      ),
    );
    tables.proposals.failPuts(1);
    await expect(store.decide(proposal.id, "accept", "user")).rejects.toThrow("write failed");
    const made = defined(store.list()[0]);
    expect(made.applied).toEqual([proposal.id]);
    const again = await store.decide(proposal.id, "accept", "user");
    expect(again.proposal).toMatchObject({ status: "accepted", created_preset: made.id });
    expect(again.preset?.id).toBe(made.id);
    expect(store.list()).toHaveLength(1);
  });

  it("ends a proposal accepted when a reject comes after its change was written", async () => {
    const { store, tables } = setup();
    const created = proposed(
      await store.proposeCreate(
        { name: "Lighting", description: "", content: "c", note: "n" },
        inTurn(),
      ),
    );
    tables.proposals.failPuts(1);
    await expect(store.decide(created.id, "accept", "user")).rejects.toThrow("write failed");
    const made = defined(store.list()[0]);
    // The preset exists: a reject cannot take that back, and the proposal must not say it was never applied.
    const rejected = await store.decide(created.id, "reject", "user");
    expect(rejected.proposal).toMatchObject({ status: "accepted", created_preset: made.id });
    expect(store.list()).toHaveLength(1);

    const update = proposed(
      await store.proposeUpdate(
        { preset: made.id, content: "changed", note: "n" },
        { ...inTurn(), delegated: false },
      ),
    );
    tables.proposals.failPuts(1);
    await expect(store.decide(update.id, "accept", "user")).rejects.toThrow("write failed");
    expect(defined(store.get(made.id)).content).toBe("changed");
    const second = await store.decide(update.id, "reject", "user");
    expect(second.proposal.status).toBe("accepted");
    expect(defined(store.get(made.id)).content).toBe("changed");
    // A proposal whose change was never written is rejected as before.
    const plain = proposed(
      await store.proposeUpdate(
        { preset: made.id, content: "again", note: "n" },
        { ...inTurn(), delegated: false },
      ),
    );
    expect((await store.decide(plain.id, "reject", "user")).proposal.status).toBe("rejected");
    expect(defined(store.get(made.id)).content).toBe("changed");
  });

  it("does not create a preset twice when the user renamed it before the retry", async () => {
    const { store, tables } = setup();
    const proposal = proposed(
      await store.proposeCreate(
        { name: "Lighting", description: "", content: "c", note: "n" },
        inTurn(),
      ),
    );
    tables.proposals.failPuts(1);
    await expect(store.decide(proposal.id, "accept", "user")).rejects.toThrow("write failed");
    const made = defined(store.list()[0]);
    // The proposal still waits, so the rename keeps its receipt.
    const renamed = await store.update({ id: made.id, name: "Light" });
    expect(renamed.applied).toEqual([proposal.id]);
    const again = await store.decide(proposal.id, "accept", "user");
    expect(again.proposal).toMatchObject({ status: "accepted", created_preset: made.id });
    expect(store.list().map((preset) => preset.name)).toEqual(["Light"]);
  });

  it("applies it once when the first accept stopped before the preset was written", async () => {
    const { store, tables, preset, proposal } = await withSelfContainingEdit();
    tables.presets.failPuts(1);
    await expect(store.decide(proposal.id, "accept", "user")).rejects.toThrow("write failed");
    expect(defined(store.get(preset.id)).content).toBe(preset.content);
    const again = await store.decide(proposal.id, "accept", "user");
    expect(again.proposal.status).toBe("accepted");
    expect(defined(store.get(preset.id)).content).toBe(applied);
    // The first accept's version is left over beside the second's.
    expect(store.versions(preset.id).map((version) => version.proposal)).toEqual([
      proposal.id,
      proposal.id,
    ]);
  });
});

describe("the receipts of accepted proposals", () => {
  it("are dropped by the next write once the proposal is finished", async () => {
    const { store } = setup();
    const preset = await seed(store, { auto_improve: true, content: "a" });
    const proposal = proposed(
      await store.proposeUpdate({ preset: preset.id, content: "b", note: "n" }, inTurn()),
    );
    const accepted = await store.decide(proposal.id, "accept", "user");
    expect(accepted.preset?.applied).toEqual([proposal.id]);
    // The rev is the content's alone.
    expect(accepted.preset?.rev).toBe(
      createHash("sha256").update("b", "utf8").digest("hex").slice(0, 8),
    );
    // An automatic change is a write like any other.
    await store.proposeUpdate({ preset: preset.id, edits: edit("b", "c"), note: "n" }, inTurn());
    expect(defined(store.get(preset.id)).applied).toBeUndefined();
  });

  it("are dropped by a user's write too, and kept for a proposal that still waits", async () => {
    const { store, tables } = setup();
    const preset = await seed(store);
    const done = proposed(
      await store.proposeUpdate({ preset: preset.id, description: "one", note: "n" }, inTurn()),
    );
    await store.decide(done.id, "accept", "user");
    const stuck = proposed(
      await store.proposeUpdate({ preset: preset.id, description: "two", note: "n" }, inTurn()),
    );
    tables.proposals.failPuts(1);
    await expect(store.decide(stuck.id, "accept", "user")).rejects.toThrow("write failed");
    expect(defined(store.get(preset.id)).applied).toEqual([stuck.id]);
    await store.update({ id: preset.id, inline: true });
    expect(defined(store.get(preset.id)).applied).toEqual([stuck.id]);
    await store.decide(stuck.id, "accept", "user");
    await store.update({ id: preset.id, inline: false });
    expect(defined(store.get(preset.id)).applied).toBeUndefined();
  });

  it("are left out of the list form", async () => {
    const { store } = setup();
    const proposal = proposed(
      await store.proposeCreate({ name: "N", description: "", content: "c", note: "n" }, inTurn()),
    );
    const { preset } = await store.decide(proposal.id, "accept", "user");
    expect(defined(preset).applied).toEqual([proposal.id]);
    expect(presetInfo(defined(preset))).not.toHaveProperty("applied");
  });
});

describe("deleting a preset that fails part-way", () => {
  it("never leaves versions of a preset that is gone", async () => {
    const { store, tables } = setup();
    const preset = await seed(store);
    await store.update({ id: preset.id, content: "two" });
    await store.update({ id: preset.id, content: "three" });
    const pending = proposed(
      await store.proposeUpdate({ preset: preset.id, content: "four", note: "n" }, inTurn()),
    );
    tables.versions.failDeletes(1);
    await expect(store.remove(preset.id)).rejects.toThrow("delete failed");
    // The proposals are ended first; the preset and its versions are still there.
    expect(store.proposal(pending.id).status).toBe("failed");
    expect(store.get(preset.id)).toBeDefined();
    expect(tables.versions.records.size).toBe(2);
    tables.presets.failDeletes(1);
    await expect(store.remove(preset.id)).rejects.toThrow("delete failed");
    // The versions go before the preset record: a preset without versions, never the other way round.
    expect(store.get(preset.id)).toBeDefined();
    expect(tables.versions.records.size).toBe(0);
    await store.remove(preset.id);
    expect(store.get(preset.id)).toBeUndefined();
  });
});

describe("context tags", () => {
  it("cleans, de-duplicates and stores the tags of a new preset; an empty field is not stored", async () => {
    const { store } = setup();
    const preset = await store.create({
      name: "Tagged",
      content: "c",
      families: [" sdxl ", "flux1", "sdxl", ""],
      roles: ["producer", "producer"],
      kinds: [],
    });
    expect(preset.families).toEqual(["sdxl", "flux1"]);
    expect(preset.roles).toEqual(["producer"]);
    expect(preset).not.toHaveProperty("kinds");
    const plain = await store.create({ name: "Plain", content: "c" });
    expect(plain).not.toHaveProperty("families");
    expect(plain).not.toHaveProperty("roles");
  });

  it("refuses an unknown family, role or kind and more than twelve values with a clear sentence", async () => {
    const { store } = setup();
    const family = await refusal(store.create({ name: "A", content: "c", families: ["nope"] }));
    expect(family.code).toBe("invalid_params");
    expect(family.message).toContain('Unknown model family "nope"');
    expect(family.message).toContain("sdxl");
    expect(
      (await refusal(store.create({ name: "B", content: "c", roles: ["boss"] }))).message,
    ).toContain("director, writer, planner, producer, reviewer");
    expect(
      (await refusal(store.create({ name: "C", content: "c", kinds: ["music"] }))).message,
    ).toContain("character, location, style, shot, audio");
    const many = Array.from({ length: 13 }, (_, index) => `kind${String(index)}`);
    expect(
      (await refusal(store.create({ name: "D", content: "c", families: many }))).message,
    ).toContain("the most is 12");
    expect(store.list()).toEqual([]);
  });

  it("changes tags as the user: a given field replaces, an empty one removes, the rest stay; no version", async () => {
    const { store, tables } = setup();
    const preset = await store.create({
      name: "T",
      content: "c",
      kinds: ["shot"],
      roles: ["planner"],
    });
    const updated = await store.update({ id: preset.id, kinds: ["character", "audio"], roles: [] });
    expect(updated.kinds).toEqual(["character", "audio"]);
    expect(updated).not.toHaveProperty("roles");
    expect(tables.versions.records.size).toBe(0);
    const kept = await store.update({ id: preset.id, description: "d" });
    expect(kept.kinds).toEqual(["character", "audio"]);
    // A restore brings back name and content only; the tags stay as they are now.
    await store.update({ id: preset.id, content: "two" });
    const restored = await store.restore(preset.id, 1);
    expect(restored).toMatchObject({ content: "c", kinds: ["character", "audio"] });
    expect(JSON.stringify([...tables.versions.records.values()])).not.toContain("character");
  });

  it("reads a record from before the tags", async () => {
    const { store, tables } = setup();
    const preset = await seed(store);
    expect(tables.presets.records.get(preset.id)).not.toHaveProperty("families");
    expect(store.require(preset.id).kinds).toBeUndefined();
  });

  it("proposes a tag change instead of applying it, even under auto-improve, and applies it on accept", async () => {
    const { store, tables } = setup();
    const preset = await seed(store, { auto_improve: true });
    const outcome = await store.proposeUpdate(
      {
        preset: preset.id,
        edits: edit("- one", "- one!"),
        kinds: ["character"],
        note: "tag it",
      },
      inTurn(),
    );
    const proposal = proposed(outcome);
    expect(outcome).toMatchObject({ reason: "approval" });
    expect(proposal.kinds).toEqual(["character"]);
    expect(store.require(preset.id).content).toBe(preset.content);
    const decided = await store.decide(proposal.id, "accept", "user");
    expect(decided.preset).toMatchObject({ kinds: ["character"] });
    expect(decided.preset?.content).toContain("- one!");
    expect(tables.versions.records.size).toBe(1);
  });

  it("proposes only the tag fields that differ, and refuses a call that changes nothing", async () => {
    const { store } = setup();
    const preset = await store.create({ name: "T", content: "c", roles: ["writer"] });
    const refused = await refusal(
      store.proposeUpdate({ preset: preset.id, roles: ["writer"], note: "n" }, inTurn()),
    );
    expect(refused.message).toContain("exactly as it is");
    const proposal = proposed(
      await store.proposeUpdate(
        { preset: preset.id, roles: ["writer"], families: ["flux1"], note: "n" },
        inTurn(),
      ),
    );
    expect(proposal.families).toEqual(["flux1"]);
    expect(proposal).not.toHaveProperty("roles");
    const empty = proposed(
      await store.proposeUpdate({ preset: preset.id, roles: [], note: "n" }, inTurn("2")),
    );
    expect(empty.roles).toEqual([]);
    const applied = await store.decide(empty.id, "accept", "user");
    expect(applied.preset).not.toHaveProperty("roles");
  });

  it("stores the tags of a proposed new preset and gives them to the preset on accept", async () => {
    const { store } = setup();
    const proposal = proposed(
      await store.proposeCreate(
        {
          name: "New",
          description: "d",
          content: "c",
          roles: ["director"],
          kinds: ["shot", "shot"],
          note: "n",
        },
        inTurn(),
      ),
    );
    expect(proposal).toMatchObject({ roles: ["director"], kinds: ["shot"] });
    const { preset } = await store.decide(proposal.id, "accept", "user");
    expect(preset).toMatchObject({ roles: ["director"], kinds: ["shot"] });
    await refusal(
      store.proposeCreate(
        { name: "Bad", description: "", content: "c", kinds: ["music"], note: "n" },
        inTurn(),
      ),
    );
    expect(store.proposals("pending")).toEqual([]);
  });
});
