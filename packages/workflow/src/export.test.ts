/**
 * Tests of the workflow exporter.
 */
import type { AssetId, ProjectState, RecordId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { workflowContribution, workflowExporter } from "./export.ts";
import { canonicalGraph } from "./files.ts";
import { sampleGraph } from "./testing/graphs.ts";
import type { WorkflowItem } from "./types.ts";

const rid = (text: string): RecordId => brandString<RecordId>(text);

/** @returns a workflow with defaults. */
function item(id: string, fields: Partial<WorkflowItem> = {}): WorkflowItem {
  return {
    id: rid(id),
    name: id,
    description: "",
    graph: brandString<AssetId>(`g-${id}`),
    fields: [],
    parent: null,
    target: null,
    nodes: 7,
    created_at: `2026-02-01T00:00:0${id.slice(-1)}.000Z`,
    updated_at: "2026-02-01T00:00:00.000Z",
    ...fields,
  };
}

/** @returns a state whose workflow slice holds the items. */
function stateOf(...items: WorkflowItem[]): ProjectState {
  return standIn<ProjectState>({
    components: { workflow: { items: Object.fromEntries(items.map((each) => [each.id, each])) } },
  });
}

const blobs = new Map<string, Uint8Array>([
  ["g-w1", canonicalGraph(sampleGraph())],
  ["g-w2", canonicalGraph(sampleGraph())],
  ["g-w3", new TextEncoder().encode("not json")],
]);
const deps = {
  read: (asset: AssetId): Uint8Array => {
    const bytes = blobs.get(asset);
    if (bytes === undefined) throw new Error("gone");
    return bytes;
  },
};

describe("workflowContribution", () => {
  it("writes each graph pretty-printed, a variant under its parent's name", () => {
    const state = stateOf(
      item("w1", { name: "Portrait/XL" }),
      item("w2", { name: "Portrait v2", parent: rid("w1") }),
    );
    const given = workflowContribution(state, deps);
    expect(given.entries.map((each) => each.path)).toEqual([
      "Portrait_XL.json",
      "Portrait v2 (variant of Portrait_XL).json",
    ]);
    const first = given.entries[0]?.source;
    expect(first !== undefined && "text" in first).toBe(true);
    const text = first !== undefined && "text" in first ? first.text : "";
    expect(text).toContain('\n  "3": {');
    expect(JSON.parse(text)).toMatchObject({ "3": { class_type: "KSampler" } });
    expect(given.manifest).toEqual({ count: 2 });
  });

  it("leaves out a graph it cannot read and names it", () => {
    const state = stateOf(item("w1"), item("w3", { name: "Broken" }), item("w4"));
    const given = workflowContribution(state, deps);
    expect(given.entries.map((each) => each.path)).toEqual(["w1.json"]);
    expect(given.manifest).toEqual({ count: 1, unreadable: ["Broken", "w4"] });
  });

  it("gives nothing for a selection of assets", () => {
    const given = workflowContribution(stateOf(item("w1")), deps, { assets: [] });
    expect(given.entries).toEqual([]);
  });

  it("registers under the workflows folder", () => {
    expect(workflowExporter(deps).folder).toBe("workflows");
  });
});
