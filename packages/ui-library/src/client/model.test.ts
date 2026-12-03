import { describe, expect, it } from "vitest";
import type { LibraryItemInfo } from "@cs/library/types";
import type { LibraryProjectItem } from "./contract.ts";
import {
  KIND_OPERATIONS,
  failureMessage,
  filterShared,
  localRows,
  nameError,
  parseList,
  parsePublished,
  sharedRows,
} from "./model.ts";
import { strings } from "./strings.ts";

function info(id: string, over: Partial<LibraryItemInfo> = {}): LibraryItemInfo {
  return {
    id,
    kind: "workflow",
    name: `name ${id}`,
    summary: "",
    rev: 1,
    blob_count: 0,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

function local(id: string, sharedId: string | null, sharedRev: number | null): LibraryProjectItem {
  return { id, name: `local ${id}`, sharedId, sharedRev };
}

describe("parseList", () => {
  it("keeps the asked kind, newest change first", () => {
    const answer = {
      items: [
        info("a", { updated_at: "2026-01-02T00:00:00.000Z" }),
        info("b", { updated_at: "2026-01-03T00:00:00.000Z" }),
        info("c", { kind: "style" }),
      ],
    };
    expect(parseList(answer, "workflow")?.map((item) => item.id)).toEqual(["b", "a"]);
  });

  it("refuses an answer that is not a list or has a broken entry", () => {
    expect(parseList(null, "workflow")).toBeNull();
    expect(parseList({}, "workflow")).toBeNull();
    expect(parseList({ items: [{ id: "x" }] }, "workflow")).toBeNull();
  });
});

describe("parsePublished", () => {
  it("reads the item or answers null", () => {
    expect(parsePublished({ item: info("a") })?.id).toBe("a");
    expect(parsePublished({ item: 3 })).toBeNull();
    expect(parsePublished(undefined)).toBeNull();
  });
});

describe("joining", () => {
  const shared = [info("s1", { rev: 3 }), info("s2")];
  const items = [
    local("w1", "s1", 2),
    local("w2", "s2", 1),
    local("w3", "gone", 1),
    local("w4", null, null),
  ];

  it("links each shared item to the project item imported from it", () => {
    expect(sharedRows(shared, items).map((row) => row.local?.id ?? null)).toEqual(["w1", "w2"]);
  });

  it("marks the item behind only when the shared revision is newer", () => {
    const rows = localRows(shared, items);
    expect(rows.map((row) => row.behind)).toEqual([true, false, false, false]);
    expect(rows.map((row) => row.linked)).toEqual([true, true, true, false]);
    expect(rows[2]?.shared).toBeNull();
  });
});

describe("filterShared", () => {
  it("needs every word in the name or the summary", () => {
    const list = [info("a", { name: "Hero", summary: "tall" }), info("b", { name: "Villain" })];
    expect(filterShared(list, "hero TALL").map((item) => item.id)).toEqual(["a"]);
    expect(filterShared(list, "  ")).toHaveLength(2);
  });
});

describe("nameError and failureMessage", () => {
  it("refuses an empty or too long name", () => {
    expect(nameError("workflow", "  ")).toBe(strings.nameRules.empty);
    expect(nameError("character", "x".repeat(61))).toBe(strings.nameRules.tooLong(60));
    expect(nameError("workflow", "x".repeat(61))).toBeNull();
  });

  it("maps a known code to its sentence and hides anything else", () => {
    const known = Object.assign(new Error("English words"), { code: "name_taken" });
    const unknown = Object.assign(new Error("English words"), { code: "internal_error" });
    expect(failureMessage(known)).toBe(strings.failures.codes.name_taken);
    expect(failureMessage(unknown)).toBe(strings.failures.generic);
    expect(failureMessage("x")).toBe(strings.failures.generic);
  });
});

describe("KIND_OPERATIONS", () => {
  it("names the owner's operations", () => {
    expect(KIND_OPERATIONS.character.importShared).toBe("char.import_shared");
    expect(KIND_OPERATIONS.workflow.syncParam).toBe("workflow");
  });
});
