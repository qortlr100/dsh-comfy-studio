/** Tests of finding a document and of the list and read answers, on slices built by hand. */
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import type { AssetId, RecordId } from "@cs/project/types";
import { findDocument, listReport, matchDocuments, readReport, requireDocument } from "./read.ts";
import { DOC_LIMITS, type DocItem, type DocSlice } from "./types.ts";

/** @returns a document with the given fields. */
function doc(id: string, name: string, updated: number, extra: Partial<DocItem> = {}): DocItem {
  const time = new Date(Date.parse("2026-02-01T00:00:00.000Z") + updated * 1000).toISOString();
  return {
    id: brandString<RecordId>(id),
    kind: "markdown",
    name,
    content: brandString<AssetId>(`blob-${id}`),
    chars: 3,
    url: null,
    versions: [],
    created_at: time,
    updated_at: time,
    ...extra,
  };
}

/** @returns a slice of the documents. */
function sliceOf(...items: DocItem[]): DocSlice {
  return { items: Object.fromEntries(items.map((item) => [item.id, item])) };
}

describe("finding a document", () => {
  const slice = sliceOf(doc("d1", "Plan", 1), doc("d2", "plan", 2), doc("d3", "Notes", 3));

  it("finds by ID first, then by name, and says when a name is ambiguous", () => {
    expect(findDocument(slice, " d3 ")?.name).toBe("Notes");
    expect(findDocument(slice, "NOTES")?.id).toBe("d3");
    expect(findDocument(slice, "Plan")).toBeUndefined();
    expect(matchDocuments(slice, "plan").map((item) => item.id)).toEqual(["d2", "d1"]);
    expect(() => requireDocument(slice, "plan")).toThrow(/d1.*d2|d2.*d1/u);
    expect(() => requireDocument(slice, "missing")).toThrow("cs_doc_list");
  });

  it("never finds a prototype member by ID", () => {
    for (const ref of ["constructor", "__proto__", "toString", "valueOf"]) {
      expect(matchDocuments(slice, ref)).toEqual([]);
    }
    const odd = sliceOf(doc("d1", "constructor", 1));
    expect(findDocument(odd, "constructor")?.id).toBe("d1");
  });
});

describe("listReport", () => {
  it("orders by the newest change, then name and ID, and filters by every word", () => {
    const slice = sliceOf(
      doc("d1", "B notes", 5),
      doc("d2", "A notes", 5),
      doc("d3", "C", 9),
      doc("d4", "Notes plan", 1),
    );
    expect(listReport(slice).documents.map((entry) => entry.id)).toEqual(["d3", "d2", "d1", "d4"]);
    expect(listReport(slice, "NOTES").documents.map((entry) => entry.id)).toEqual([
      "d2",
      "d1",
      "d4",
    ]);
    expect(listReport(slice, "plan notes").documents.map((entry) => entry.id)).toEqual(["d4"]);
  });

  it("stops at the list limit and counts the rest", () => {
    const items = Array.from({ length: DOC_LIMITS.listItems + 5 }, (_, index) =>
      doc(`d${String(index)}`, `Doc ${String(index)}`, index),
    );
    const report = listReport(sliceOf(...items));
    expect(report.documents).toHaveLength(DOC_LIMITS.listItems);
    expect(report.more).toBe(5);
    expect(report.documents[0]?.id).toBe(`d${String(DOC_LIMITS.listItems + 4)}`);
  });
});

describe("readReport", () => {
  const item = doc("d1", "Long", 1);

  it("ends a part one unit early rather than between the halves of a pair", () => {
    const text = `${"a".repeat(DOC_LIMITS.readChars - 1)}😀tail`;
    const first = readReport(item, text, 0);
    expect(first.text).toHaveLength(DOC_LIMITS.readChars - 1);
    expect(first.next_offset).toBe(DOC_LIMITS.readChars - 1);
    const second = readReport(item, text, first.next_offset ?? 0);
    expect(second.text).toBe("😀tail");
    expect(second.next_offset).toBeNull();
  });

  it("cuts at the limit when the cut is not inside a pair, and walks a text to its end", () => {
    const text = "x".repeat(DOC_LIMITS.readChars * 2 + 10);
    const parts: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const part = readReport(item, text, offset);
      parts.push(part.text);
      offset = part.next_offset;
    }
    expect(parts.map((part) => part.length)).toEqual([
      DOC_LIMITS.readChars,
      DOC_LIMITS.readChars,
      10,
    ]);
  });

  it("answers an empty part past the end and an empty text for a link", () => {
    expect(readReport(item, "abc", 10)).toMatchObject({ text: "", next_offset: null, chars: 3 });
    const link = doc("d2", "Ref", 1, { kind: "link", content: null, chars: 0, url: "https://a.b" });
    expect(readReport(link, null, 0)).toMatchObject({
      kind: "link",
      url: "https://a.b",
      text: "",
      chars: 0,
      next_offset: null,
    });
  });
});
