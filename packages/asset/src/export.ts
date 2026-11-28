/**
 * The asset exporter: what the asset library puts into a project export. The adopted assets (not pending, held or
 * deleted ones) as files under `assets/<folder path>/<name>`; a partial export names assets and gets exactly those the
 * library still has. The files are copied by the export writer from the project's own folder.
 *
 * @module @cs/asset/export
 */
import type {
  AssetId,
  ExportContribution,
  ExporterSpec,
  ExportSelection,
  ProjectId,
  ProjectState,
  RecordId,
} from "@cs/project/types";
import { emptySlice } from "./reducer.ts";
import { ASSET_COMPONENT, type AssetItem, type AssetSlice, type StoredAsset } from "./types.ts";

/** The top folder of the export that this exporter fills. */
export const ASSET_EXPORT_FOLDER = "assets";

/** What the exporter needs from the host. */
export interface AssetExportDeps {
  /**
   * @param project - the project that exports; the same bytes lie in several project folders under different names.
   * @returns the display name and size of the asset in that project's own folder; undefined when the store has none.
   */
  entry(project: ProjectId, asset: AssetId): Pick<StoredAsset, "name" | "size_bytes"> | undefined;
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
 * @param slice - the asset slice.
 * @param id - a folder ID, or null for the root.
 * @returns the folder's path segments from the root; empty for the root or an unknown folder.
 */
function folderSegments(slice: AssetSlice, id: RecordId | null): string[] {
  const names: string[] = [];
  const seen = new Set<RecordId>();
  let current = id;
  while (current !== null) {
    const folder = slice.folders[current];
    if (folder === undefined || seen.has(current)) return [];
    seen.add(current);
    names.unshift(plainName(folder.name));
    current = folder.parent;
  }
  return names;
}

/**
 * @param state - a project's state.
 * @param deps - the store's entries.
 * @param selection - the assets a partial export names.
 * @returns the files and the manifest part.
 */
export function assetContribution(
  state: ProjectState,
  deps: AssetExportDeps,
  selection?: ExportSelection,
): ExportContribution {
  const slice = state.components[ASSET_COMPONENT] ?? emptySlice();
  let items: AssetItem[];
  const notFound: AssetId[] = [];
  if (selection === undefined) {
    items = Object.values(slice.items).filter((item) => item.review === "adopted");
  } else {
    items = [];
    const seen = new Set<AssetId>();
    for (const id of selection.assets) {
      if (seen.has(id)) continue;
      seen.add(id);
      const item = Object.hasOwn(slice.items, id) ? slice.items[id] : undefined;
      if (item === undefined) notFound.push(id);
      else items.push(item);
    }
  }
  items.sort((a, b) =>
    a.added_at !== b.added_at ? (a.added_at < b.added_at ? -1 : 1) : a.id < b.id ? -1 : 1,
  );
  let bytes = 0;
  const entries = items.map((item) => {
    const stored = deps.entry(state.project.id, item.id);
    if (stored !== undefined) bytes += stored.size_bytes;
    const name = plainName(stored?.name ?? item.id);
    return {
      path: [...folderSegments(slice, item.folder), name].join("/"),
      source: { asset: item.id },
    };
  });
  const manifest: Record<string, unknown> = { count: entries.length, bytes };
  if (notFound.length > 0) manifest.not_found = notFound;
  return { entries, manifest };
}

/**
 * @param deps - the store's entries.
 * @returns the exporter to register with `csProject.registerExporter`.
 */
export function assetExporter(deps: AssetExportDeps): ExporterSpec {
  return {
    component: ASSET_COMPONENT,
    folder: ASSET_EXPORT_FOLDER,
    entries: (state, selection) => assetContribution(state, deps, selection),
  };
}
