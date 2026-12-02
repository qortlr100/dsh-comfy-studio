/**
 * The style exporter: writes `styles/<name>/profile.md`, `<role>/<asset>`, and `portrait/<asset>`. Partial
 * asset-selection exports contain no styles.
 *
 * @module @cs/style/export
 */
import type {
  AssetId,
  ExportContribution,
  ExporterSpec,
  ExportSelection,
  ProjectId,
  ProjectState,
} from "@cs/project/types";
import { distinctFolders } from "@cs/project/export-names";
import { sliceOf } from "./read.ts";
import { STYLE_COMPONENT, type StyleItem } from "./types.ts";

/** The top folder of the export that this exporter fills. */
export const STYLE_EXPORT_FOLDER = "styles";

/** What the exporter needs from the host. */
export interface StyleExportDeps {
  /** @returns an asset's display name; null when the store does not hold it. */
  nameOf(project: ProjectId, asset: AssetId): string | null;
}

const PROSE: ReadonlyArray<readonly [keyof StyleItem, string]> = [
  ["summary", "Summary"],
  ["visual_style", "Visual style"],
  ["color_palette", "Color palette"],
  ["camera_lens", "Camera & lens"],
  ["texture_grain", "Texture & grain"],
  ["lighting_mood", "Lighting & mood"],
  ["restrictions", "Restrictions"],
  ["notes", "Notes"],
];

function plainName(name: string): string {
  const cleaned = name.replace(/[\\/]/g, "_").trim();
  return /^[.\s]*$/.test(cleaned) ? "_" : cleaned;
}

function profileText(item: StyleItem, nameOf: (asset: AssetId) => string): string {
  const parts = [`# ${item.name.replace(/\s+/g, " ")}`];
  const summary = item.summary.trim();
  if (summary !== "") parts.push(summary);
  if (item.prompt_tags.length > 0) parts.push(`## Prompt tags\n\n${item.prompt_tags.join(", ")}`);
  if (item.negative_tags.length > 0) {
    parts.push(`## Negative tags\n\n${item.negative_tags.join(", ")}`);
  }
  for (const [field, heading] of PROSE) {
    if (field === "summary") continue;
    const value = item[field];
    if (typeof value === "string" && value.trim() !== "") {
      parts.push(`## ${heading}\n\n${value.trim()}`);
    }
  }
  if (item.portrait !== null) parts.push(`## Portrait\n\n${nameOf(item.portrait)}`);
  if (item.references.length > 0) {
    const lines = item.references.map((reference) => {
      const note = reference.note.trim() === "" ? "" : `: ${reference.note.trim()}`;
      return `- ${reference.role}: ${nameOf(reference.asset)}${note}`;
    });
    parts.push(`## References\n\n${lines.join("\n")}`);
  }
  return `${parts.join("\n\n")}\n`;
}

/**
 * @param state - a project's state.
 * @param deps - asset name lookup.
 * @param selection - omitted for full project export; non-empty omits styles.
 * @returns export contribution under `styles/`.
 */
export function styleContribution(
  state: ProjectState,
  deps: StyleExportDeps,
  selection?: ExportSelection,
): ExportContribution {
  if (selection !== undefined) return { entries: [], manifest: { count: 0, references: 0 } };
  const nameOf = (asset: AssetId): string => deps.nameOf(state.project.id, asset) ?? asset;
  const all = Object.values(sliceOf(state).items).toSorted((a, b) =>
    a.created_at !== b.created_at ? (a.created_at < b.created_at ? -1 : 1) : a.id < b.id ? -1 : 1,
  );
  const entries: ExportContribution["entries"] = [];
  let references = 0;
  const folderOf = distinctFolders();
  for (const item of all) {
    const folder = folderOf(item.name);
    entries.push({
      path: `${folder}/profile.md`,
      source: { text: profileText(item, nameOf) },
    });
    const folderOfRole = distinctFolders();
    const portraitFolder = folderOfRole("portrait");
    const roles = new Map<string, string>();
    for (const reference of item.references) {
      references += 1;
      const role = roles.get(reference.role) ?? folderOfRole(reference.role);
      roles.set(reference.role, role);
      entries.push({
        path: `${folder}/${role}/${plainName(nameOf(reference.asset))}`,
        source: { asset: reference.asset },
      });
    }
    if (item.portrait !== null) {
      entries.push({
        path: `${folder}/${portraitFolder}/${plainName(nameOf(item.portrait))}`,
        source: { asset: item.portrait },
      });
    }
  }
  return { entries, manifest: { count: all.length, references } };
}

/**
 * @param deps - asset name lookup.
 * @returns the exporter registered on `csProject.registerExporter`.
 */
export function styleExporter(deps: StyleExportDeps): ExporterSpec {
  return {
    component: STYLE_COMPONENT,
    folder: STYLE_EXPORT_FOLDER,
    entries: (state, selection) => styleContribution(state, deps, selection),
  };
}
