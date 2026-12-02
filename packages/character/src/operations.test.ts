/**
 * Tests of the character operations over the real project layer: the operation table, the refusals before a record is
 * written, creating and updating, proposals and `base`, references, roles, copying between projects, agent
 * permissions, the two reads, undo, and caller-given IDs that are names of prototype members.
 */
import { describe, expect, it, vi } from "vitest";
import type { OperationSpec } from "@cs/project";
import type { AssetId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { characterReferenceKind } from "./reducer.ts";
import { OPERATION_LABELS } from "./strings.ts";
import { mount } from "./testing/operations.ts";
import {
  CHAR_LIMITS,
  CHAR_OPERATIONS,
  type CharGetReport,
  type CharListReport,
  type CharMadeReport,
  type CharReferencesReport,
  type CharUpdateReport,
} from "./types.ts";

/** @returns the refusal's code and message of a rejected promise. */
async function refusal(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error && "code" in error && typeof error.code === "string") {
      return { code: error.code, message: error.message };
    }
    throw error;
  }
  throw new Error("Expected the call to be refused.");
}

/** @returns the number of words in a text. */
function wordsOf(text: string): number {
  return text.split(/\s+/u).filter((word) => word !== "").length;
}

type Fixture = Awaited<ReturnType<typeof mount>>;

/** @returns the images `n` fresh image assets. */
function images(f: Fixture, count: number, prefix = "img"): AssetId[] {
  return Array.from({ length: count }, (_, index) => f.upload(`${prefix}${String(index)}.png`));
}

/** @returns four fresh image assets, as a tuple so each can be named. */
function four(f: Fixture): [AssetId, AssetId, AssetId, AssetId] {
  return [f.upload("a.png"), f.upload("b.png"), f.upload("c.png"), f.upload("d.png")];
}

describe("the operation table", () => {
  it("declares the ten operations with their agent values, flags and labels", async () => {
    const f = await mount();
    const table = Object.fromEntries(
      f.operations.map((spec) => [
        spec.name,
        { agent: spec.agent ?? "run", readOnly: spec.readOnly === true },
      ]),
    );
    expect(table).toEqual({
      "char.create": { agent: "propose", readOnly: false },
      "char.update": { agent: "propose", readOnly: false },
      "char.delete": { agent: "none", readOnly: false },
      "char.add_references": { agent: "run", readOnly: false },
      "char.remove_reference": { agent: "propose", readOnly: false },
      "char.set_reference": { agent: "none", readOnly: false },
      "char.set_roles": { agent: "none", readOnly: false },
      "char.copy": { agent: "none", readOnly: false },
      "char.import_shared": { agent: "propose", readOnly: false },
      "char.sync_shared": { agent: "propose", readOnly: false },
      "char.list": { agent: "run", readOnly: true },
      "char.get": { agent: "run", readOnly: true },
    });
    expect(Object.values(CHAR_OPERATIONS).toSorted()).toEqual(Object.keys(table).toSorted());
    const labels = Object.entries(CHAR_OPERATIONS).map(([key, name]) => [
      name,
      Reflect.get(OPERATION_LABELS, key),
    ]);
    for (const spec of f.operations) {
      expect([
        spec.component,
        spec.version,
        spec.resource,
        spec.deterministic,
        spec.outputs,
      ]).toEqual(["char", "1", "none", false, []]);
      expect(labels).toContainEqual([spec.name, spec.label]);
      expect(spec.description.length).toBeGreaterThan(0);
      expect(wordsOf(spec.description)).toBeLessThanOrEqual(110);
    }
  });
});

describe("char.create", () => {
  it("makes a character from the cleaned profile; the record is its ID and its time", async () => {
    const f = await mount();
    const portrait = f.upload("face.png");
    const result = await f.run(
      CHAR_OPERATIONS.create,
      {
        name: "  Hana  ",
        summary: " A knight ",
        appearance: "tall\nred hair",
        prompt_tags: [" red hair ", "", "red hair", "Red Hair"],
        negative_tags: ["blur"],
        notes: "# Notes",
      },
      { inputs: { portrait: [portrait] } },
    );
    const record = f.defined(result.record);
    expect(record.status).toBe("done");
    const made = f.item(record.id);
    expect(made).toMatchObject({
      id: record.id,
      name: "Hana",
      summary: "A knight",
      appearance: "tall\nred hair",
      personality: "",
      prompt_tags: ["red hair", "Red Hair"],
      negative_tags: ["blur"],
      notes: "# Notes",
      portrait,
      references: [],
      created_at: record.created_at,
      updated_at: record.created_at,
    });
    expect(made).not.toHaveProperty("copied_from");
    expect(f.report<CharMadeReport>(result).new_roles).toEqual([]);
    expect(f.slice().roles).toHaveLength(6);
  });

  it("refuses what breaks a rule and writes nothing", async () => {
    const f = await mount();
    await f.make("Hana");
    const before = f.count();
    const text = f.upload("note.txt", "text/plain");
    const [one, two] = images(f, 2);
    const cases: Array<
      [Record<string, unknown>, Record<string, AssetId[]> | undefined, string, string]
    > = [
      [{ name: "   " }, undefined, "invalid_params", "empty"],
      [{ name: "a\nb" }, undefined, "invalid_params", "one line"],
      [{ name: "n".repeat(61) }, undefined, "invalid_params", "60"],
      [{ name: " hANA " }, undefined, "invalid_params", "already has"],
      [{ name: "X", summary: "a\nb" }, undefined, "invalid_params", "one line"],
      [{ name: "X", summary: "s".repeat(201) }, undefined, "invalid_params", "200"],
      [{ name: "X", appearance: "s".repeat(4001) }, undefined, "invalid_params", "4000"],
      [{ name: "X", notes: "s".repeat(20_001) }, undefined, "invalid_params", "20000"],
      [{ name: "X", prompt_tags: ["a,b"] }, undefined, "invalid_params", "comma"],
      [{ name: "X", negative_tags: ["t".repeat(61)] }, undefined, "invalid_params", "60"],
      [
        { name: "X", prompt_tags: Array.from({ length: 61 }, (_, i) => `t${String(i)}`) },
        undefined,
        "invalid_params",
        "60 tags",
      ],
      [{ name: "X" }, { portrait: [text] }, "invalid_inputs", "not an image"],
      [{ name: "X" }, { portrait: [one ?? text, two ?? text] }, "invalid_inputs", "one portrait"],
      [{}, undefined, "invalid_params", "name"],
    ];
    for (const [params, inputs, code, text_] of cases) {
      const error = await refusal(
        f.run(CHAR_OPERATIONS.create, params, inputs === undefined ? {} : { inputs }),
      );
      expect([error.code, error.message]).toEqual([code, expect.stringContaining(text_)]);
    }
    const unknown = f.upload("ghost.png");
    f.blobs.delete(unknown);
    f.modules.assets.created.delete(unknown);
    expect(
      (
        await refusal(
          f.run(CHAR_OPERATIONS.create, { name: "X" }, { inputs: { portrait: [unknown] } }),
        )
      ).code,
    ).toBe("unknown_asset");
    expect(f.count()).toBe(before);
  });

  it("treats a decomposed name as the composed one: create refuses it and a lookup finds either", async () => {
    const f = await mount();
    const id = await f.make("하나");
    const decomposed = "하나".normalize("NFD");
    expect(decomposed).not.toBe("하나");
    expect(await refusal(f.run(CHAR_OPERATIONS.create, { name: decomposed }))).toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining("already has"),
    });
    const result = await f.run(CHAR_OPERATIONS.get, { character: decomposed });
    expect(f.report<{ character: { id: string } }>(result).character.id).toBe(id);
  });

  it("refuses NEL, vertical tab and form feed in a name like any line break", async () => {
    const f = await mount();
    for (const mark of ["\u0085", "\u000B", "\u000C"]) {
      expect(await refusal(f.run(CHAR_OPERATIONS.create, { name: `a${mark}b` }))).toMatchObject({
        code: "invalid_params",
        message: expect.stringContaining("one line"),
      });
    }
  });

  it("refuses the 201st character", async () => {
    const f = await mount();
    for (let index = 0; index < CHAR_LIMITS.characters; index += 1)
      await f.make(`N${String(index)}`);
    expect(await refusal(f.run(CHAR_OPERATIONS.create, { name: "One more" }))).toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining("200"),
    });
  });
});

describe("char.update", () => {
  it("replaces whole fields, names the character by name or by ID, and sets the update time", async () => {
    const f = await mount();
    const id = await f.make("Hana", { appearance: "tall", prompt_tags: ["a", "b"] });
    const result = await f.run(CHAR_OPERATIONS.update, {
      character: " hana ",
      changes: { name: "Hana K", prompt_tags: ["c"], summary: " one line ", notes: "n" },
    });
    expect(f.report<CharUpdateReport>(result)).toMatchObject({
      character: id,
      changed: { name: "Hana K", prompt_tags: ["c"], summary: "one line", notes: "n" },
      skipped: [],
    });
    const made = f.item(id);
    expect(made).toMatchObject({ name: "Hana K", appearance: "tall", prompt_tags: ["c"] });
    expect(made.updated_at).toBe(f.defined(result.record).created_at);
    // By ID, clearing a field with an empty text.
    await f.run(CHAR_OPERATIONS.update, { character: id, changes: { appearance: "  " } });
    expect(f.item(id).appearance).toBe("");
  });

  it("takes the project's only character when the call leaves it out, and lists names otherwise", async () => {
    const f = await mount();
    const id = await f.make("Hana");
    await f.run(CHAR_OPERATIONS.update, { changes: { summary: "x" } });
    expect(f.item(id).summary).toBe("x");
    await f.make("Ren");
    expect(
      await refusal(f.run(CHAR_OPERATIONS.update, { changes: { summary: "y" } })),
    ).toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining('"Ren"'),
    });
  });

  it("sets and clears the portrait", async () => {
    const f = await mount();
    const [first, second] = images(f, 2);
    const id = await f.make("Hana", {}, { inputs: { portrait: [f.defined(first)] } });
    await f.run(
      CHAR_OPERATIONS.update,
      { character: id },
      { inputs: { portrait: [f.defined(second)] } },
    );
    expect(f.item(id).portrait).toBe(second);
    const result = await f.run(CHAR_OPERATIONS.update, { character: id, clear_portrait: true });
    expect(f.report<CharUpdateReport>(result).changed).toEqual({ portrait: null });
    expect(f.item(id).portrait).toBeNull();
  });

  it("refuses what breaks a rule or changes nothing", async () => {
    const f = await mount();
    const id = await f.make("Hana", { summary: "s" });
    await f.make("Ren");
    const portrait = f.upload("face.png");
    const text = f.upload("note.txt", "text/plain");
    const before = f.count();
    const cases: Array<
      [Record<string, unknown>, Record<string, AssetId[]> | undefined, string, string]
    > = [
      [{ character: id }, undefined, "invalid_params", "Nothing would change"],
      [{ character: id, changes: {} }, undefined, "invalid_params", "Nothing would change"],
      [
        { character: id, changes: { summary: " s " } },
        undefined,
        "invalid_params",
        "Nothing would change",
      ],
      [
        { character: id, clear_portrait: true },
        undefined,
        "invalid_params",
        "Nothing would change",
      ],
      [
        { character: id, clear_portrait: true },
        { portrait: [portrait] },
        "invalid_params",
        "not both",
      ],
      [{ character: id, changes: { name: " REN " } }, undefined, "invalid_params", "already has"],
      [{ character: id, changes: { name: "" } }, undefined, "invalid_params", "empty"],
      [{ character: id, changes: { summary: "a\nb" } }, undefined, "invalid_params", "one line"],
      [{ character: id, changes: { prompt_tags: "x" } }, undefined, "invalid_params", "changes."],
      [{ character: id, changes: { portrait: "x" } }, undefined, "invalid_params", "changes."],
      [{ character: id }, { portrait: [text] }, "invalid_inputs", "not an image"],
      [
        { character: "nobody", changes: { summary: "x" } },
        undefined,
        "invalid_params",
        "no character",
      ],
    ];
    for (const [params, inputs, code, message] of cases) {
      const error = await refusal(
        f.run(CHAR_OPERATIONS.update, params, inputs === undefined ? {} : { inputs }),
      );
      expect(error).toEqual({ code, message: expect.stringContaining(message) });
    }
    expect(f.count()).toBe(before);
    // The name of the character itself, in another case, is fine.
    await f.run(CHAR_OPERATIONS.update, { character: id, changes: { name: "HANA" } });
    expect(f.item(id).name).toBe("HANA");
  });

  it("undo restores the earlier profile: the history is the version store", async () => {
    const f = await mount();
    const id = await f.make("Hana", { appearance: "tall" });
    await f.run(CHAR_OPERATIONS.update, {
      character: id,
      changes: { appearance: "short", notes: "n" },
    });
    expect(f.item(id).appearance).toBe("short");
    await f.undo();
    expect(f.item(id)).toMatchObject({ appearance: "tall", notes: "" });
  });
});

describe("proposals of char.update", () => {
  it("stores the character ID and `base`, drops fields equal to the current ones", async () => {
    const f = await mount();
    const portrait = f.upload("face.png");
    const id = await f.make(
      "Hana",
      { appearance: "tall", prompt_tags: ["a"], summary: "s" },
      { inputs: { portrait: [portrait] } },
    );
    const proposal = await f.propose(CHAR_OPERATIONS.update, {
      changes: { appearance: "short", prompt_tags: ["a"], summary: " s ", notes: "n" },
      base: { appearance: "forged" },
    });
    const params = standIn<Record<string, unknown>>(proposal.params["params"]);
    expect(params).toEqual({
      character: id,
      changes: { appearance: "short", notes: "n" },
      // A text-only call does not record the portrait.
      base: { appearance: "tall", notes: "" },
    });
    // The same call folds into the pending proposal, also after an unrelated portrait change.
    const [other] = images(f, 1);
    await f.run(
      CHAR_OPERATIONS.update,
      { character: id },
      { inputs: { portrait: [f.defined(other)] } },
    );
    expect(portrait).not.toBe(f.item(id).portrait);
    const again = await f.propose(CHAR_OPERATIONS.update, {
      character: "Hana",
      changes: { appearance: "short", prompt_tags: ["a"], summary: "s", notes: "n" },
    });
    expect(again.id).toBe(proposal.id);
    expect(f.item(id).appearance).toBe("tall");
  });

  it("pins a reference-removal proposal to the character's ID, whatever name it was made with", async () => {
    const f = await mount();
    const [image] = images(f, 1);
    const shared = f.defined(image);
    const hana = await f.make("Hana");
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { character: hana, role: "full" },
      { inputs: { image: [shared] } },
    );
    const proposal = await f.propose(
      CHAR_OPERATIONS.removeReference,
      { character: "hana" },
      { inputs: { image: [shared] } },
    );
    expect(standIn<Record<string, unknown>>(proposal.params["params"])).toEqual({
      character: hana,
    });

    // The name changes hands: the first character is renamed and another takes the old name and the same image.
    await f.run(CHAR_OPERATIONS.update, { character: hana, changes: { name: "Hana the first" } });
    const other = await f.make("Hana");
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { character: other, role: "full" },
      { inputs: { image: [shared] } },
    );
    // Running the stored call removes the reference from the character it was proposed for.
    await f.run(
      CHAR_OPERATIONS.removeReference,
      standIn<Record<string, unknown>>(proposal.params["params"]),
      { inputs: { image: [shared] } },
    );
    expect(f.item(hana).references).toEqual([]);
    expect(f.item(other).references.map((reference) => reference.asset)).toEqual([shared]);
  });

  it("stores no `changes` when only the portrait changes, and refuses a proposal that changes nothing", async () => {
    const f = await mount();
    const [portrait] = images(f, 1);
    const id = await f.make("Hana", { summary: "s" });
    const proposal = await f.propose(
      CHAR_OPERATIONS.update,
      { character: id, changes: { summary: "s" } },
      { inputs: { portrait: [f.defined(portrait)] } },
    );
    expect(proposal.params["params"]).toEqual({ character: id, base: { portrait: null } });
    expect(
      await refusal(
        f.propose(CHAR_OPERATIONS.update, { character: id, changes: { summary: "s" } }),
      ),
    ).toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining("Nothing would change"),
    });
    expect(
      (
        await refusal(
          f.propose(CHAR_OPERATIONS.update, { character: id, changes: { name: "x".repeat(61) } }),
        )
      ).code,
    ).toBe("invalid_params");
  });

  it("skips a field that changed since the proposal and applies the others", async () => {
    const f = await mount();
    const id = await f.make("Hana", { appearance: "tall", personality: "calm" });
    const proposal = await f.propose(CHAR_OPERATIONS.update, {
      character: id,
      changes: { appearance: "short", personality: "wild", notes: "n" },
    });
    // The user edits one proposed field in the meantime.
    await f.run(CHAR_OPERATIONS.update, { character: id, changes: { personality: "shy" } });
    const accepted = await f.run(
      CHAR_OPERATIONS.update,
      standIn<Record<string, unknown>>(proposal.params["params"]),
    );
    expect(f.report<CharUpdateReport>(accepted)).toMatchObject({
      changed: { appearance: "short", notes: "n" },
      skipped: ["personality"],
    });
    expect(f.item(id)).toMatchObject({ appearance: "short", personality: "shy", notes: "n" });
  });

  it("refuses to run when every proposed field changed since, and a portrait is skipped like a field", async () => {
    const f = await mount();
    const [first, second, third] = images(f, 3);
    const id = await f.make(
      "Hana",
      { appearance: "tall" },
      { inputs: { portrait: [f.defined(first)] } },
    );
    const proposal = await f.propose(
      CHAR_OPERATIONS.update,
      { character: id, changes: { appearance: "short" } },
      { inputs: { portrait: [f.defined(second)] } },
    );
    const proposed = standIn<Record<string, unknown>>(proposal.params["params"]);
    const inputs = { portrait: [f.defined(second)] };
    await f.run(
      CHAR_OPERATIONS.update,
      { character: id },
      { inputs: { portrait: [f.defined(third)] } },
    );
    // Only the portrait moved on: the appearance is applied, the portrait is skipped.
    const partial = await f.run(CHAR_OPERATIONS.update, proposed, { inputs });
    expect(f.report<CharUpdateReport>(partial)).toMatchObject({
      changed: { appearance: "short" },
      skipped: ["portrait"],
    });
    expect(f.item(id).portrait).toBe(third);
    // Now the proposal's appearance is stale too.
    await f.run(CHAR_OPERATIONS.update, { character: id, changes: { appearance: "taller" } });
    const count = f.count();
    expect(await refusal(f.run(CHAR_OPERATIONS.update, proposed, { inputs }))).toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining(
        "Every field of this proposal has changed since it was made, so accepting it would change nothing. Reject it; the agent can read the character again and propose again.",
      ),
    });
    expect(f.count()).toBe(count);
  });

  it("records the portrait in `base` for `clear_portrait` too, and a proposal without it is not conditioned on it", async () => {
    const f = await mount();
    const [first, second] = images(f, 2);
    const id = await f.make(
      "Hana",
      { appearance: "tall" },
      { inputs: { portrait: [f.defined(first)] } },
    );
    const clearing = await f.propose(CHAR_OPERATIONS.update, {
      character: id,
      clear_portrait: true,
    });
    expect(standIn<Record<string, unknown>>(clearing.params["params"])["base"]).toEqual({
      portrait: first,
    });
    const textOnly = await f.propose(CHAR_OPERATIONS.update, {
      character: id,
      changes: { appearance: "short" },
    });
    // The portrait changes meanwhile; the text-only proposal does not mind.
    await f.run(
      CHAR_OPERATIONS.update,
      { character: id },
      { inputs: { portrait: [f.defined(second)] } },
    );
    const accepted = await f.run(
      CHAR_OPERATIONS.update,
      standIn<Record<string, unknown>>(textOnly.params["params"]),
    );
    expect(f.report<CharUpdateReport>(accepted)).toMatchObject({
      changed: { appearance: "short" },
      skipped: [],
    });
  });

  it("refuses when the new name was taken in the meantime", async () => {
    const f = await mount();
    const id = await f.make("Hana");
    const proposal = await f.propose(CHAR_OPERATIONS.update, {
      character: id,
      changes: { name: "Ren" },
    });
    await f.make("ren");
    expect(
      await refusal(
        f.run(CHAR_OPERATIONS.update, standIn<Record<string, unknown>>(proposal.params["params"])),
      ),
    ).toMatchObject({ code: "invalid_params", message: expect.stringContaining("already has") });
  });
});

describe("agent permissions", () => {
  it("refuses the agent's direct run of create, update, remove_reference and delete, and runs add_references", async () => {
    const f = await mount();
    const [image] = images(f, 1);
    const id = await f.make("Hana");
    const call = { agent: true };
    const refused = [
      f.run(CHAR_OPERATIONS.create, { name: "X" }, call),
      f.run(CHAR_OPERATIONS.update, { character: id, changes: { notes: "n" } }, call),
      f.run(
        CHAR_OPERATIONS.removeReference,
        { character: id },
        { ...call, inputs: { image: [f.defined(image)] } },
      ),
      f.run(CHAR_OPERATIONS.delete, { character: id }, call),
      f.run(CHAR_OPERATIONS.setRoles, { roles: [{ label: "X" }] }, call),
      f.run(CHAR_OPERATIONS.copy, { from_project: f.other, character: "x" }, call),
    ];
    const errors = await Promise.all(refused.map(refusal));
    expect(errors.map((error) => error.code)).toEqual(
      Array(refused.length).fill("agent_not_allowed"),
    );
    const added = await f.run(
      CHAR_OPERATIONS.addReferences,
      { character: id, role: "full" },
      { ...call, inputs: { image: [f.defined(image)] } },
    );
    expect(f.defined(added.record).actor).toBe("agent");
    expect(f.item(id).references).toHaveLength(1);
  });

  it("lets an agent propose create, update and remove_reference, but not delete", async () => {
    const f = await mount();
    const [image] = images(f, 1);
    const id = await f.make("Hana");
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { role: "full" },
      { inputs: { image: [f.defined(image)] } },
    );
    const proposals = [
      f.propose(CHAR_OPERATIONS.create, { name: "Ren" }),
      f.propose(CHAR_OPERATIONS.update, { changes: { notes: "n" } }),
      f.propose(CHAR_OPERATIONS.removeReference, {}, { inputs: { image: [f.defined(image)] } }),
    ];
    for (const proposal of await Promise.all(proposals)) {
      expect(proposal.operation).toBe("proj.propose");
    }
    expect(f.item(id).notes).toBe("");
    expect(f.item(id).references).toHaveLength(1);
  });
});

describe("references", () => {
  it("adds images under a role, moves an image that has another role, keeps the ones already there", async () => {
    const f = await mount();
    const id = await f.make("Hana");
    const [a, b, c, d] = four(f);
    const first = await f.run(
      CHAR_OPERATIONS.addReferences,
      { role: "closeup", note: " front " },
      { inputs: { image: [a, b, c] } },
    );
    expect(f.report<CharReferencesReport>(first)).toMatchObject({
      character: id,
      role: "closeup",
      note: "front",
      added: [a, b, c],
      moved: [],
      kept: [],
      new_role: null,
    });
    await f.run(CHAR_OPERATIONS.addReferences, { role: "full" }, { inputs: { image: [d] } });
    const second = await f.run(
      CHAR_OPERATIONS.addReferences,
      { role: "FULL", note: "new" },
      { inputs: { image: [a, d] } },
    );
    expect(f.report<CharReferencesReport>(second)).toMatchObject({
      role: "full",
      moved: [a],
      kept: [d],
      added: [],
    });
    expect(f.item(id).references).toEqual([
      { asset: b, role: "closeup", note: "front" },
      { asset: c, role: "closeup", note: "front" },
      { asset: d, role: "full", note: "new" },
      { asset: a, role: "full", note: "new" },
    ]);
    // Without a note the kept image keeps its note; the added one has none.
    const [e] = images(f, 1, "more");
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { role: "full" },
      { inputs: { image: [d, f.defined(e)] } },
    );
    expect(
      f
        .item(id)
        .references.slice(2)
        .map((reference) => reference.note),
    ).toEqual(["new", "new", ""]);
  });

  it("finds a role by key, by label, or makes a new one", async () => {
    const f = await mount();
    const id = await f.make("Hana");
    const [a, b, c, d] = four(f);
    await f.run(CHAR_OPERATIONS.addReferences, { role: "클로즈업" }, { inputs: { image: [a] } });
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { role: " 캐릭터 시트 " },
      { inputs: { image: [b] } },
    );
    expect(f.item(id).references.map((reference) => reference.role)).toEqual(["closeup", "sheet"]);
    expect(f.slice().roles).toHaveLength(6);
    const made = await f.run(
      CHAR_OPERATIONS.addReferences,
      { role: "  Back View " },
      { inputs: { image: [c] } },
    );
    expect(f.report<CharReferencesReport>(made).new_role).toEqual({
      key: "back-view",
      label: "Back View",
    });
    expect(f.slice().roles.at(-1)).toEqual({ key: "back-view", label: "Back View" });
    await f.run(CHAR_OPERATIONS.addReferences, { role: "back-view" }, { inputs: { image: [d] } });
    expect(f.slice().roles).toHaveLength(7);
  });

  it("refuses what breaks a rule and writes nothing", async () => {
    const f = await mount();
    const id = await f.make("Hana");
    await f.make("Ren");
    const [a, b] = four(f);
    const text = f.upload("note.txt", "text/plain");
    const many = images(f, 13, "many");
    const before = f.count();
    const call = (params: Record<string, unknown>, inputs: AssetId[]) =>
      f.run(
        CHAR_OPERATIONS.addReferences,
        { character: id, ...params },
        { inputs: { image: inputs } },
      );
    const cases: Array<[Promise<unknown>, string, string]> = [
      [call({ role: "full" }, []), "invalid_inputs", "1 to 12"],
      [call({ role: "full" }, many), "invalid_inputs", "1 to 12"],
      [call({ role: "full" }, [a, a]), "invalid_inputs", "twice"],
      [call({ role: "full" }, [text]), "invalid_inputs", "not an image"],
      [call({ role: "★" }, [a]), "invalid_params", "role key"],
      [call({ role: "x".repeat(41) }, [a]), "invalid_params", "40"],
      [call({ role: "full", note: "a\nb" }, [a]), "invalid_params", "one line"],
      [call({ role: "full", note: "n".repeat(201) }, [a]), "invalid_params", "200"],
      [
        f.run(CHAR_OPERATIONS.addReferences, { role: "full" }, { inputs: { image: [b] } }),
        "invalid_params",
        "Name the character",
      ],
      [call({}, [a]), "invalid_params", "role"],
    ];
    const errors = await Promise.all(cases.map(([promise]) => refusal(promise)));
    for (const [index, [, code, message]] of cases.entries()) {
      expect(errors[index]).toEqual({ code, message: expect.stringContaining(message) });
    }
    expect(f.count()).toBe(before);
  });

  it("refuses the 201st reference and a 41st role", async () => {
    const f = await mount();
    const id = await f.make("Hana");
    for (let round = 0; round < 16; round += 1) {
      await f.run(
        CHAR_OPERATIONS.addReferences,
        { role: "full" },
        { inputs: { image: images(f, 12, `r${String(round)}-`) } },
      );
    }
    expect(f.item(id).references).toHaveLength(192);
    expect(
      await refusal(
        f.run(
          CHAR_OPERATIONS.addReferences,
          { role: "full" },
          { inputs: { image: images(f, 12, "last") } },
        ),
      ),
    ).toMatchObject({ code: "invalid_inputs", message: expect.stringContaining("200") });
    // Moving and keeping images adds no reference.
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { role: "bust" },
      { inputs: { image: images(f, 8, "fill") } },
    );
    expect(f.item(id).references).toHaveLength(200);
    const roles = Array.from({ length: CHAR_LIMITS.roles }, (_, index) => ({
      label: `Role ${String(index)}`,
    }));
    await f.run(CHAR_OPERATIONS.setRoles, { roles });
    const [image] = images(f, 1, "x");
    expect(
      await refusal(
        f.run(
          CHAR_OPERATIONS.addReferences,
          { role: "one more" },
          { inputs: { image: [f.defined(image)] } },
        ),
      ),
    ).toMatchObject({ code: "invalid_params", message: expect.stringContaining("40") });
  });

  it("removes references, leaving the images and the portrait", async () => {
    const f = await mount();
    const [a, b, c] = four(f);
    const id = await f.make("Hana", {}, { inputs: { portrait: [a] } });
    await f.run(CHAR_OPERATIONS.addReferences, { role: "full" }, { inputs: { image: [a, b, c] } });
    const stranger = f.upload("stranger.png");
    expect(
      await refusal(
        f.run(
          CHAR_OPERATIONS.removeReference,
          { character: id },
          { inputs: { image: [stranger] } },
        ),
      ),
    ).toMatchObject({
      code: "invalid_inputs",
      message: expect.stringContaining("not a reference"),
    });
    expect(
      (
        await refusal(
          f.run(CHAR_OPERATIONS.removeReference, { character: id }, { inputs: { image: [] } }),
        )
      ).code,
    ).toBe("invalid_inputs");
    await f.run(
      CHAR_OPERATIONS.removeReference,
      { character: id },
      { inputs: { image: [a, c, a] } },
    );
    expect(f.item(id).references.map((reference) => reference.asset)).toEqual([b]);
    expect(f.item(id).portrait).toBe(a);
    expect(f.blobs.has(a)).toBe(true);
  });

  it("sets the role, the note and the place of a reference", async () => {
    const f = await mount();
    const [a, b, c, d] = four(f);
    const id = await f.make("Hana");
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { role: "full", note: "n" },
      { inputs: { image: [a, b, c] } },
    );
    await f.run(CHAR_OPERATIONS.addReferences, { role: "bust" }, { inputs: { image: [d] } });
    const set = (params: Record<string, unknown>, image: AssetId) =>
      f.run(
        CHAR_OPERATIONS.setReference,
        { character: id, ...params },
        { inputs: { image: [image] } },
      );
    await set({ note: " new " }, a);
    expect(f.item(id).references[0]?.note).toBe("new");
    await set({ note: "" }, a);
    expect(f.item(id).references[0]?.note).toBe("");
    await set({ position: 1 }, a);
    expect(f.item(id).references.map((reference) => reference.asset)).toEqual([b, a, c, d]);
    await set({ position: 99 }, b);
    expect(f.item(id).references.map((reference) => reference.asset)).toEqual([a, c, b, d]);
    await set({ role: "Bust", position: 0 }, c);
    expect(f.item(id).references.map((reference) => [reference.asset, reference.role])).toEqual([
      [a, "full"],
      [b, "full"],
      [c, "bust"],
      [d, "bust"],
    ]);
    const before = f.count();
    const other = f.upload("other.png");
    const cases: Array<[Promise<unknown>, string, string]> = [
      [set({}, a), "invalid_params", "at least one"],
      [set({ role: "nonesuch" }, a), "invalid_params", "no reference role"],
      [set({ position: -1 }, a), "invalid_params", "not valid"],
      [set({ note: "x" }, other), "invalid_inputs", "not a reference"],
      [
        f.run(
          CHAR_OPERATIONS.setReference,
          { character: id, note: "x" },
          { inputs: { image: [a, b] } },
        ),
        "invalid_inputs",
        "one image",
      ],
      [
        f.run(CHAR_OPERATIONS.setReference, { note: "x" }, { inputs: { image: [a] } }),
        "invalid_params",
        "character",
      ],
    ];
    const errors = await Promise.all(cases.map(([promise]) => refusal(promise)));
    for (const [index, [, code, message]] of cases.entries()) {
      expect(errors[index]).toEqual({ code, message: expect.stringContaining(message) });
    }
    expect(f.count()).toBe(before);
  });
});

describe("char.delete", () => {
  it("removes the character, leaves its assets, and comes back with undo", async () => {
    const f = await mount();
    const [a] = four(f);
    const id = await f.make("Hana");
    await f.make("Ren");
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { character: id, role: "full" },
      { inputs: { image: [a] } },
    );
    await f.run(CHAR_OPERATIONS.delete, { character: "hana" });
    expect(Object.keys(f.slice().items)).toHaveLength(1);
    expect(f.blobs.has(a)).toBe(true);
    await f.undo();
    expect(f.item(id).references).toHaveLength(1);
  });

  it("needs a character that exists", async () => {
    const f = await mount();
    await f.make("Hana");
    expect((await refusal(f.run(CHAR_OPERATIONS.delete, {}))).code).toBe("invalid_params");
    expect(
      (await refusal(f.run(CHAR_OPERATIONS.delete, { character: "nobody" }))).message,
    ).toContain("no character");
  });
});

describe("char.set_roles", () => {
  it("replaces the list, makes a key from the label, and leaves the references with their keys", async () => {
    const f = await mount();
    const id = await f.make("Hana");
    const [a] = four(f);
    await f.run(CHAR_OPERATIONS.addReferences, { role: "full" }, { inputs: { image: [a] } });
    await f.run(CHAR_OPERATIONS.setRoles, {
      roles: [
        { label: " Pose Sheet " },
        { key: "Side View", label: "Side" },
        { key: " ", label: "Back" },
      ],
    });
    expect(f.slice().roles).toEqual([
      { key: "pose-sheet", label: "Pose Sheet" },
      { key: "side-view", label: "Side" },
      { key: "back", label: "Back" },
    ]);
    expect(f.item(id).references[0]?.role).toBe("full");
    const got = await f.run(CHAR_OPERATIONS.get, {});
    expect(f.report<CharGetReport>(got).references).toMatchObject([
      { role: "full", label: "full" },
    ]);
  });

  it("refuses an empty list, too many roles, a repeated key, and a role without a usable key or label", async () => {
    const f = await mount();
    const before = f.count();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ roles: [] }, "not valid"],
      [{ roles: Array.from({ length: 41 }, (_, i) => ({ label: `R${String(i)}` })) }, "not valid"],
      [{ roles: [{ label: "A B" }, { label: "a  b" }] }, "used twice"],
      [
        {
          roles: [
            { key: "x", label: "A" },
            { key: "X", label: "B" },
          ],
        },
        "used twice",
      ],
      [{ roles: [{ label: "★" }] }, "role key"],
      [{ roles: [{ label: "" }] }, "label"],
      [{ roles: [{ label: "L".repeat(41) }] }, "40"],
      [{ roles: [{ label: "A", extra: 1 }] }, "not a declared property"],
    ];
    for (const [params, message] of cases) {
      expect(await refusal(f.run(CHAR_OPERATIONS.setRoles, params))).toEqual({
        code: "invalid_params",
        message: expect.stringContaining(message),
      });
    }
    expect(f.count()).toBe(before);
  });
});

/** A character with a portrait and references of the other project, with a role only that project has. */
async function source(f: Fixture) {
  {
    const [portrait, front, side] = [
      f.upload("face.png", "image/png", f.other),
      f.upload("front.jpg", "image/jpeg", f.other),
      f.upload("side.png", "image/png", f.other),
    ];
    const roles = [
      { key: "pose", label: "Pose" },
      { key: "full", label: "전신 (renamed)" },
    ];
    await f.run(CHAR_OPERATIONS.setRoles, { roles }, { project: f.other });
    const id = await f.make(
      "Hana",
      { summary: "s", appearance: "tall", prompt_tags: ["a"], notes: "n" },
      { project: f.other, inputs: { portrait: [portrait] } },
    );
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { character: id, role: "pose", note: "p" },
      { project: f.other, inputs: { image: [front] } },
    );
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { character: id, role: "full" },
      { project: f.other, inputs: { image: [side, portrait] } },
    );
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { character: id, role: "gone" },
      { project: f.other, inputs: { image: [images(f, 1, "x")[0] ?? portrait] } },
    );
    await f.run(CHAR_OPERATIONS.setRoles, { roles }, { project: f.other });
    return { id, portrait, front, side };
  }
}

describe("char.copy", () => {
  it("copies the profile, the portrait and the references, imports the images and brings the roles it lacks", async () => {
    const f = await mount();
    const { id, portrait, front } = await source(f);
    const imported = vi.spyOn(f.modules.assets, "importAsset");
    const result = await f.run(CHAR_OPERATIONS.copy, {
      from_project: f.other,
      character: "HANA",
      name: " Hana 2 ",
    });
    const report = f.report<CharMadeReport>(result);
    expect(report.new_roles).toEqual([
      { key: "pose", label: "Pose" },
      { key: "gone", label: "gone" },
    ]);
    expect(f.defined(result.record).outputs).toEqual([]);
    const copied = f.item(f.defined(result.record).id);
    expect(copied).toMatchObject({
      name: "Hana 2",
      summary: "s",
      appearance: "tall",
      prompt_tags: ["a"],
      notes: "n",
      portrait,
      copied_from: { project: f.other, character: id },
    });
    expect(
      copied.references.map((reference) => [reference.asset, reference.role, reference.note]),
    ).toContainEqual([front, "pose", "p"]);
    expect(f.slice().roles.map((role) => role.key)).toEqual([
      "closeup",
      "bust",
      "full",
      "sheet",
      "outfit",
      "expression",
      "pose",
      "gone",
    ]);
    // Each distinct image was imported once into this project, with the source's media type and name.
    expect(imported).toHaveBeenCalledTimes(4);
    for (const call of imported.mock.calls) expect(call[0]).toBe(f.project);
    expect(imported.mock.calls.map((call) => call[2].name).toSorted()).toContain("front.jpg");
    expect(imported.mock.calls.find((call) => call[2].name === "front.jpg")?.[2].mime).toBe(
      "image/jpeg",
    );
    expect(f.blobs.has(front)).toBe(true);
  });

  it("refuses a name that is taken and says to pass `name`; the source's own name is the default", async () => {
    const f = await mount();
    await source(f);
    await f.make("hana");
    expect(
      await refusal(f.run(CHAR_OPERATIONS.copy, { from_project: f.other, character: "Hana" })),
    ).toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining("Pass `name`"),
    });
    expect(
      (
        await refusal(
          f.run(CHAR_OPERATIONS.copy, { from_project: f.other, character: "Hana", name: "HANA" }),
        )
      ).message,
    ).not.toContain("Pass `name`");
    await f.run(CHAR_OPERATIONS.copy, {
      from_project: f.other,
      character: "Hana",
      name: "Hana (copy)",
    });
  });

  it("refuses the same project, an unknown project or character, a missing file, and too many new roles", async () => {
    const f = await mount();
    const { id, front } = await source(f);
    const own = await f.make("Own");
    const before = f.count();
    const copy = (params: Record<string, unknown>) => f.run(CHAR_OPERATIONS.copy, params);
    expect(await refusal(copy({ from_project: f.project, character: own }))).toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining("another project"),
    });
    expect((await refusal(copy({ from_project: "no-such-project", character: id }))).code).toBe(
      "unknown_project",
    );
    expect(await refusal(copy({ from_project: f.other, character: "nobody" }))).toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining(`Project ${f.other} has no character`),
    });
    for (const name of ["constructor", "__proto__"]) {
      expect((await refusal(copy({ from_project: f.other, character: name }))).code).toBe(
        "invalid_params",
      );
    }
    expect((await refusal(copy({ from_project: "constructor", character: id }))).code).toBe(
      "unknown_project",
    );
    // The source's file is gone from the store.
    f.blobs.delete(front);
    expect((await refusal(copy({ from_project: f.other, character: id }))).code).toBe(
      "unknown_asset",
    );
    f.blobs.set(front, { mime: "image/jpeg", name: "front.jpg", bytes: new Uint8Array([1]) });
    // The target has no room for the roles the copy brings.
    const roles = Array.from({ length: CHAR_LIMITS.roles }, (_, index) => ({
      label: `Role ${String(index)}`,
    }));
    await f.run(CHAR_OPERATIONS.setRoles, { roles });
    expect(await refusal(copy({ from_project: f.other, character: id }))).toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining("reference roles"),
    });
    expect(f.count()).toBe(before + 1);
  });
});

describe("char.list and char.get", () => {
  it("answer through run without writing a record", async () => {
    const f = await mount();
    const [a] = four(f);
    const id = await f.make("Hana", { summary: "A blue knight", prompt_tags: ["x", "y"] });
    await f.make("Ren", { summary: "A red mage" });
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { character: id, role: "full", note: "front" },
      { inputs: { image: [a] } },
    );
    const before = f.count();
    const listed = f.report<CharListReport>(await f.run(CHAR_OPERATIONS.list, { query: "BLUE" }));
    expect(listed.characters).toMatchObject([{ id, name: "Hana", references: { full: 1 } }]);
    expect(listed.roles).toHaveLength(6);
    expect(f.report<CharListReport>(await f.run(CHAR_OPERATIONS.list, {})).characters).toHaveLength(
      2,
    );
    expect((await refusal(f.run(CHAR_OPERATIONS.list, { query: "q".repeat(101) }))).code).toBe(
      "invalid_params",
    );
    const got = f.report<CharGetReport>(await f.run(CHAR_OPERATIONS.get, { character: "hana" }));
    expect(got.prompt).toEqual({ positive: "x, y", negative: "" });
    expect(got.references).toEqual([
      {
        role: "full",
        label: "전신",
        images: [{ asset: a, name: "a.png", note: "front", deleted: false }],
      },
    ]);
    expect((await refusal(f.run(CHAR_OPERATIONS.get, {}))).message).toContain("Name the character");
    expect(f.count()).toBe(before);
  });
});

describe("IDs that name prototype members", () => {
  it("are unknown characters and roles, never inherited members", async () => {
    const f = await mount();
    const [a] = four(f);
    const id = await f.make("Hana");
    await f.make("Ren");
    const names = ["constructor", "__proto__", "toString", "hasOwnProperty"];
    for (const name of names) {
      const withImage = { inputs: { image: [a] } };
      const attempts = [
        f.run(CHAR_OPERATIONS.update, { character: name, changes: { notes: "n" } }),
        f.run(CHAR_OPERATIONS.delete, { character: name }),
        f.run(CHAR_OPERATIONS.addReferences, { character: name, role: "full" }, withImage),
        f.run(CHAR_OPERATIONS.removeReference, { character: name }, withImage),
        f.run(CHAR_OPERATIONS.setReference, { character: name, note: "x" }, withImage),
        f.run(CHAR_OPERATIONS.get, { character: name }),
        f.propose(CHAR_OPERATIONS.update, { character: name, changes: { notes: "n" } }),
      ];
      const errors = await Promise.all(attempts.map(refusal));
      expect(errors.map((error) => error.code)).toEqual(
        Array(attempts.length).fill("invalid_params"),
      );
    }
    // A role named like a prototype member is an ordinary new role.
    for (const role of ["constructor", "__proto__"]) {
      const [image] = images(f, 1, role);
      const result = await f.run(
        CHAR_OPERATIONS.addReferences,
        { character: id, role },
        { inputs: { image: [f.defined(image)] } },
      );
      expect(f.report<CharReferencesReport>(result).new_role?.key).toBe(role);
    }
    const listed = f.report<CharListReport>(await f.run(CHAR_OPERATIONS.list, {}));
    const entry = listed.characters.find((one) => one.id === id);
    expect(Object.keys(entry?.references ?? {}).toSorted()).toEqual(["__proto__", "constructor"]);
    const got = f.report<CharGetReport>(await f.run(CHAR_OPERATIONS.get, { character: id }));
    expect(got.references.map((group) => group.role)).toEqual(["constructor", "__proto__"]);
  });
});

describe("character lineage and stale propagation", () => {
  it("supersedes previous revisions across update, reference edits, and delete, including prose-only characters", async () => {
    const f = await mount();
    const spec: OperationSpec = {
      component: "char",
      name: "char.test_consume",
      version: "1",
      label: "consume",
      description: "Test consumer.",
      params: {},
      inputs: {
        reference: { type: "any", description: "reference", many: true, versioned: true },
      },
      outputs: [],
      resource: "none",
      deterministic: false,
      summarize: () => "consumed",
      execute: () => Promise.resolve({ outputs: [] }),
    };
    f.modules.runner.registerOperation(spec);

    // Prose-only character (0 images): assetsOf is [] yet consumer turns stale when char.update proposal is accepted.
    const proseId = await f.make("Narrator", { summary: "Calm voice" });
    expect(characterReferenceKind.assetsOf(f.slice(), proseId, 1)).toEqual([]);
    const proseConsumer = f.defined(
      (
        await f.run(
          "char.test_consume",
          {},
          { refs: [{ role: "reference", ref: { character: proseId, version: 1 } }] },
        )
      ).record,
    );
    const proposal = await f.propose(CHAR_OPERATIONS.update, {
      character: proseId,
      changes: { summary: "Urgent voice" },
    });
    const accepted = f.defined(
      (
        await f.run(
          CHAR_OPERATIONS.update,
          standIn<Record<string, unknown>>(proposal.params["params"]),
        )
      ).record,
    );
    expect(accepted.supersedes).toEqual([proseId]);
    expect(characterReferenceKind.latest(f.slice(), proseId)).toBe(2);
    expect(f.modules.reducers.getState(f.project).components.proj.stale[proseConsumer.id]).toBe(
      accepted.id,
    );

    // Image-bearing character: add_references -> set_reference -> remove_reference -> delete; set_roles does not.
    const [img1, img2] = four(f);
    const hanaId = await f.make("Hana", {}, { inputs: { portrait: [img1] } });
    expect(characterReferenceKind.assetsOf(f.slice(), hanaId, 1)).toEqual([img1]);
    const c1 = f.defined(
      (
        await f.run(
          "char.test_consume",
          {},
          { refs: [{ role: "reference", ref: { character: hanaId, version: 1 } }] },
        )
      ).record,
    );
    const rAdd = f.defined(
      (
        await f.run(
          CHAR_OPERATIONS.addReferences,
          { character: hanaId, role: "full" },
          { inputs: { image: [img2] } },
        )
      ).record,
    );
    expect(rAdd.supersedes).toEqual([hanaId]);
    expect(f.modules.reducers.getState(f.project).components.proj.stale[c1.id]).toBe(rAdd.id);
    expect(characterReferenceKind.latest(f.slice(), hanaId)).toBe(2);
    expect(characterReferenceKind.assetsOf(f.slice(), hanaId, 2)).toEqual([img1, img2]);

    const c2 = f.defined(
      (
        await f.run(
          "char.test_consume",
          {},
          { refs: [{ role: "reference", ref: { character: hanaId, version: 2 } }] },
        )
      ).record,
    );
    const rSet = f.defined(
      (
        await f.run(
          CHAR_OPERATIONS.setReference,
          { character: hanaId, note: "side view" },
          { inputs: { image: [img2] } },
        )
      ).record,
    );
    expect(rSet.supersedes).toEqual([rAdd.id]);
    expect(f.modules.reducers.getState(f.project).components.proj.stale[c2.id]).toBe(rSet.id);

    const c3 = f.defined(
      (
        await f.run(
          "char.test_consume",
          {},
          { refs: [{ role: "reference", ref: { character: hanaId, version: 3 } }] },
        )
      ).record,
    );
    const rRem = f.defined(
      (
        await f.run(
          CHAR_OPERATIONS.removeReference,
          { character: hanaId },
          { inputs: { image: [img2] } },
        )
      ).record,
    );
    expect(rRem.supersedes).toEqual([rSet.id]);
    expect(f.modules.reducers.getState(f.project).components.proj.stale[c3.id]).toBe(rRem.id);

    const c4 = f.defined(
      (
        await f.run(
          "char.test_consume",
          {},
          { refs: [{ role: "reference", ref: { character: hanaId, version: 4 } }] },
        )
      ).record,
    );
    const rolesRec = f.defined(
      (await f.run(CHAR_OPERATIONS.setRoles, { roles: [{ label: "Custom" }] })).record,
    );
    expect(rolesRec.supersedes).toEqual([]);
    expect(f.modules.reducers.getState(f.project).components.proj.stale[c4.id]).toBeUndefined();

    const rDel = f.defined((await f.run(CHAR_OPERATIONS.delete, { character: hanaId })).record);
    expect(rDel.supersedes).toEqual([rRem.id]);
    expect(f.modules.reducers.getState(f.project).components.proj.stale[c4.id]).toBe(rDel.id);
    expect(characterReferenceKind.latest(f.slice(), hanaId)).toBeNull();
    expect(characterReferenceKind.createdBy(f.slice(), hanaId, 4)).toBe(rRem.id);
  });

  it("publishes, imports, syncs shared characters, propagates stale, and supports undo/redo", async () => {
    const f = await mount();
    const consumerSpec: OperationSpec = {
      component: "char",
      name: "char.test_shared_consume",
      version: "1",
      label: "consume",
      description: "Test consumer.",
      params: {},
      inputs: {
        reference: { type: "any", description: "reference", many: true, versioned: true },
      },
      outputs: [],
      resource: "none",
      deterministic: false,
      summarize: () => "consumed",
      execute: () => Promise.resolve({ outputs: [] }),
    };
    f.modules.runner.registerOperation(consumerSpec);

    const portrait1 = f.upload("hana-v1.png");
    const ref1 = f.upload("hana-side.png");
    const ep1Id = await f.make(
      "Hana",
      { summary: "V1", prompt_tags: ["silver hair"] },
      { inputs: { portrait: [portrait1] } },
    );
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { character: ep1Id, role: "custom-side", note: "side" },
      { inputs: { image: [ref1] } },
    );

    const shared1 = await f.library.publish({ kind: "character", project: f.project, item: ep1Id });
    expect(shared1.rev).toBe(1);

    const importProp = await f.propose(
      CHAR_OPERATIONS.importShared,
      { shared_id: shared1.id },
      { project: f.other },
    );
    expect(importProp.params["params"]).toMatchObject({
      shared_id: shared1.id,
      shared_name: "Hana",
    });
    const accepted = await f.decide(importProp, "accept", f.other);
    const ep2Id = f.defined(accepted.result?.record).id;
    const imported = f.item(ep2Id, f.other);
    expect(imported.shared_id).toBe(shared1.id);
    expect(imported.shared_rev).toBe(1);
    expect(imported.prompt_tags).toEqual(["silver hair"]);
    expect(imported.references).toHaveLength(1);
    expect(f.slice(f.other).roles.some((r) => r.key === "custom-side")).toBe(true);

    // Duplicate shared_id refused in same project; already synced refused.
    expect(
      (
        await refusal(
          f.run(CHAR_OPERATIONS.importShared, { shared_id: shared1.id }, { project: f.other }),
        )
      ).code,
    ).toBe("invalid_params");
    expect(
      (await refusal(f.run(CHAR_OPERATIONS.syncShared, { character: ep2Id }, { project: f.other })))
        .code,
    ).toBe("invalid_params");

    const consumer = f.defined(
      (
        await f.run(
          "char.test_shared_consume",
          {},
          {
            project: f.other,
            refs: [{ role: "reference", ref: { character: ep2Id, version: 1 } }],
          },
        )
      ).record,
    );

    // Modify in EP01 and republish -> rev 2.
    const portrait2 = f.upload("hana-v2.png");
    await f.run(
      CHAR_OPERATIONS.update,
      {
        character: ep1Id,
        changes: { summary: "V2 scarred", prompt_tags: ["scar", "silver hair"] },
      },
      { inputs: { portrait: [portrait2] } },
    );
    const shared2 = await f.library.publish({ kind: "character", project: f.project, item: ep1Id });
    expect(shared2.rev).toBe(2);

    const syncedRes = await f.run(
      CHAR_OPERATIONS.syncShared,
      { character: ep2Id },
      { project: f.other },
    );
    const syncRecord = f.defined(syncedRes.record);
    expect(syncRecord.supersedes).toEqual([ep2Id]);
    expect(f.item(ep2Id, f.other).summary).toBe("V2 scarred");
    expect(f.item(ep2Id, f.other).shared_rev).toBe(2);
    expect(characterReferenceKind.latest(f.slice(f.other), ep2Id)).toBe(2);
    expect(f.modules.reducers.getState(f.other).components.proj.stale[consumer.id]).toBe(
      syncRecord.id,
    );

    await f.undo(f.other);
    expect(f.item(ep2Id, f.other).shared_rev).toBe(1);
    expect(f.item(ep2Id, f.other).summary).toBe("V1");
    expect(f.modules.reducers.getState(f.other).components.proj.stale[consumer.id]).toBeUndefined();

    await f.redo(f.other);
    expect(f.item(ep2Id, f.other).shared_rev).toBe(2);
    expect(f.item(ep2Id, f.other).summary).toBe("V2 scarred");
    expect(f.modules.reducers.getState(f.other).components.proj.stale[consumer.id]).toBe(
      syncRecord.id,
    );
  });

  it("preserves user edits made after a sync_shared proposal and refuses when every change conflicts", async () => {
    const f = await mount();
    const portrait1 = f.upload("hana-v1.png");
    const extraRef = f.upload("hana-extra-ref.png");
    const ep1Id = await f.make(
      "Hana",
      { summary: "V1", appearance: "Short hair", notes: "Initial notes" },
      { inputs: { portrait: [portrait1] } },
    );
    const shared1 = await f.library.publish({ kind: "character", project: f.project, item: ep1Id });
    const importProp = await f.propose(
      CHAR_OPERATIONS.importShared,
      { shared_id: shared1.id },
      { project: f.other },
    );
    const ep2Id = f.defined((await f.decide(importProp, "accept", f.other)).result?.record).id;

    // Publish rev 2 changing summary and appearance, then propose sync_shared in EP02.
    await f.run(CHAR_OPERATIONS.update, {
      character: ep1Id,
      changes: { summary: "V2 scarred", appearance: "Long coat" },
    });
    const shared2 = await f.library.publish({ kind: "character", project: f.project, item: ep1Id });
    expect(shared2.rev).toBe(2);

    const syncProp = await f.propose(
      CHAR_OPERATIONS.syncShared,
      { character: ep2Id },
      { project: f.other },
    );

    // User edits appearance and adds a reference after the proposal.
    await f.run(
      CHAR_OPERATIONS.update,
      { character: ep2Id, changes: { appearance: "User custom haircut" } },
      { project: f.other },
    );
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { character: ep2Id, role: "closeup", note: "user pick" },
      { project: f.other, inputs: { image: [f.upload("user-pick.png", "image/png", f.other)] } },
    );

    const decided = await f.decide(syncProp, "accept", f.other);
    const syncRec = f.defined(decided.result?.record);
    expect(syncRec.report?.["skipped"]).toEqual(["appearance", "references"]);
    expect(f.item(ep2Id, f.other)).toMatchObject({
      summary: "V2 scarred",
      appearance: "User custom haircut",
      shared_rev: 2,
    });
    expect(f.item(ep2Id, f.other).references).toHaveLength(1);

    // Separate item where the only shared change (notes) is edited by user after proposal -> refuses.
    const cleanEp1 = await f.make("Clean", { notes: "Initial" });
    const sharedClean = await f.library.publish({
      kind: "character",
      project: f.project,
      item: cleanEp1,
    });
    const cleanEp2 = f.defined(
      (
        await f.decide(
          await f.propose(
            CHAR_OPERATIONS.importShared,
            { shared_id: sharedClean.id },
            { project: f.other },
          ),
          "accept",
          f.other,
        )
      ).result?.record,
    ).id;
    await f.run(CHAR_OPERATIONS.update, {
      character: cleanEp1,
      changes: { notes: "Shared v2 notes" },
    });
    await f.library.publish({ kind: "character", project: f.project, item: cleanEp1 });
    const conflictProp = await f.propose(
      CHAR_OPERATIONS.syncShared,
      { character: cleanEp2 },
      { project: f.other },
    );
    await f.run(
      CHAR_OPERATIONS.update,
      { character: cleanEp2, changes: { notes: "User private notes" } },
      { project: f.other },
    );
    expect((await refusal(f.decide(conflictProp, "accept", f.other))).code).toBe("invalid_params");
    expect(f.item(cleanEp2, f.other)).toMatchObject({
      notes: "User private notes",
      shared_rev: 1,
    });

    // Ensure ref-only changes in shared rev 3 also skip and refuse when user modified references after proposal.
    const refEp1 = await f.make("RefOnly", { summary: "S1" });
    const sharedRef1 = await f.library.publish({
      kind: "character",
      project: f.project,
      item: refEp1,
    });
    const refEp2 = f.defined(
      (
        await f.decide(
          await f.propose(
            CHAR_OPERATIONS.importShared,
            { shared_id: sharedRef1.id },
            { project: f.other },
          ),
          "accept",
          f.other,
        )
      ).result?.record,
    ).id;
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { character: refEp1, role: "full", note: "shared full" },
      { inputs: { image: [extraRef] } },
    );
    await f.library.publish({ kind: "character", project: f.project, item: refEp1 });
    const refProp = await f.propose(
      CHAR_OPERATIONS.syncShared,
      { character: refEp2 },
      { project: f.other },
    );
    await f.run(
      CHAR_OPERATIONS.addReferences,
      { character: refEp2, role: "outfit", note: "user ref 2" },
      { project: f.other, inputs: { image: [f.upload("user-ref2.png", "image/png", f.other)] } },
    );
    expect((await refusal(f.decide(refProp, "accept", f.other))).code).toBe("invalid_params");
    expect(f.item(refEp2, f.other).references).toHaveLength(1);
    expect(f.item(refEp2, f.other).shared_rev).toBe(1);
  });
});
