/**
 * The character exporter: what the character component puts into a project export. Per character a folder
 * `characters/<name>/` with `profile.md` (every filled-in profile field as Markdown), the reference images under
 * `<role>/<asset name>` and the portrait under `portrait/<asset name>`. A partial export (a selection of assets) has
 * no characters.
 *
 * Every character has a folder of its own: two characters whose names would be the same folder in an archive (the same
 * name, names that differ only in case or in characters an archive cannot hold) get ` (2)`, ` (3)`… after the name, so
 * one character's references are never filed with another's.
 *
 * @module @cs/character/export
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
import { CHAR_COMPONENT, type CharacterItem } from "./types.ts";

/** The top folder of the export that this exporter fills. */
export const CHAR_EXPORT_FOLDER = "characters";

/** What the exporter needs from the host. */
export interface CharacterExportDeps {
  /** @returns an asset's display name; null when the asset store does not hold it. */
  nameOf(project: ProjectId, asset: AssetId): string | null;
}

/** The prose fields of a profile with their headings, in the order they are written. */
const PROSE: ReadonlyArray<readonly [keyof CharacterItem, string]> = [
  ["summary", "Summary"],
  ["appearance", "Appearance"],
  ["personality", "Personality"],
  ["background", "Background"],
  ["speech_style", "Speech style"],
  ["voice_hint", "Voice hint"],
  ["restrictions", "Restrictions"],
  ["notes", "Notes"],
];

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
 * @param item - a character.
 * @param nameOf - an asset's display name.
 * @returns the profile as Markdown: the name as the title, then each field that is filled in.
 */
function profileText(item: CharacterItem, nameOf: (asset: AssetId) => string): string {
  const parts = [`# ${item.name.replace(/\s+/g, " ")}`];
  const summary = item.summary.trim();
  if (summary !== "") parts.push(summary);
  if (item.prompt_tags.length > 0) parts.push(`## Prompt tags\n\n${item.prompt_tags.join(", ")}`);
  if (item.negative_tags.length > 0)
    parts.push(`## Negative tags\n\n${item.negative_tags.join(", ")}`);
  for (const [field, heading] of PROSE) {
    if (field === "summary") continue;
    const value = item[field];
    if (typeof value === "string" && value.trim() !== "")
      parts.push(`## ${heading}\n\n${value.trim()}`);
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
 * @param deps - the asset names.
 * @param selection - set for a partial export, which has no characters.
 * @returns the files and the manifest part.
 */
export function characterContribution(
  state: ProjectState,
  deps: CharacterExportDeps,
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
    // The portrait's folder first, so a role called `portrait` (or two roles that would be one folder) gets its own.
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
 * @param deps - the asset names.
 * @returns the exporter to register with `csProject.registerExporter`.
 */
export function characterExporter(deps: CharacterExportDeps): ExporterSpec {
  return {
    component: CHAR_COMPONENT,
    folder: CHAR_EXPORT_FOLDER,
    entries: (state, selection) => characterContribution(state, deps, selection),
  };
}
