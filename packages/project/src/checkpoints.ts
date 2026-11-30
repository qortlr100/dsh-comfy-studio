/**
 * Checkpoint files: what a `resumable` operation saved about its running record (`OperationContext.saveCheckpoint`), so
 * that the next process can execute the operation again from there. They live beside the records, outside
 * `records.jsonl`, one file per record:
 *
 * ```
 * <folder>/.comfy-studio/checkpoints/<record id>.json   the last value the operation saved, as JSON
 * ```
 *
 * A save writes `<record id>.json.tmp` in the same directory and renames it over the file, so a reader sees the whole
 * earlier value or the whole new one. Saves are synchronous, so two saves of one record land in call order. A file
 * that does not parse, or holds `null`, is no checkpoint. Records, reducers and the history never read these files,
 * and no state or view carries their values.
 *
 * Calls: the file system only. Called by the runner (`checkpointDir`, `checkpointFile`, `readCheckpoint`,
 * `writeCheckpoint`, `removeCheckpoint`, `sweepCheckpoints`).
 *
 * @module @cs/project/checkpoints
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { PROJECT_DIR } from "./folder.ts";
import type { RecordId } from "./types.ts";

/** The directory of the checkpoint files in a project's `.comfy-studio/` directory. */
export const CHECKPOINT_DIR = "checkpoints";

/** The suffix of a checkpoint file. */
const SUFFIX = ".json";

/** The suffix of a checkpoint file being written. */
const TEMPORARY_SUFFIX = ".tmp";

/**
 * @param folder - a project folder (`ProjectInfo.path`).
 * @returns the folder's checkpoint directory.
 */
export function checkpointDir(folder: string): string {
  return join(folder, PROJECT_DIR, CHECKPOINT_DIR);
}

/**
 * @param folder - a project folder (`ProjectInfo.path`).
 * @param record - a record of the project.
 * @returns the path of the record's checkpoint file.
 */
export function checkpointFile(folder: string, record: RecordId): string {
  return join(checkpointDir(folder), `${record}${SUFFIX}`);
}

/**
 * @param file - a checkpoint file.
 * @returns the value it holds; null when the file is missing, cannot be read, does not parse, or holds `null`.
 */
export function readCheckpoint(file: string): JsonValue | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  try {
    // The file was written by `writeCheckpoint` from a JSON value.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return JSON.parse(text) as JsonValue;
  } catch {
    return null;
  }
}

/**
 * Replace a checkpoint file with a value: write the temporary file, then rename it over the file. Creates the
 * directory when missing.
 * @param file - a checkpoint file.
 * @param value - the value; it must serialize as JSON.
 * @throws when the value does not serialize or the file cannot be written; the file then keeps its earlier value.
 */
export function writeCheckpoint(file: string, value: JsonValue): void {
  const text = JSON.stringify(value);
  const temporary = `${file}${TEMPORARY_SUFFIX}`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(temporary, text);
  renameSync(temporary, file);
}

/**
 * Remove a checkpoint file and its temporary file; a missing file is no error.
 * @param file - a checkpoint file.
 * @throws when a file exists and cannot be removed.
 */
export function removeCheckpoint(file: string): void {
  rmSync(file, { force: true });
  rmSync(`${file}${TEMPORARY_SUFFIX}`, { force: true });
}

/**
 * Clean a checkpoint directory at service start: remove every temporary file, and every checkpoint file whose record
 * `keep` refuses. Files with other names are left alone; a missing directory is no error.
 * @param dir - a checkpoint directory ({@link checkpointDir}).
 * @param keep - whether the checkpoint of a record stays.
 */
export function sweepCheckpoints(dir: string, keep: (record: string) => boolean): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const remove =
      name.endsWith(TEMPORARY_SUFFIX) ||
      (name.endsWith(SUFFIX) && !keep(name.slice(0, -SUFFIX.length)));
    if (remove) rmSync(join(dir, name), { force: true });
  }
}
