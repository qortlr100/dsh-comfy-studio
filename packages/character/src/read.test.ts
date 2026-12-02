/**
 * Tests of finding a character and of the reports of `char.list` and `char.get`.
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import type { AssetId, ProjectState, RecordId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import {
  findCharacter,
  getReport,
  isMarkedDeleted,
  listReport,
  requireCharacter,
  sliceOf,
} from "./read.ts";
import { initialSlice } from "./reducer.ts";
import { CHAR_LIMITS, type CharSlice, type CharacterItem } from "./types.ts";

const rid = (text: string): RecordId => brandString<RecordId>(text);
const aid = (text: string): AssetId => brandString<AssetId>(text);

/** @returns a character. */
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
    created_at: "2026-02-01T00:00:00.000Z",
    updated_at: "2026-02-01T00:00:00.000Z",
    ...over,
  };
}

/** @returns a slice with the characters and the default roles. */
function sliceWith(...items: CharacterItem[]): CharSlice {
  const slice = initialSlice();
  for (const one of items) slice.items[one.id] = one;
  return slice;
}

/** @returns a state with the slice, and the `asset` slice's marks when given. */
function stateOf(
  slice: CharSlice,
  marks?: Record<string, unknown>,
  items: Record<string, unknown> = {},
): ProjectState {
  return standIn<ProjectState>({
    components: { char: slice, ...(marks === undefined ? {} : { asset: { items, marks } }) },
  });
}

/** @returns the code and message a call refuses with. */
function refusal(call: () => unknown): { code: string; message: string } {
  try {
    call();
  } catch (error) {
    if (error instanceof Error && "code" in error && typeof error.code === "string") {
      return { code: error.code, message: error.message };
    }
    throw error;
  }
  throw new Error("Expected the call to be refused.");
}

describe("finding a character", () => {
  const slice = sliceWith(item("r1", { name: "Hana Kim" }), item("r2", { name: "Ren" }));

  it("finds by ID, or by the whole name, trimmed and in any case", () => {
    expect(findCharacter(slice, "r2")?.name).toBe("Ren");
    expect(findCharacter(slice, "  hana KIM ")?.id).toBe("r1");
    expect(findCharacter(slice, "Hana")).toBeUndefined();
    expect(findCharacter(slice, "nobody")).toBeUndefined();
  });

  it("never finds a prototype member by ID", () => {
    for (const id of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(findCharacter(slice, id)).toBeUndefined();
      expect(refusal(() => requireCharacter(slice, id)).code).toBe("invalid_params");
    }
  });

  it("takes the only character when the call leaves the name out, and otherwise lists the names", () => {
    expect(requireCharacter(sliceWith(item("r1")), undefined).id).toBe("r1");
    expect(requireCharacter(sliceWith(item("r1")), "  ").id).toBe("r1");
    const many = refusal(() => requireCharacter(slice, undefined));
    expect(many.code).toBe("invalid_params");
    expect(many.message).toContain('"Hana Kim" (r1)');
    expect(many.message).toContain('"Ren" (r2)');
    expect(refusal(() => requireCharacter(initialSlice(), undefined)).message).toContain(
      "no characters",
    );
    expect(refusal(() => requireCharacter(slice, "zed", "Project p9")).message).toContain(
      "Project p9 has no character",
    );
  });

  it("lists at most 20 names in a refusal", () => {
    const big = sliceWith(
      ...Array.from({ length: 25 }, (_, index) =>
        item(`r${String(index)}`, { name: `N${String(index)}` }),
      ),
    );
    const message = refusal(() => requireCharacter(big, undefined)).message;
    expect(message.match(/\(r\d+\)/gu)).toHaveLength(20);
    expect(message).toContain("5 more");
  });

  it("reads the slice, the initial one while the component has written nothing", () => {
    expect(sliceOf(standIn<ProjectState>({ components: {} }))).toEqual(initialSlice());
  });
});

describe("char.list", () => {
  it("orders by update time, newest first, then by name, with the counts per role", () => {
    const slice = sliceWith(
      item("r1", { name: "B", updated_at: "2026-02-02T00:00:00.000Z" }),
      item("r2", {
        name: "A",
        updated_at: "2026-02-02T00:00:00.000Z",
        portrait: aid("p"),
        references: [
          { asset: aid("a"), role: "full", note: "" },
          { asset: aid("b"), role: "full", note: "" },
          { asset: aid("c"), role: "__proto__", note: "" },
        ],
      }),
      item("r3", { name: "C", updated_at: "2026-02-03T00:00:00.000Z" }),
    );
    const report = listReport(slice);
    expect(report.characters.map((entry) => entry.name)).toEqual(["C", "A", "B"]);
    const second = report.characters[1];
    expect(second?.portrait).toBe("p");
    expect(second?.references["full"]).toBe(2);
    expect(Object.keys(second?.references ?? {}).toSorted()).toEqual(["__proto__", "full"]);
    expect(report.more).toBe(0);
    expect(report.roles).toHaveLength(6);
  });

  it("keeps the characters that have every word in the name or the summary, in any case", () => {
    const slice = sliceWith(
      item("r1", { name: "Hana", summary: "A blue knight" }),
      item("r2", { name: "Ren", summary: "A red mage" }),
      item("r3", { name: "Blue Fox" }),
    );
    expect(listReport(slice, "blue").characters.map((entry) => entry.id)).toEqual(
      expect.arrayContaining(["r1", "r3"]),
    );
    expect(listReport(slice, "BLUE knight").characters.map((entry) => entry.id)).toEqual(["r1"]);
    expect(listReport(slice, "hana mage").characters).toEqual([]);
    expect(listReport(slice, "   ").characters).toHaveLength(3);
  });

  it("answers at most `listItems` characters and counts the rest", () => {
    const slice = sliceWith(
      ...Array.from({ length: CHAR_LIMITS.listItems + 3 }, (_, index) =>
        item(`r${String(index)}`, { name: `N${String(index).padStart(3, "0")}` }),
      ),
    );
    const report = listReport(slice);
    expect(report.characters).toHaveLength(CHAR_LIMITS.listItems);
    expect(report.more).toBe(3);
  });
});

describe("char.get", () => {
  const store = {
    has: (asset: AssetId): boolean => asset !== "gone",
    get: (asset: AssetId) => ({ mime: "image/png", name: `${asset}.png` }),
  };
  const slice = sliceWith(
    item("r1", {
      name: "Hana",
      prompt_tags: ["red hair", "smile"],
      negative_tags: ["blur"],
      portrait: aid("p"),
      references: [
        { asset: aid("a"), role: "full", note: "front" },
        { asset: aid("o2"), role: "zeta", note: "" },
        { asset: aid("b"), role: "closeup", note: "" },
        { asset: aid("o1"), role: "alpha", note: "n" },
        { asset: aid("gone"), role: "full", note: "" },
        { asset: aid("c"), role: "full", note: "" },
      ],
    }),
  );

  it("groups the references by the project's roles in order, then by the roles it no longer has, sorted", () => {
    const report = getReport(stateOf(slice), "hana", store);
    expect(report.references.map((group) => [group.role, group.label])).toEqual([
      ["closeup", "클로즈업"],
      ["full", "전신"],
      ["alpha", "alpha"],
      ["zeta", "zeta"],
    ]);
    const full = report.references[1]?.images;
    expect(full?.map((image) => [image.asset, image.name, image.note])).toEqual([
      ["a", "a.png", "front"],
      ["gone", null, ""],
      ["c", "c.png", ""],
    ]);
    expect(report.prompt).toEqual({ positive: "red hair, smile", negative: "blur" });
    expect(report.character).toMatchObject({ id: "r1", name: "Hana", portrait: "p" });
    expect(report.character).not.toHaveProperty("references");
  });

  it("marks the images the asset library has marked deleted, reading its slice by shape", () => {
    const marks = { a: { deleted_at: "2026-02-03T00:00:00.000Z" }, c: { review: "held" } };
    const report = getReport(stateOf(slice, marks), undefined, store);
    const full = report.references.find((group) => group.role === "full")?.images;
    expect(full?.map((image) => [image.asset, image.deleted])).toEqual([
      ["a", true],
      ["gone", false],
      ["c", false],
    ]);
    // No asset slice, or one that is not the expected shape: nothing is marked.
    expect(isMarkedDeleted(stateOf(slice), aid("a"))).toBe(false);
    expect(isMarkedDeleted(stateOf(slice, undefined), aid("a"))).toBe(false);
    expect(
      isMarkedDeleted(standIn<ProjectState>({ components: { asset: { marks: 5 } } }), aid("a")),
    ).toBe(false);
    expect(isMarkedDeleted(stateOf(slice, {}), aid("constructor"))).toBe(false);
  });

  it("does not call an asset deleted that is in the library again, whatever its old mark says", () => {
    const marks = { a: { deleted_at: "2026-02-03T00:00:00.000Z" } };
    expect(isMarkedDeleted(stateOf(slice, marks, {}), aid("a"))).toBe(true);
    expect(isMarkedDeleted(stateOf(slice, marks, { a: { id: "a" } }), aid("a"))).toBe(false);
    const report = getReport(stateOf(slice, marks, { a: {} }), undefined, store);
    const full = report.references.find((group) => group.role === "full")?.images;
    expect(full?.find((image) => image.asset === "a")?.deleted).toBe(false);
  });

  it("lists at most 30 images per role and says how many were left out", () => {
    const many = sliceWith(
      item("r1", {
        name: "Hana",
        references: Array.from({ length: 35 }, (_, index) => ({
          asset: aid(`a${String(index)}`),
          role: "full",
          note: "",
        })).concat([{ asset: aid("z"), role: "bust", note: "" }]),
      }),
    );
    const report = getReport(stateOf(many), undefined, store);
    const full = report.references.find((group) => group.role === "full");
    expect(full?.images).toHaveLength(30);
    expect(full?.images[0]?.asset).toBe("a0");
    expect(full?.more).toBe(5);
    const bust = report.references.find((group) => group.role === "bust");
    expect(bust?.images).toHaveLength(1);
    expect(bust).not.toHaveProperty("more");
  });

  it("finds a character by a name typed in either Unicode form", () => {
    const composed = "하나";
    const decomposed = composed.normalize("NFD");
    expect(decomposed).not.toBe(composed);
    const korean = sliceWith(item("r1", { name: composed }));
    expect(findCharacter(korean, decomposed)?.id).toBe("r1");
    expect(findCharacter(sliceWith(item("r2", { name: decomposed })), composed)?.id).toBe("r2");
  });

  it("refuses an unknown character", () => {
    expect(refusal(() => getReport(stateOf(slice), "constructor", store)).code).toBe(
      "invalid_params",
    );
  });
});
