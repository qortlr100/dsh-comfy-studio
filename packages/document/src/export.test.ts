/**
 * Tests of the document exporter.
 */
import type { AssetId, ProjectState, RecordId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { documentContribution, documentExporter } from "./export.ts";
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
    created_at: `2026-02-01T00:00:0${id.slice(-1)}.000Z`,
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

const deps = {
  readText: (item: DocItem): string | null => (item.id === "d3" ? null : `text of ${item.name}`),
};

describe("documentContribution", () => {
  it("writes each text as Markdown and the links in one file", () => {
    const state = stateOf(
      doc("d1", { name: "Plot/Act 1" }),
      doc("d2", { kind: "text", name: "Notes" }),
      doc("d4", { kind: "link", name: "Ref [1]", content: null, url: "https://example.com/a" }),
    );
    const given = documentContribution(state, deps);
    // The list of links comes first: a document named "links" is numbered by the archive writer, not the list.
    expect(given.entries).toEqual([
      {
        path: "links.md",
        source: { text: "# Links\n\n- [Ref \\[1\\]](https://example.com/a)\n" },
      },
      { path: "Plot_Act 1.md", source: { text: "text of Plot/Act 1" } },
      { path: "Notes.md", source: { text: "text of Notes" } },
    ]);
    expect(given.manifest).toEqual({ count: 2, links: 1 });
  });

  it("puts the list of links before a document that is called links", () => {
    const state = stateOf(
      doc("d1", { name: "links" }),
      doc("d4", { kind: "link", name: "Ref", content: null, url: "https://example.com/a" }),
    );
    expect(documentContribution(state, deps).entries.map((each) => each.path)).toEqual([
      "links.md",
      "links.md",
    ]);
    // The first is the generated list.
    expect(documentContribution(state, deps).entries[0]?.source).toMatchObject({
      text: expect.stringContaining("# Links"),
    });
  });

  it("leaves out an unreadable text and names it", () => {
    const given = documentContribution(stateOf(doc("d1"), doc("d3", { name: "Lost" })), deps);
    expect(given.entries.map((each) => each.path)).toEqual(["d1.md"]);
    expect(given.manifest).toEqual({ count: 1, links: 0, unreadable: ["Lost"] });
  });

  it("gives nothing for a selection of assets", () => {
    expect(documentContribution(stateOf(doc("d1")), deps, { assets: [] }).entries).toEqual([]);
  });

  it("registers under the documents folder", () => {
    expect(documentExporter(deps).folder).toBe("documents");
  });
});
