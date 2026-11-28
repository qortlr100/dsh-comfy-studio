/**
 * The document exporter: what the document component puts into a project export. Each text document as
 * `documents/<name>.md` with its current text, and one `documents/links.md` that lists the link documents. A document
 * whose text cannot be read is left out and named in the manifest. A partial export (a selection of assets) has no
 * documents.
 *
 * @module @cs/document/export
 */
import type {
  ExportContribution,
  ExporterSpec,
  ExportSelection,
  ProjectState,
} from "@cs/project/types";
import { sliceOf } from "./read.ts";
import { DOC_COMPONENT, type DocItem } from "./types.ts";

/** The top folder of the export that this exporter fills. */
export const DOC_EXPORT_FOLDER = "documents";

/** What the exporter needs from the host. */
export interface DocumentExportDeps {
  /** @returns a document's whole current text; null for a text that cannot be read. */
  readText(item: DocItem): string | null;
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
 * @param text - a link's name.
 * @returns the text safe inside `[...]` of a Markdown link on one line.
 */
function linkLabel(text: string): string {
  return text.replace(/\s+/g, " ").replace(/[[\]\\]/g, (char) => `\\${char}`);
}

/**
 * @param state - a project's state.
 * @param deps - the text reader.
 * @param selection - set for a partial export, which has no documents.
 * @returns the files and the manifest part.
 */
export function documentContribution(
  state: ProjectState,
  deps: DocumentExportDeps,
  selection?: ExportSelection,
): ExportContribution {
  if (selection !== undefined) return { entries: [], manifest: { count: 0, links: 0 } };
  const all = Object.values(sliceOf(state).items).toSorted((a, b) =>
    a.created_at !== b.created_at ? (a.created_at < b.created_at ? -1 : 1) : a.id < b.id ? -1 : 1,
  );
  const entries: ExportContribution["entries"] = [];
  const unreadable: string[] = [];
  const links: DocItem[] = [];
  for (const item of all) {
    if (item.kind === "link") {
      if (item.url !== null) links.push(item);
      continue;
    }
    const text = deps.readText(item);
    if (text === null) unreadable.push(item.name);
    else entries.push({ path: `${plainName(item.name)}.md`, source: { text } });
  }
  const count = entries.length;
  const manifest: Record<string, unknown> = { count, links: links.length };
  if (unreadable.length > 0) manifest.unreadable = unreadable;
  if (links.length === 0) return { entries, manifest };
  // First, so the archive writer gives `links.md` to the generated list and numbers a document called `links`.
  const lines = links.map((item) => `- [${linkLabel(item.name)}](${item.url ?? ""})`);
  const list = { path: "links.md", source: { text: `# Links\n\n${lines.join("\n")}\n` } };
  return { entries: [list, ...entries], manifest };
}

/**
 * @param deps - the text reader.
 * @returns the exporter to register with `csProject.registerExporter`.
 */
export function documentExporter(deps: DocumentExportDeps): ExporterSpec {
  return {
    component: DOC_COMPONENT,
    folder: DOC_EXPORT_FOLDER,
    entries: (state, selection) => documentContribution(state, deps, selection),
  };
}
