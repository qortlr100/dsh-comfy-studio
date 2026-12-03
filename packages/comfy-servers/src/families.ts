/**
 * The model families the user declared: per server, the family of a model file in a folder that
 * has families (`checkpoints`, `diffusion_models`, `loras`). A declaration fills the first step of
 * the order `@cs/comfy/model-families` tells a file's family by (declared, then metadata, then the
 * file name); the families and their rules stay that library's.
 *
 * A declaration belongs to the server's file name (the rule of the earlier app), so the records
 * live next to the servers: one record per server, keyed by its ID, in a small table interface
 * ({@link FamilyTable}, the storage domain's table in the plugin, memory in the unit tests).
 * Nothing here imports a dsh service.
 *
 * - Reads parse the record with `familiesRecordSchema`; one that does not parse reads as empty, is
 *   reported by its key only (once per key), and is overwritten by the next write. A declaration
 *   whose folder or family is no longer known is skipped when read and dropped by the next write.
 * - Writes of one server run one at a time, so two declarations cannot both pass the limit or
 *   lose each other's change.
 * - A file name is text a server gave (through the listing) or a person typed: it is checked
 *   (not empty, at most {@link FAMILY_FILE_CHARS} characters, no control character or line break)
 *   and stored as it is, never used as a path.
 *
 * The design is `docs/archive/PLAN_7-4.md` "계약 ① 계열 지정".
 *
 * @module @cs/comfy-servers/families
 */
import {
  detectFamily,
  familyById,
  isFamilyModelFolder,
  MODEL_FAMILIES,
} from "@cs/comfy/model-families";
import { ServerError } from "./errors.ts";
import { familiesRecordSchema, type FamiliesRecord, type StoredDeclaration } from "./schemas.ts";
import { rawMessageOf, scrubMessage } from "./scrub.ts";
import {
  FAMILY_LIMITS,
  SERVER_ID_PATTERN,
  type ListedFamilyEvidence,
  type ListedModelFamily,
  type ModelFamilyChoice,
  type ServerId,
} from "./types.ts";

/** The longest file name a declaration takes, in characters (code points). */
export const FAMILY_FILE_CHARS = 1_000;

/** The subset of the dsh domain table that the store uses. */
export interface FamilyTable {
  /** The record, or undefined. */
  get(key: string): unknown;
  /** A snapshot of every record. */
  entries(): Iterable<[string, unknown]>;
  /** Insert or replace one record durably. */
  put(key: string, value: FamiliesRecord): Promise<void>;
  /** Delete one record durably; false when it was absent. */
  delete(key: string): Promise<boolean>;
}

/** Store options. */
export interface FamilyStoreOptions {
  /** Throws `ServerError` `unknown_server` when the server is not stored. */
  requireServer: (id: ServerId) => void;
  /** Told the key of a stored record that does not parse; default nothing. */
  onInvalidRecord?: (key: string) => void;
  /** Told about a failed write; default nothing. */
  onWriteError?: (message: string) => void;
}

/**
 * @param text - a text.
 * @returns whether it holds a control character or a line or paragraph separator.
 */
function hasControl(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029)
      return true;
  }
  return false;
}

/**
 * Check one declaration as a route or a caller sends it.
 * @param folder - a model folder.
 * @param file - a file name in it.
 * @param family - a family ID, or null to remove the declaration.
 * @throws ServerError `invalid_request` with one sentence that says what is wrong.
 */
export function checkDeclaration(folder: string, file: string, family: string | null): void {
  if (!isFamilyModelFolder(folder))
    throw new ServerError(
      "invalid_request",
      "Only a file of checkpoints, diffusion_models or loras has a family.",
    );
  if (file === "" || Array.from(file).length > FAMILY_FILE_CHARS || hasControl(file))
    throw new ServerError(
      "invalid_request",
      `The file name must be one line of 1 to ${String(FAMILY_FILE_CHARS)} characters.`,
    );
  if (family !== null && familyById(family) === undefined)
    throw new ServerError("invalid_request", "There is no such model family.");
}

/** @returns every family the user can declare, in the library's order. */
export function familyChoices(): ModelFamilyChoice[] {
  return MODEL_FAMILIES.map((family) => ({ id: family.id, name: family.name }));
}

/**
 * Tell the family of each listed file of a folder that has families, from the declarations and
 * the file names only (no metadata is read).
 * @param files - the listed files.
 * @param declared - the declared family of a file, by file name.
 * @returns one item per file, in the order of `files`.
 */
export function listedFamilies(
  files: readonly string[],
  declared: ReadonlyMap<string, string>,
): ListedModelFamily[] {
  return files.map((file) => {
    const byName = detectFamily({ file });
    const named: ListedFamilyEvidence =
      byName.evidence === "filename" || byName.evidence === "conflict"
        ? byName.evidence
        : "unknown";
    const detected = named === "filename" ? byName.familyId : null;
    const family = declared.get(file);
    return family === undefined
      ? { file, family: detected, evidence: named, detected }
      : { file, family, evidence: "declared", detected };
  });
}

/**
 * @param entry - a stored declaration.
 * @returns whether its folder and family are still known.
 */
function current(entry: StoredDeclaration): boolean {
  return isFamilyModelFolder(entry.folder) && familyById(entry.family) !== undefined;
}

/** The declared families of every server. */
export class ModelFamilyStore {
  private readonly table: FamilyTable;
  private readonly requireServer: (id: ServerId) => void;
  private readonly onInvalidRecord: (key: string) => void;
  private readonly onWriteError: (message: string) => void;
  /** The last write queued per server; a server's entry goes once its queue is empty. */
  private readonly tails = new Map<ServerId, Promise<void>>();
  /** The keys of unparsable records already reported, so each is reported once. */
  private readonly reported = new Set<string>();

  /**
   * @param table - where the records live.
   * @param options - the server check and the reports.
   */
  constructor(table: FamilyTable, options: FamilyStoreOptions) {
    this.table = table;
    this.requireServer = options.requireServer;
    this.onInvalidRecord = options.onInvalidRecord ?? ((): void => undefined);
    this.onWriteError = options.onWriteError ?? ((): void => undefined);
  }

  // ---- reads ----

  /**
   * @param id - a server.
   * @param folder - a model folder.
   * @param file - a file in it.
   * @returns the family the user declared for the file, or null when none is (or the
   *   declaration's family is no longer known). Never throws.
   */
  declared(id: ServerId, folder: string, file: string): string | null {
    const found = this.entriesOf(id).find(
      (entry) => entry.folder === folder && entry.file === file,
    );
    return found === undefined || !current(found) ? null : found.family;
  }

  /**
   * @param id - a server.
   * @param folder - a model folder.
   * @returns the declared family of each declared file of the folder, by file name.
   */
  declarations(id: ServerId, folder: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const entry of this.entriesOf(id))
      if (entry.folder === folder && current(entry)) out.set(entry.file, entry.family);
    return out;
  }

  /**
   * @param id - a server.
   * @returns the declarations stored for it; empty when there is no record or it does not parse.
   */
  private entriesOf(id: ServerId): StoredDeclaration[] {
    if (!SERVER_ID_PATTERN.test(id)) return [];
    const raw = this.table.get(id);
    if (raw === undefined) return [];
    const parsed = familiesRecordSchema.safeParse(raw);
    if (parsed.success) return parsed.data.declared;
    if (!this.reported.has(id)) {
      this.reported.add(id);
      this.onInvalidRecord(id);
    }
    return [];
  }

  // ---- writes ----

  /**
   * Declare the family of one model file of a server, or remove its declaration.
   * @param id - the server.
   * @param folder - a folder that has families.
   * @param file - a file name in it.
   * @param family - a family ID; null removes the declaration (removing one that is not there is
   *   no error).
   * @throws ServerError `invalid_request`, `unknown_server`, `too_many_families`,
   *   `storage_failed`.
   */
  declare(id: ServerId, folder: string, file: string, family: string | null): Promise<void> {
    return this.queued(id, async () => {
      checkDeclaration(folder, file, family);
      this.requireServer(id);
      const kept = this.entriesOf(id).filter(
        (entry) => current(entry) && !(entry.folder === folder && entry.file === file),
      );
      if (family !== null && kept.length >= FAMILY_LIMITS.perServer)
        throw new ServerError(
          "too_many_families",
          `A server holds at most ${String(FAMILY_LIMITS.perServer)} declared families; set some files back to automatic first.`,
        );
      const declared = family === null ? kept : [...kept, { folder, file, family }];
      try {
        if (declared.length > 0) await this.table.put(id, { declared });
        else if (this.table.get(id) !== undefined) await this.table.delete(id);
      } catch (error) {
        throw this.storeFailure(error, "The model family could not be saved; try again.");
      }
      this.reported.delete(id);
    });
  }

  /**
   * Remove every declaration of a server, after the server was deleted. Never throws: a failure
   * is reported, and the record is removed again by {@link prune} at the next start.
   * @param id - the server.
   */
  forget(id: ServerId): Promise<void> {
    return this.queued(id, async () => {
      try {
        if (this.table.get(id) !== undefined) await this.table.delete(id);
        this.reported.delete(id);
      } catch (error) {
        this.report(error);
      }
    });
  }

  /**
   * Remove the records of servers that are not stored (left by a {@link forget} that failed).
   * Never throws.
   * @param isServer - whether a server ID has a stored record.
   */
  async prune(isServer: (id: ServerId) => boolean): Promise<void> {
    const orphans = [...this.table.entries()].map(([key]) => key).filter((key) => !isServer(key));
    await Promise.all(orphans.map((key) => this.forget(key)));
  }

  /**
   * Run a write of one server after the earlier writes of that server have settled.
   * @param id - the server.
   * @param work - the write.
   * @returns what the write gives.
   */
  private queued(id: ServerId, work: () => Promise<void>): Promise<void> {
    const before = this.tails.get(id) ?? Promise.resolve();
    const result = before.then(work);
    // Once settled, the queue of a server that nothing waits behind goes.
    const settle = (): undefined => {
      if (this.tails.get(id) === tail) this.tails.delete(id);
      return undefined;
    };
    const tail: Promise<void> = result.then(settle, settle);
    this.tails.set(id, tail);
    return result;
  }

  /**
   * @param error - what the table threw.
   * @param sentence - what the caller is told.
   * @returns the refusal; the original failure goes to `onWriteError`.
   */
  private storeFailure(error: unknown, sentence: string): ServerError {
    this.report(error);
    return new ServerError("storage_failed", sentence);
  }

  /** @param error - what the table threw; told to `onWriteError` on one line. */
  private report(error: unknown): void {
    const name = error instanceof Error ? error.name : "Error";
    this.onWriteError(`${name}: ${scrubMessage(rawMessageOf(error), [])}`);
  }
}
