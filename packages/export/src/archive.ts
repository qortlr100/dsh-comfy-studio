/**
 * The two archives of a project as entries for the archive writer (`zip.ts`): the export, which is what every
 * component contributes as files a person can read plus a `manifest.json`, and the backup, which is the project's own
 * `.comfy-studio` folder as it is.
 *
 * The writer pulls the entries one at a time, so the last entry of an export, the manifest, is made after the writer
 * has dealt with every file before it; the files it could not read (`onMissing`) are in the manifest. The export
 * gives the writer final names (safe and unique, see `archiveNames` in `zip.ts`), so the manifest's `missing` names
 * the files as they are, or would have been, in the archive; the writer's own pass leaves such a name unchanged.
 *
 * The backup relies on these facts about the layout of a project folder, which `@cs/project`'s record store
 * (`record-store.ts`) and `@cs/asset`'s store (`store.ts`) own; a change there is a change here:
 * - `records.jsonl` and `assets/index.jsonl` are append-only files of whole lines, each line appended with one write;
 * - `line.json` is replaced by a rename of `line.json.tmp`, so it is always whole, and it only points at a record that
 *   is already in `records.jsonl`;
 * - an object file `assets/objects/<sha256>` is written once, never changed, and exists before the index line and the
 *   record that name it (a crash leaves only a `.partial` file);
 * - `assets/thumbs/` (previews made again on demand), `*.partial` (uploads under way) and `*.tmp` (atomic writes under
 *   way) are not content;
 * - the `.comfy-studio` folder is a real directory of the project folder, not a link.
 *
 * @module @cs/export/archive
 */
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { PROJECT_DIR } from "@cs/project/folder";
import type {
  AssetReader,
  ExportPart,
  ExportSelection,
  ProjectId,
  ProjectInfo,
} from "@cs/project/types";
import type { ZipEntry } from "./types.ts";
import { archiveNames, safeArchivePath } from "./zip.ts";

/** The format names written into the archives. */
export const EXPORT_FORMAT = "comfy-studio-export";
export const BACKUP_FORMAT = "comfy-studio-backup";

/** What the archive builders need from the project layer. */
export interface ArchiveDeps {
  project: {
    /** @throws ProjectError `unknown_project`. */
    openProject(project: ProjectId): ProjectInfo;
    exportProject(project: ProjectId, selection?: ExportSelection): Promise<ExportPart[]>;
    assets(): AssetReader;
  };
  /** The clock; the real one when absent. */
  now?: () => Date;
}

/** A file the archive does not hold although its owner listed it. */
export interface MissingFile {
  /** The path the file would have had in the archive. */
  path: string;
  reason: string;
}

/** @returns the message of a thrown value. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param missing - the list the archive's manifest reports.
 * @returns the function to pass to the archive writer as `onMissing`: it adds the entry to the list.
 */
export function collectMissing(missing: MissingFile[]): (entry: ZipEntry, error: unknown) => void {
  return (entry, error) => {
    missing.push({ path: entry.name, reason: messageOf(error) });
  };
}

/**
 * Turn the contributions of every exporter into archive entries, then the manifest.
 * @param deps - the project layer.
 * @param project - the project.
 * @param missing - the list that the writer's `onMissing` fills (see {@link collectMissing}); the manifest reads it
 *   after the last file, so it is the manifest's `missing`.
 * @param selection - when given, only what it names is exported.
 * @returns the entries; the last one is `manifest.json`.
 * @throws ProjectError `unknown_project`, on the first pull.
 */
export async function* exportEntries(
  deps: ArchiveDeps,
  project: ProjectId,
  missing: MissingFile[],
  selection?: ExportSelection,
): AsyncGenerator<ZipEntry> {
  const info = deps.project.openProject(project);
  const parts = await deps.project.exportProject(project, selection);
  const assets = deps.project.assets();
  const described: Record<string, unknown> = {};
  const nameOf = archiveNames();
  for (const part of parts) {
    let files = 0;
    for (const entry of part.entries) {
      // The entry's own path is made safe first, so it keeps at least one part below its folder (`..` is `_`).
      const name = nameOf(`${part.folder}/${safeArchivePath(entry.path)}`);
      files += 1;
      const source = entry.source;
      if ("text" in source) {
        yield { name, source: { bytes: new TextEncoder().encode(source.text) } };
      } else if ("bytes" in source) {
        yield { name, source: { bytes: source.bytes } };
      } else {
        const found = locate(assets, source.asset, project);
        if (found === null) {
          missing.push({ path: name, reason: "The asset store does not have the asset." });
        } else {
          yield { name, source: found };
        }
      }
    }
    described[part.folder] = {
      component: part.component,
      files,
      ...part.manifest,
      ...(part.error === undefined ? {} : { error: part.error }),
    };
  }
  const manifest = {
    format: EXPORT_FORMAT,
    version: 1,
    exported_at: (deps.now?.() ?? new Date()).toISOString(),
    project: { id: info.id, title: info.title },
    parts: described,
    missing,
  };
  yield {
    name: nameOf("manifest.json"),
    source: { bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`) },
  };
}

/**
 * @param assets - the asset store.
 * @param asset - an asset ID.
 * @param project - the project that exports it.
 * @returns where the writer reads the asset: the project's own file, any file of the asset, or its bytes; null when
 *   the store has none of them.
 */
function locate(
  assets: AssetReader,
  asset: Parameters<AssetReader["read"]>[0],
  project: ProjectId,
): ZipEntry["source"] | null {
  for (const own of [true, false]) {
    try {
      const path = own ? assets.path(asset, project) : assets.path(asset);
      if (path !== null) return { file: path };
    } catch {
      // The store has no file of it under that rule; the next rule or the bytes may.
    }
  }
  try {
    return { bytes: assets.read(asset) };
  } catch {
    return null;
  }
}

/** The files of `.comfy-studio` that are only appended to: the archive holds their first complete lines. */
const APPEND_ONLY = new Set(["records.jsonl", "assets/index.jsonl"]);
/** The order the backup takes them in; see {@link backupEntries}. */
const FIRST = ["line.json", "records.jsonl", "assets/index.jsonl"];
/** A directory that is not backed up: previews are made again on demand. */
const SKIPPED_DIRECTORIES = new Set(["assets/thumbs"]);
/** Files that are not backed up: partial uploads and the temporary files of an atomic write. */
const SKIPPED_FILE = /(\.partial|\.tmp|\.lock)$/;

/**
 * @param path - a file that is appended to.
 * @param size - its size when a reader looked.
 * @returns the length of the head of the file that ends at a line break; 0 when there is none. A line is appended with
 *   one `write`, so the size is normally a line boundary already, but a large line is copied page by page and a
 *   crash can leave half a line; the archive never holds a torn last line.
 */
export async function lineBoundary(path: string, size: number): Promise<number> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const chunk = Buffer.alloc(64 * 1024);
    let end = size;
    while (end > 0) {
      const start = Math.max(0, end - chunk.length);
      const { bytesRead } = await handle.read(chunk, 0, end - start, start);
      const at = chunk.subarray(0, bytesRead).lastIndexOf(0x0a);
      if (at >= 0) return start + at + 1;
      end = start;
    }
    return 0;
  } finally {
    await handle.close();
  }
}

/**
 * Walk a directory in name order.
 * @param directory - the absolute path.
 * @param relative - its path under the root, `/`-separated; empty for the root.
 * @returns the regular files, as relative path and absolute path; symbolic links and special files are skipped.
 */
/**
 * @param error - what a file system call threw.
 * @returns whether the file or directory is not there (any more).
 */
function isGone(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function* walk(
  directory: string,
  relative: string,
): AsyncGenerator<{ relative: string; absolute: string }> {
  let listed;
  try {
    listed = await readdir(directory, { withFileTypes: true });
  } catch (error: unknown) {
    // Gone since it was listed (or a project without the folder): nothing of it to back up. A directory that is
    // there and cannot be read is an error: a backup that silently lacked it would pass as whole.
    if (isGone(error)) return;
    throw error;
  }
  listed.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const item of listed) {
    const path = relative === "" ? item.name : `${relative}/${item.name}`;
    const absolute = join(directory, item.name);
    if (item.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(path)) yield* walk(absolute, path);
    } else if (item.isFile() && !SKIPPED_FILE.test(item.name)) {
      yield { relative: path, absolute };
    }
  }
}

/** The backup refuses a project whose `.comfy-studio` is not a real directory. */
export class UnsafeFolderError extends Error {
  readonly code = "unsafe_folder";

  constructor(path: string) {
    super(`The project's ${PROJECT_DIR} folder is a symbolic link: ${path}`);
    this.name = "UnsafeFolderError";
  }
}

/**
 * @param deps - the project layer.
 * @param project - the project.
 * @throws ProjectError `unknown_project`; {@link UnsafeFolderError} when `.comfy-studio` is a symbolic link (a backup
 *   would carry what the link points at, or nothing).
 */
export async function checkBackupRoot(deps: ArchiveDeps, project: ProjectId): Promise<void> {
  const root = join(deps.project.openProject(project).path, PROJECT_DIR);
  let stats;
  try {
    stats = await lstat(root);
  } catch {
    return;
  }
  if (stats.isSymbolicLink()) throw new UnsafeFolderError(root);
}

/**
 * The project's `.comfy-studio` folder as it is, under the archive root `.comfy-studio/`, so unzipping the archive
 * into a folder restores the project. Previews, partial uploads and temporary files are left out. The log files are
 * cut at the last line break below their size when they were reached, and are taken before the object files: every
 * asset a record in the archive refers to was written before that record, so it is in the object listing that
 * follows. `line.json` comes first: it only ever points at a record that is already in `records.jsonl`.
 * @param deps - the project layer.
 * @param project - the project.
 * @returns the entries; the first one is `backup.json`.
 * @throws ProjectError `unknown_project`.
 */
export async function* backupEntries(
  deps: ArchiveDeps,
  project: ProjectId,
): AsyncGenerator<ZipEntry> {
  await checkBackupRoot(deps, project);
  const info = deps.project.openProject(project);
  const root = join(info.path, PROJECT_DIR);
  const backup = {
    format: BACKUP_FORMAT,
    version: 1,
    created_at: (deps.now?.() ?? new Date()).toISOString(),
    project: { id: info.id, title: info.title },
    restore:
      "Unzip this archive into an empty folder; it creates the folder .comfy-studio. " +
      "Open that folder as a workspace in DSH and it is the project.",
  };
  yield {
    name: "backup.json",
    source: { bytes: new TextEncoder().encode(`${JSON.stringify(backup, null, 2)}\n`) },
  };
  const taken = new Set<string>();
  const one = async (relative: string): Promise<ZipEntry | null> => {
    const absolute = join(root, ...relative.split("/"));
    let stats;
    try {
      stats = await lstat(absolute);
    } catch (error: unknown) {
      // Not there: a project without assets has no index, and a file can go between the listing and here. Anything
      // else (no permission, an I/O error) fails the backup instead of leaving the file out of it unsaid.
      if (isGone(error)) return null;
      throw error;
    }
    if (!stats.isFile()) {
      // A log that is there and is not a file would leave an archive whose `line.json` names records it lacks.
      if (FIRST.includes(relative)) {
        throw new Error(`The project's ${PROJECT_DIR}/${relative} is not a regular file.`);
      }
      return null;
    }
    taken.add(relative);
    const name = `${PROJECT_DIR}/${relative}`;
    if (!APPEND_ONLY.has(relative)) {
      return { name, source: { file: absolute }, modified: stats.mtime };
    }
    const maxBytes = await lineBoundary(absolute, stats.size);
    return { name, source: { file: absolute, maxBytes }, modified: stats.mtime };
  };
  for (const relative of FIRST) {
    const entry = await one(relative);
    if (entry !== null) yield entry;
  }
  // A project without a `.comfy-studio` folder has nothing to back up beyond `backup.json`.
  for await (const file of walk(root, "")) {
    if (taken.has(file.relative)) continue;
    const entry = await one(file.relative);
    if (entry !== null) yield entry;
  }
}
