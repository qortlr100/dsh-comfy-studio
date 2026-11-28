/**
 * Tests of the description of a document for a chat mention.
 */
import type { AssetId, ProjectState, RecordId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { describeDocument } from "./mention.ts";
import type { DocItem } from "./types.ts";

/** @returns a document with defaults. */
function doc(id: string, fields: Partial<DocItem> = {}): DocItem {
  return {
    id: brandString<RecordId>(id),
    kind: "markdown",
    name: id,
    content: brandString<AssetId>(`c-${id}`),
    chars: 0,
    url: null,
    versions: [],
    created_at: "2026-02-01T00:00:00.000Z",
    updated_at: "2026-02-01T00:00:00.000Z",
    ...fields,
  };
}

/** @returns a state whose document slice holds the documents. */
function stateOf(...items: DocItem[]): ProjectState {
  return standIn<ProjectState>({
    components: { doc: { items: Object.fromEntries(items.map((each) => [each.id, each])) } },
  });
}

describe("describeDocument", () => {
  it("describes a short document with its whole text", () => {
    const state = stateOf(doc("d1", { name: "Plot", chars: 11 }));
    const text = describeDocument(state, "d1", () => "Once upon.");
    expect(text?.split("\n")[0]).toBe('document d1: "Plot"');
    expect(text).toContain("Kind: markdown.");
    expect(text).toContain("Text (10 characters):\nOnce upon.");
    expect(text?.split("\n").at(-1)).toContain("cs_doc_read");
  });

  it("cuts a long text at 1500 characters and names the offset of the rest", () => {
    const state = stateOf(doc("d1", { chars: 5000 }));
    const text = describeDocument(state, "d1", () => "x".repeat(5000)) ?? "";
    expect(text).toContain("Text (first 1500 of 5000 characters):");
    expect(text).toContain(`\n${"x".repeat(1500)}\n`);
    expect(text).not.toContain("x".repeat(1501));
    expect(text.split("\n").at(-1)).toBe("Read the rest with cs_doc_read (offset 1500).");
  });

  it("stays under the 2,000 characters a mention's description may have, with the longest name", () => {
    // The chat references cut a description at 2,000 characters; a cut would drop the line that names the offset.
    const state = stateOf(doc("d1", { name: "n".repeat(200), chars: 5000 }));
    const text = describeDocument(state, "d1", () => "x".repeat(5000)) ?? "";
    expect(text.length).toBeLessThan(2000);
    expect(text.split("\n").at(-1)).toBe("Read the rest with cs_doc_read (offset 1500).");
  });

  it("does not end between the two halves of a surrogate pair", () => {
    const state = stateOf(doc("d1"));
    const text =
      describeDocument(state, "d1", () => `${"x".repeat(1499)}😀${"y".repeat(10)}`) ?? "";
    expect(text).toContain("first 1499 of 1511 characters");
    expect(text).toContain("(offset 1499).");
  });

  it("says the text could not be read", () => {
    const text = describeDocument(stateOf(doc("d1", { chars: 40 })), "d1", () => null);
    expect(text).toContain("40 characters; the text could not be read.");
  });

  it("gives a link's address and no text", () => {
    const state = stateOf(doc("d1", { kind: "link", content: null, url: "https://example.com/a" }));
    const text = describeDocument(state, "d1", () => {
      throw new Error("a link has no text to read");
    });
    expect(text).toContain("Kind: link.");
    expect(text).toContain("Address: https://example.com/a");
  });

  it("answers null for an unknown ID, an inherited key and a project without the component", () => {
    expect(describeDocument(stateOf(doc("d1")), "d9", () => "")).toBeNull();
    expect(describeDocument(stateOf(doc("d1")), "constructor", () => "")).toBeNull();
    expect(describeDocument(standIn<ProjectState>({ components: {} }), "d1", () => "")).toBeNull();
  });
});
