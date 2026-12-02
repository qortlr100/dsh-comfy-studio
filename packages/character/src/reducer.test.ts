/**
 * Tests of the character reducer: each operation's record applied to the slice, malformed and unrelated records, the
 * agent summary and the assets the slice mentions.
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import type { AssetId, ProjectRecord, ProjectState, RecordId, SessionId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { charReducer, initialSlice } from "./reducer.ts";
import { DEFAULT_ROLES } from "./strings.ts";
import {
  CHAR_LIMITS,
  CHAR_OPERATIONS,
  type CharSlice,
  type CharacterItem,
  type CharacterReference,
} from "./types.ts";

const rid = (text: string): RecordId => brandString<RecordId>(text);
const aid = (text: string): AssetId => brandString<AssetId>(text);

/** @returns the ISO time `seconds` after a fixed start. */
function at(seconds: number): string {
  return new Date(Date.parse("2026-02-01T00:00:00.000Z") + seconds * 1000).toISOString();
}

/** What a test says about one record. */
interface Spec {
  id: string;
  operation: string;
  time: number;
  report?: Record<string, unknown> | null;
  status?: ProjectRecord["status"];
}

/** @returns the record a spec describes. */
function record(spec: Spec): ProjectRecord {
  const base: ProjectRecord = {
    id: rid(spec.id),
    parents: [],
    kind: "operation",
    component: spec.operation.split(".")[0] ?? "char",
    operation: spec.operation,
    operation_version: "1",
    actor: "user",
    surface: "view",
    turn: null,
    session: null,
    tool_call: null,
    intent: "test",
    params: {},
    inputs: [],
    outputs: [],
    based_on: null,
    supersedes: [],
    deterministic: false,
    status: spec.status ?? "done",
    created_at: at(spec.time),
  };
  return spec.report === null || spec.report === undefined
    ? base
    : { ...base, report: spec.report };
}

/** @returns a character as a report holds it. */
function item(id: string, over: Partial<CharacterItem> = {}): CharacterItem {
  return {
    id: rid(id),
    name: `Name ${id}`,
    summary: "",
    appearance: "",
    personality: "",
    background: "",
    speech_style: "",
    voice_hint: "",
    restrictions: "",
    prompt_tags: [],
    negative_tags: [],
    notes: "",
    portrait: null,
    references: [],
    created_at: at(0),
    updated_at: at(0),
    ...over,
  };
}

/** @returns the slice after the records, from the initial slice. */
function reduce(...records: Spec[]): CharSlice {
  return records.reduce<CharSlice>(
    (slice, spec) => charReducer.reduce(slice, record(spec)) ?? initialSlice(),
    charReducer.initial() ?? initialSlice(),
  );
}

const make = (id: string, over: Partial<CharacterItem> = {}, time = 1): Spec => ({
  id,
  operation: CHAR_OPERATIONS.create,
  time,
  report: { character: item(id, over), new_roles: [] },
});

/** @returns the references `[asset, role]` as the slice keeps them. */
function refs(slice: CharSlice, id: string): Array<[string, string]> {
  return (slice.items[rid(id)]?.references ?? []).map((reference) => [
    reference.asset,
    reference.role,
  ]);
}

const ref = (asset: string, role: string, note = ""): CharacterReference => ({
  asset: aid(asset),
  role,
  note,
});

describe("initial slice", () => {
  it("has no characters and a copy of the six default roles", () => {
    const first = charReducer.initial();
    expect(first).toEqual({ items: {}, roles: DEFAULT_ROLES });
    expect(first?.roles.map((role) => role.key)).toEqual([
      "closeup",
      "bust",
      "full",
      "sheet",
      "outfit",
      "expression",
    ]);
    // Each call gives its own roles: changing one slice never changes the defaults.
    first?.roles.pop();
    expect(charReducer.initial()?.roles).toHaveLength(6);
    expect(DEFAULT_ROLES).toHaveLength(6);
  });
});

describe("create and copy", () => {
  it("adds the character by its record's ID and time, whatever the report says", () => {
    const slice = reduce({
      id: "r1",
      operation: CHAR_OPERATIONS.create,
      time: 5,
      report: {
        character: item("other", { name: "Hana", prompt_tags: ["a"], created_at: at(99) }),
        new_roles: [],
      },
    });
    const made = slice.items[rid("r1")];
    expect(made?.name).toBe("Hana");
    expect(made?.id).toBe("r1");
    expect(made?.created_at).toBe(at(5));
    expect(made?.updated_at).toBe(at(5));
    expect(Object.keys(slice.items)).toEqual(["r1"]);
  });

  it("adds the roles a copy brings, once, at the end, and keeps `copied_from`", () => {
    const slice = reduce({
      id: "c1",
      operation: CHAR_OPERATIONS.copy,
      time: 2,
      report: {
        character: {
          ...item("c1", { references: [ref("a1", "pose")] }),
          copied_from: { project: "p9", character: "src" },
        },
        new_roles: [
          { key: "pose", label: "Pose" },
          { key: "full", label: "Full again" },
        ],
      },
    });
    expect(slice.roles.map((role) => role.key)).toEqual([
      "closeup",
      "bust",
      "full",
      "sheet",
      "outfit",
      "expression",
      "pose",
    ]);
    expect(slice.roles.find((role) => role.key === "full")?.label).toBe("전신");
    expect(slice.items[rid("c1")]?.copied_from).toEqual({ project: "p9", character: "src" });
  });

  it("ignores a report that does not parse and records that are not done", () => {
    expect(
      reduce({ id: "r1", operation: CHAR_OPERATIONS.create, time: 1, report: { x: 1 } }).items,
    ).toEqual({});
    expect(
      reduce({ id: "r1", operation: CHAR_OPERATIONS.create, time: 1, report: null }).items,
    ).toEqual({});
    expect(reduce({ ...make("r1"), status: "failed" }).items).toEqual({});
    expect(reduce({ ...make("r1"), status: "pending" }).items).toEqual({});
    expect(
      reduce({
        id: "r1",
        operation: "workflow.create",
        time: 1,
        report: { character: item("r1"), new_roles: [] },
      }).items,
    ).toEqual({});
  });
});

const named = (id: string, name: string, time: number): Spec => make(id, { name }, time);
const nameOf = (slice: CharSlice, id: string): string | undefined => slice.items[rid(id)]?.name;
const rename = (
  id: string,
  character: string,
  changed: Record<string, unknown>,
  time: number,
): Spec => ({
  id,
  operation: CHAR_OPERATIONS.update,
  time,
  report: { character, changed, skipped: [] },
});

describe("unique names", () => {
  it("stores a made character under a free name when another holds its name", () => {
    const slice = reduce(named("r1", "Hana", 1), named("r2", "hana", 2), named("r3", "HANA", 3));
    expect([nameOf(slice, "r1"), nameOf(slice, "r2"), nameOf(slice, "r3")]).toEqual([
      "Hana",
      "hana (2)",
      "HANA (3)",
    ]);
  });

  it("applies to a copy the same way", () => {
    const slice = reduce(named("r1", "Hana", 1), {
      id: "c1",
      operation: CHAR_OPERATIONS.copy,
      time: 2,
      report: { character: item("c1", { name: "Hana" }), new_roles: [] },
    });
    expect(nameOf(slice, "c1")).toBe("Hana (2)");
  });

  it("keeps the result within the name limit, cutting no surrogate pair", () => {
    const long = "b".repeat(CHAR_LIMITS.nameChars);
    // The cut falls right after an emoji, a pair of two code units.
    const emoji = `${"a".repeat(55)}😀xyz`;
    const slice = reduce(
      named("r1", long, 1),
      named("r2", long, 2),
      named("r3", emoji, 3),
      named("r4", emoji, 4),
    );
    expect(nameOf(slice, "r2")).toBe(`${"b".repeat(56)} (2)`);
    expect(Array.from(nameOf(slice, "r2") ?? "")).toHaveLength(60);
    const fourth = nameOf(slice, "r4") ?? "";
    expect(fourth).toBe(`${"a".repeat(55)}😀 (2)`);
    expect(Array.from(fourth)).toHaveLength(CHAR_LIMITS.nameChars);
    expect(fourth.isWellFormed()).toBe(true);
  });

  it("treats a decomposed name as the same name", () => {
    const slice = reduce(named("r1", "하나", 1), named("r2", "하나".normalize("NFD"), 2));
    expect(nameOf(slice, "r2")).toBe("하나".normalize("NFD") + " (2)");
  });

  it("leaves a name as it was when the new one is held, and applies the other fields", () => {
    const slice = reduce(
      named("r1", "Hana", 1),
      named("r2", "Ren", 2),
      rename("u1", "r2", { name: "HANA", notes: "n" }, 3),
    );
    expect(slice.items[rid("r2")]).toMatchObject({ name: "Ren", notes: "n", updated_at: at(3) });
  });

  it("applies a rename that only changes the case of the character's own name", () => {
    const slice = reduce(named("r1", "Hana", 1), rename("u1", "r1", { name: "HANA" }, 2));
    expect(nameOf(slice, "r1")).toBe("HANA");
  });
});

describe("update", () => {
  it("sets the changed fields and the time, and nothing else", () => {
    const slice = reduce(make("r1", { appearance: "tall", prompt_tags: ["a"] }), {
      id: "u1",
      operation: CHAR_OPERATIONS.update,
      time: 9,
      report: {
        character: "r1",
        changed: { name: "Hana", notes: "n", prompt_tags: ["b", "c"], portrait: "img" },
        skipped: [],
      },
    });
    const made = slice.items[rid("r1")];
    expect(made).toMatchObject({
      name: "Hana",
      notes: "n",
      appearance: "tall",
      prompt_tags: ["b", "c"],
      portrait: "img",
      created_at: at(1),
      updated_at: at(9),
    });
    const cleared = reduce(make("r1", { portrait: aid("img") }), {
      id: "u2",
      operation: CHAR_OPERATIONS.update,
      time: 3,
      report: { character: "r1", changed: { portrait: null }, skipped: [] },
    });
    expect(cleared.items[rid("r1")]?.portrait).toBeNull();
  });

  it("ignores an update of an unknown character, including a prototype member", () => {
    for (const id of ["nope", "constructor", "__proto__", "toString"]) {
      const slice = reduce(make("r1"), {
        id: "u1",
        operation: CHAR_OPERATIONS.update,
        time: 3,
        report: { character: id, changed: { name: "X" }, skipped: [] },
      });
      expect(Object.keys(slice.items)).toEqual(["r1"]);
      expect(slice.items[rid("r1")]?.name).toBe("Name r1");
    }
  });
});

describe("delete", () => {
  it("removes the character and ignores unknown IDs", () => {
    const base = [make("r1"), make("r2", {}, 2)];
    const slice = reduce(...base, {
      id: "d1",
      operation: CHAR_OPERATIONS.delete,
      time: 5,
      report: { character: "r1" },
    });
    expect(Object.keys(slice.items)).toEqual(["r2"]);
    for (const id of ["nope", "constructor", "__proto__"]) {
      const same = reduce(...base, {
        id: "d2",
        operation: CHAR_OPERATIONS.delete,
        time: 5,
        report: { character: id },
      });
      expect(Object.keys(same.items)).toEqual(["r1", "r2"]);
    }
  });
});

/** @returns a done `char.add_references` record of the character `r1` with the given report fields. */
const add = (report: Record<string, unknown>, time = 5): Spec => ({
  id: `a${String(time)}`,
  operation: CHAR_OPERATIONS.addReferences,
  time,
  report: {
    character: "r1",
    role: "full",
    note: "",
    added: [],
    moved: [],
    kept: [],
    new_role: null,
    ...report,
  },
});

describe("add_references", () => {
  it("appends the added images with the role and the note, in order", () => {
    const slice = reduce(
      make("r1", { references: [ref("x", "bust", "keep")] }),
      add({ added: ["a", "b"], note: "front" }),
    );
    expect(slice.items[rid("r1")]?.references).toEqual([
      ref("x", "bust", "keep"),
      ref("a", "full", "front"),
      ref("b", "full", "front"),
    ]);
    expect(slice.items[rid("r1")]?.updated_at).toBe(at(5));
  });

  it("moves an image to the end of the new role keeping its note, and keeps the others where they are", () => {
    const start = make("r1", {
      references: [ref("m", "bust", "old"), ref("k", "full", "kept note"), ref("z", "bust")],
    });
    const slice = reduce(start, add({ moved: ["m"], kept: ["k"], added: ["n"], note: "" }));
    expect(slice.items[rid("r1")]?.references).toEqual([
      ref("k", "full", "kept note"),
      ref("z", "bust"),
      ref("n", "full", ""),
      ref("m", "full", "old"),
    ]);
  });

  it("gives a moved image the note of the call when the call gave one", () => {
    const start = make("r1", { references: [ref("m", "bust", "old")] });
    const slice = reduce(start, add({ moved: ["m"], added: ["n"], note: "new" }));
    expect(slice.items[rid("r1")]?.references).toEqual([
      ref("n", "full", "new"),
      ref("m", "full", "new"),
    ]);
  });

  it("sets the note on a kept image only when the call gave one", () => {
    const start = make("r1", { references: [ref("k", "full", "kept note")] });
    expect(refs(reduce(start, add({ kept: ["k"], note: "new" })), "r1")).toEqual([["k", "full"]]);
    expect(
      reduce(start, add({ kept: ["k"], note: "new" })).items[rid("r1")]?.references[0]?.note,
    ).toBe("new");
    expect(
      reduce(start, add({ kept: ["k"], note: "" })).items[rid("r1")]?.references[0]?.note,
    ).toBe("kept note");
  });

  it("appends a new role to the roles", () => {
    const slice = reduce(
      make("r1"),
      add({ role: "pose", added: ["a"], new_role: { key: "pose", label: "Pose" } }),
    );
    expect(slice.roles.at(-1)).toEqual({ key: "pose", label: "Pose" });
    expect(slice.roles).toHaveLength(7);
  });

  it("ignores a malformed report and an unknown character", () => {
    expect(reduce(make("r1"), add({ added: "a" })).items[rid("r1")]?.references).toEqual([]);
    expect(
      reduce(make("r1"), add({ character: "constructor", added: ["a"] })).items[rid("r1")]
        ?.references,
    ).toEqual([]);
  });
});

describe("remove_reference", () => {
  it("removes the images from the references and leaves the portrait", () => {
    const slice = reduce(
      make("r1", {
        portrait: aid("p"),
        references: [ref("p", "full"), ref("a", "full"), ref("b", "bust")],
      }),
      {
        id: "x1",
        operation: CHAR_OPERATIONS.removeReference,
        time: 4,
        report: { character: "r1", removed: ["p", "b"] },
      },
    );
    expect(refs(slice, "r1")).toEqual([["a", "full"]]);
    expect(slice.items[rid("r1")]?.portrait).toBe("p");
  });
});

describe("set_reference", () => {
  const start = make("r1", {
    references: [
      ref("a", "full"),
      ref("b", "bust"),
      ref("c", "full"),
      ref("d", "full"),
      ref("e", "bust"),
    ],
  });
  const set = (report: Record<string, unknown>): CharSlice =>
    reduce(start, {
      id: "s1",
      operation: CHAR_OPERATIONS.setReference,
      time: 6,
      report: { character: "r1", asset: "a", role: "full", note: null, position: null, ...report },
    });

  it("sets the note in place", () => {
    const slice = set({ note: "front" });
    expect(refs(slice, "r1").map(([asset]) => asset)).toEqual(["a", "b", "c", "d", "e"]);
    expect(slice.items[rid("r1")]?.references[0]?.note).toBe("front");
    expect(set({ note: "" }).items[rid("r1")]?.references[0]?.note).toBe("");
  });

  it("moves within the role to a position among the references of the role", () => {
    expect(refs(set({ position: 1 }), "r1").map(([asset]) => asset)).toEqual([
      "b",
      "c",
      "a",
      "d",
      "e",
    ]);
    expect(refs(set({ position: 0 }), "r1").map(([asset]) => asset)).toEqual([
      "b",
      "a",
      "c",
      "d",
      "e",
    ]);
    expect(refs(set({ position: 99 }), "r1").map(([asset]) => asset)).toEqual([
      "b",
      "c",
      "d",
      "a",
      "e",
    ]);
  });

  it("moves to another role: to the end of the array, or to a position within the new role", () => {
    expect(refs(set({ role: "bust" }), "r1")).toEqual([
      ["b", "bust"],
      ["c", "full"],
      ["d", "full"],
      ["e", "bust"],
      ["a", "bust"],
    ]);
    expect(refs(set({ role: "bust", position: 1 }), "r1")).toEqual([
      ["b", "bust"],
      ["c", "full"],
      ["d", "full"],
      ["a", "bust"],
      ["e", "bust"],
    ]);
    // A role without references takes the image at the end.
    expect(refs(set({ role: "outfit", position: 3 }), "r1").at(-1)).toEqual(["a", "outfit"]);
  });

  it("ignores an image that is not a reference", () => {
    expect(refs(set({ asset: "zzz", note: "x" }), "r1")).toHaveLength(5);
  });
});

describe("set_roles", () => {
  it("replaces the list; references keep their keys", () => {
    const slice = reduce(make("r1", { references: [ref("a", "full")] }), {
      id: "s1",
      operation: CHAR_OPERATIONS.setRoles,
      time: 4,
      report: { roles: [{ key: "pose", label: "Pose" }] },
    });
    expect(slice.roles).toEqual([{ key: "pose", label: "Pose" }]);
    expect(refs(slice, "r1")).toEqual([["a", "full"]]);
  });
});

describe("agent summary and mentions", () => {
  it("lists id, name and a cut summary, the most recently updated first, and the role keys", () => {
    const slice = reduce(
      make("r1", { name: "Old", summary: "x" }, 1),
      make("r2", { name: "New", summary: "y".repeat(300) }, 3),
      make("r3", { name: "Mid" }, 2),
    );
    const summary = charReducer.agentSummary?.(
      slice,
      { url: () => "" },
      standInState(),
      standInSession(),
    );
    expect(summary).toMatchObject({
      characters: [
        { id: "r2", name: "New" },
        { id: "r3", name: "Mid", summary: "" },
        { id: "r1", name: "Old", summary: "x" },
      ],
      roles: ["closeup", "bust", "full", "sheet", "outfit", "expression"],
    });
    const long = summary?.["characters"];
    const first = Array.isArray(long) ? long[0] : undefined;
    const line =
      typeof first === "object" && first !== null && !Array.isArray(first)
        ? first["summary"]
        : undefined;
    expect(typeof line === "string" && Array.from(line).length).toBe(CHAR_LIMITS.summaryLineChars);
    expect(typeof line === "string" && line.endsWith("…")).toBe(true);
    expect(summary).not.toHaveProperty("characters_more");
  });

  it("limits the list and counts the rest; says nothing for no characters", () => {
    const records = Array.from({ length: 35 }, (_, index) =>
      make(`r${String(index)}`, {}, index + 1),
    );
    const summary = charReducer.agentSummary?.(
      reduce(...records),
      { url: () => "" },
      standInState(),
      standInSession(),
    );
    expect(Array.isArray(summary?.["characters"]) && summary["characters"]).toHaveLength(
      CHAR_LIMITS.summaryItems,
    );
    expect(summary?.["characters_more"]).toBe(5);
    expect(
      charReducer.agentSummary?.(
        initialSlice(),
        { url: () => "" },
        standInState(),
        standInSession(),
      ),
    ).toEqual({});
  });

  it("replays pre-stage-6-1 character records lacking voice_hint with empty string default", () => {
    const legacy = Object.fromEntries(
      Object.entries(item("legacy1", { name: "OldChar" })).filter(([key]) => key !== "voice_hint"),
    );
    const slice = reduce({
      id: "r1",
      operation: CHAR_OPERATIONS.create,
      time: 1,
      report: { character: legacy, new_roles: [] },
    });
    expect(slice.items[rid("r1")]?.voice_hint).toBe("");
    const updated = reduce(
      {
        id: "r1",
        operation: CHAR_OPERATIONS.create,
        time: 1,
        report: { character: legacy, new_roles: [] },
      },
      {
        id: "r2",
        operation: CHAR_OPERATIONS.update,
        time: 2,
        report: { character: "r1", changed: { voice_hint: "nova" } },
      },
    );
    expect(updated.items[rid("r1")]?.voice_hint).toBe("nova");
  });

  it("mentions the portrait and the reference images, each once", () => {
    const slice = reduce(
      make("r1", { portrait: aid("p"), references: [ref("p", "full"), ref("a", "bust")] }),
      make("r2", { references: [ref("a", "full"), ref("b", "full")] }, 2),
    );
    expect(charReducer.mentions?.(slice)?.toSorted()).toEqual(["a", "b", "p"]);
    expect(charReducer.mentions?.(initialSlice())).toEqual([]);
  });
});

/** @returns a state for the summary hook, which does not read it here. */
function standInState(): ProjectState {
  return standIn<ProjectState>({});
}

/** @returns a session ID for the summary hook, which does not read it here. */
function standInSession(): SessionId {
  return brandString<SessionId>("session");
}
