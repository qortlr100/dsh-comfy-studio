/**
 * Tests of the description of a workflow for a chat mention.
 */
import type { WorkflowParam } from "@cs/comfy/workflow";
import type { AssetId, ProjectState, RecordId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { describeWorkflow } from "./mention.ts";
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
    created_at: "2026-02-01T00:00:00.000Z",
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

/** @returns an exposed field. */
function field(n: number): WorkflowParam {
  return {
    id: `${String(n)}.text`,
    nodeId: String(n),
    input: "text",
    label: `Label ${String(n)}`,
    type: "text",
    default: "",
  };
}

describe("describeWorkflow", () => {
  it("describes a workflow: name, description, target, fields and the tools that read the rest", () => {
    const state = stateOf(
      item("w1", {
        name: "Portrait",
        description: "Studio light",
        target: { provider: "local", target: "main" },
        fields: [field(3), field(4)],
      }),
    );
    const text = describeWorkflow(state, "w1");
    expect(text?.split("\n")[0]).toBe('workflow w1: "Portrait"');
    expect(text).toContain("Description: Studio light");
    expect(text).toContain("Default target: local / main.");
    expect(text).toContain("- 3.text (text): Label 3");
    expect(text).toContain("- 4.text (text): Label 4");
    expect(text?.split("\n").at(-1)).toBe(
      "Read the fields with cs_workflow_get and the graph with cs_workflow_graph.",
    );
  });

  it("names the parent of a variant", () => {
    const state = stateOf(item("w1", { name: "Base" }), item("w2", { parent: rid("w1") }));
    expect(describeWorkflow(state, "w2")).toContain('A variant of workflow w1 ("Base").');
  });

  it("answers null for an unknown ID, an inherited key and a project without the component", () => {
    expect(describeWorkflow(stateOf(item("w1")), "w9")).toBeNull();
    expect(describeWorkflow(stateOf(item("w1")), "constructor")).toBeNull();
    expect(describeWorkflow(standIn<ProjectState>({ components: {} }), "w1")).toBeNull();
  });

  it("lists at most 20 fields and counts the rest, and cuts a long description", () => {
    const fields = Array.from({ length: 23 }, (_, index) => field(index + 1));
    const state = stateOf(item("w1", { fields, description: "d".repeat(1000) }));
    const text = describeWorkflow(state, "w1") ?? "";
    expect(text).toContain("- 20.text (text)");
    expect(text).not.toContain("- 21.text (text)");
    expect(text).toContain("… and 3 more.");
    expect(text).toContain("…");
    expect(text.length).toBeLessThan(1500);
  });
});
