/**
 * The workflow exporter: what the workflow component puts into a project export. One `workflows/<name>.json` per
 * workflow: the graph in ComfyUI API format, pretty-printed. A variant is `<name> (variant of <parent name>).json`.
 * A graph that cannot be read is left out and named in the manifest. A partial export (a selection of assets) has no
 * workflows.
 *
 * @module @cs/workflow/export
 */
import type {
  AssetId,
  ExportContribution,
  ExporterSpec,
  ExportSelection,
  ProjectState,
} from "@cs/project/types";
import { readGraph } from "./files.ts";
import { WORKFLOW_COMPONENT } from "./types.ts";

/** The top folder of the export that this exporter fills. */
export const WORKFLOW_EXPORT_FOLDER = "workflows";

/** What the exporter needs from the host. */
export interface WorkflowExportDeps {
  /** @returns the bytes of a blob; throws when the asset store cannot read it. */
  read(asset: AssetId): Uint8Array;
}

/**
 * @param name - a name a person typed.
 * @returns the name as one path segment: separators become `_`, so a name cannot make folders.
 */
function plainName(name: string): string {
  const cleaned = name.replace(/[\\/]/g, "_").trim();
  // A name of only dots (`.`, `..`) is a path part that means something else: it becomes `_`.
  return /^[.\s]*$/.test(cleaned) ? "_" : cleaned;
}

/**
 * @param state - a project's state.
 * @param deps - the blob reader.
 * @param selection - set for a partial export, which has no workflows.
 * @returns the files and the manifest part.
 */
export function workflowContribution(
  state: ProjectState,
  deps: WorkflowExportDeps,
  selection?: ExportSelection,
): ExportContribution {
  if (selection !== undefined) return { entries: [], manifest: { count: 0 } };
  const items = state.components[WORKFLOW_COMPONENT]?.items ?? {};
  const all = Object.values(items).toSorted((a, b) =>
    a.created_at !== b.created_at ? (a.created_at < b.created_at ? -1 : 1) : a.id < b.id ? -1 : 1,
  );
  const entries: ExportContribution["entries"] = [];
  const unreadable: string[] = [];
  for (const item of all) {
    const parent =
      item.parent !== null && Object.hasOwn(items, item.parent) ? items[item.parent] : undefined;
    const name = plainName(
      parent === undefined ? item.name : `${item.name} (variant of ${parent.name})`,
    );
    try {
      const graph = readGraph(deps.read(item.graph));
      entries.push({
        path: `${name}.json`,
        source: { text: `${JSON.stringify(graph, null, 2)}\n` },
      });
    } catch {
      unreadable.push(item.name);
    }
  }
  const manifest: Record<string, unknown> = { count: entries.length };
  if (unreadable.length > 0) manifest.unreadable = unreadable;
  return { entries, manifest };
}

/**
 * @param deps - the blob reader.
 * @returns the exporter to register with `csProject.registerExporter`.
 */
export function workflowExporter(deps: WorkflowExportDeps): ExporterSpec {
  return {
    component: WORKFLOW_COMPONENT,
    folder: WORKFLOW_EXPORT_FOLDER,
    entries: (state, selection) => workflowContribution(state, deps, selection),
  };
}
