/**
 * How a workflow is described to the agent when the user points at it in a chat message (the `workflow` mention
 * kind): its ID and name, what it is for, its default target and its exposed fields, and the tools that read the rest.
 *
 * @module @cs/workflow/mention
 */
import type { ProjectState, RecordId } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { ellipsize } from "./files.ts";
import { WORKFLOW_COMPONENT } from "./types.ts";

/** The mention kind. */
export const WORKFLOW_MENTION_KIND = "workflow";

/** The most exposed fields a description lists. */
const FIELDS_SHOWN = 20;

/** The most characters of the description of a workflow and of one field's label. */
const DESCRIPTION_CHARS = 400;
const LABEL_CHARS = 80;

/**
 * @param state - a project's state.
 * @param id - a workflow's ID.
 * @returns the description for the agent: lines of English text, the first being `workflow <id>: "<name>"`; null when
 *   the project has no workflow with that ID.
 */
export function describeWorkflow(state: ProjectState, id: string): string | null {
  const items = state.components[WORKFLOW_COMPONENT]?.items;
  if (items === undefined || !Object.hasOwn(items, id)) return null;
  const item = items[brandString<RecordId>(id)];
  if (item === undefined) return null;
  const lines = [`workflow ${id}: ${JSON.stringify(item.name)}`];
  if (item.description !== "")
    lines.push(`Description: ${ellipsize(item.description, DESCRIPTION_CHARS)}`);
  lines.push(`${String(item.nodes)} nodes.`);
  if (item.target !== null)
    lines.push(`Default target: ${item.target.provider} / ${item.target.target}.`);
  if (item.parent !== null) {
    const parent = Object.hasOwn(items, item.parent) ? items[item.parent] : undefined;
    lines.push(
      `A variant of workflow ${item.parent}${parent === undefined ? "" : ` (${JSON.stringify(parent.name)})`}.`,
    );
  }
  if (item.fields.length === 0) {
    lines.push("Exposed fields: none.");
  } else {
    lines.push("Exposed fields:");
    for (const field of item.fields.slice(0, FIELDS_SHOWN))
      lines.push(`- ${field.id} (${field.type}): ${ellipsize(field.label, LABEL_CHARS)}`);
    if (item.fields.length > FIELDS_SHOWN)
      lines.push(`… and ${String(item.fields.length - FIELDS_SHOWN)} more.`);
  }
  lines.push("Read the fields with cs_workflow_get and the graph with cs_workflow_graph.");
  return lines.join("\n");
}
