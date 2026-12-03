/**
 * The server registry: the records in a small table interface ({@link ServerTable}, the storage
 * domain's table in the plugin, memory in the unit tests) and each server's secrets in dsh's
 * credential store ({@link ServerCredentials}), one reference per server and slot
 * (`CS_COMFY_<ID>_<SLOT>`, `validate.ts` `credentialName`). Nothing here imports a dsh service.
 *
 * The registry uses only what it stored itself: a secret counts (in a view, a connection, a save
 * that keeps it) only when the provider reports it from its own writable store (`OWN_SOURCE`). A
 * value of the same reference from the environment or a `.env` file is ignored everywhere, since
 * no removal here could take it away.
 *
 * - Reads parse every record with `recordSchema`; one that does not parse is skipped and reported
 *   by its key only (once per key), never by its content. It stays in the table, so a delete still
 *   removes it with its secrets.
 * - Writes run one at a time ({@link Serial}), so two saves cannot both pass the name check or the
 *   server limit.
 * - A save checks everything before its first write: the fields (`validate.ts`), the name, the
 *   limit, and that every `required` slot of the kind will have a value.
 *
 * A stored secret is bound to the kind and the origin it was given for (`validate.ts`
 * `carriesOver`): `key` to the origin of `base_url`, the volume keys to the origin of
 * `volume.endpoint`. When a save changes the kind or a slot's origin (http→https of the same host
 * included; a path alone is no change), the stored value of that slot does not carry over: it is
 * removed, and a `required` slot must be given again in the same save or the save is refused
 * `secret_missing` before anything is written. A slot that is not required (a local server's key)
 * is simply dropped and the view says so. A draft test follows the same rule
 * ({@link ServerRegistry.draftConnection}).
 *
 * Write order. The record and the credential store are two stores without a transaction between
 * them; every write is idempotent (a put of the same record, a set of the same value, an unset of
 * an absent reference), so a retry of the same save or delete repairs what a failure in the middle
 * left. The order is chosen so that no failure point leaves a key paired with a server it was not
 * given for, and what is left behind stays visible in the list:
 * - Save of an existing server: (1) unset every slot whose stored value goes: the `null` ones, the
 *   ones the save gives a new value (the old value must not outlive a failure of (3) next to the new
 *   address), the ones that do not carry over, and on a kind change every slot; (2) put the record;
 *   (3) set the given strings. A failure after (1) or (2) leaves the server with fewer secrets than
 *   asked, never with a stale one: its view says which are stored, and a backend of it is refused
 *   `secret_missing` until the save is repeated.
 * - Create: (1) put the record; (2) set the given strings. When (2) fails, the secrets written and
 *   the record are taken back (in the order of a delete). If that fails too, a record without its
 *   secrets stays: listed, repairable by saving the keys, and removable; never a secret without a
 *   record, which nothing would show or remove.
 * - Delete: (1) unset every slot; (2) delete the record; (3) `onRemoved` (the declared model
 *   families, best effort). A failure after (1) leaves a listed server without secrets, and the
 *   delete can be repeated; the record goes only once its secrets are gone, so a gone server
 *   leaves no secret behind.
 * Listeners hear one change after a save or delete that wrote anything, failed or not.
 *
 * The design is `docs/archive/PLAN_4-1.md`.
 *
 * @module @cs/comfy-servers/registry
 */
import { randomInt } from "node:crypto";
import { credentialRef, type CredentialProvider } from "@deepseek-ai/dsh-credentials";
import type { ServerConnection } from "./backend.ts";
import { ServerError } from "./errors.ts";
import { recordSchema } from "./schemas.ts";
import { rawMessageOf, scrubMessage } from "./scrub.ts";
import {
  KIND_SECRETS,
  SECRET_SLOTS,
  SERVER_LIMITS,
  type SecretSlot,
  type ServerDraft,
  type ServerId,
  type ServerRecord,
  type ServerView,
} from "./types.ts";
import {
  boundField,
  carriesOver,
  cleanDraft,
  credentialName,
  nameKey,
  type CleanDraft,
} from "./validate.ts";

/** The subset of the dsh domain table that the registry uses. */
export interface ServerTable {
  /** The record, or undefined. */
  get(key: string): unknown;
  /** A snapshot of every record. */
  entries(): Iterable<[string, unknown]>;
  /** Insert or replace one record durably. */
  put(key: string, value: ServerRecord): Promise<void>;
  /** Delete one record durably; false when it was absent. */
  delete(key: string): Promise<boolean>;
}

/** The part of dsh's credential service (`ctx.credentials`) that the registry uses. */
export type ServerCredentials = Pick<CredentialProvider, "set" | "unset" | "describe" | "resolve">;

/** Registry options. */
export interface RegistryOptions {
  /** The clock; default the real one. */
  now?: () => Date;
  /** Makes a server ID candidate; default 10 random characters of `[a-z0-9]`. */
  newId?: () => string;
  /** Told the key of a stored record that does not parse; default nothing. */
  onInvalidRecord?: (key: string) => void;
  /** Told about a failed write, with its text already scrubbed; default nothing. */
  onWriteError?: (message: string) => void;
  /** Told about a listener that threw; default nothing. */
  onListenerError?: (error: unknown) => void;
  /**
   * Called once a delete removed a server's record, before the delete settles, to remove what
   * belongs to the server elsewhere (its declared model families); default nothing. A failure is
   * told to `onListenerError` and does not fail the delete.
   */
  onRemoved?: (id: ServerId) => Promise<void>;
}

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** @returns 10 random characters of `[a-z0-9]`. */
export function randomServerId(): string {
  let id = "";
  for (let index = 0; index < 10; index += 1) id += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
  return id;
}

/** One queue: each work runs once every earlier one has settled, in call order. */
export class Serial {
  private tail: Promise<unknown> = Promise.resolve();

  /**
   * @param work - the work.
   * @returns what the work returns.
   */
  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work, work);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/**
 * The source the credential provider reports for a value it holds in its own writable store; the
 * registry counts and uses only such values. dsh 0.2.2-rc.5's local provider
 * (`@deepseek-ai/dsh-credentials-local`) resolves a reference from its file (`"file"`), then the
 * inherited environment (`"env"`), then `.env` files (`"project-env"`, `"user-env"`), and `unset`
 * removes only the file value. A fallback would outlive every removal the registry makes (a `null`
 * slot, a moved origin, a kind change) and reach a server it was not given for, so it is ignored.
 * Fail-closed: a provider that reports another source for its stored values resolves nothing here,
 * and its servers show their keys as missing. A detail of dsh-credentials-local: re-check on a dsh
 * upgrade.
 */
const OWN_SOURCE = "file";

/**
 * @param id - a server.
 * @param slot - a slot.
 * @returns the credential reference of the slot of the server.
 */
function refOf(id: ServerId, slot: SecretSlot) {
  return credentialRef(credentialName(id, slot));
}

/**
 * @param slot - a slot left without a value.
 * @param sentence - why.
 * @returns the refusal of a save.
 */
function missing(slot: SecretSlot, sentence: string): ServerError {
  return new ServerError("secret_missing", sentence, slot);
}

/** The registry of ComfyUI servers. */
export class ServerRegistry {
  private readonly table: ServerTable;
  private readonly credentials: ServerCredentials;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly onInvalidRecord: (key: string) => void;
  private readonly onWriteError: (message: string) => void;
  private readonly onListenerError: (error: unknown) => void;
  private readonly onRemoved: (id: ServerId) => Promise<void>;
  private readonly serial = new Serial();
  private readonly listeners = new Set<() => void>();
  /** The keys of unparsable records already reported, so each is reported once. */
  private readonly reported = new Set<string>();

  /**
   * @param table - where the records live.
   * @param credentials - where the secrets live.
   * @param options - clock, IDs and reports.
   */
  constructor(table: ServerTable, credentials: ServerCredentials, options: RegistryOptions = {}) {
    this.table = table;
    this.credentials = credentials;
    this.now = options.now ?? ((): Date => new Date());
    this.newId = options.newId ?? randomServerId;
    this.onInvalidRecord = options.onInvalidRecord ?? ((): void => undefined);
    this.onWriteError = options.onWriteError ?? ((): void => undefined);
    this.onListenerError = options.onListenerError ?? ((): void => undefined);
    this.onRemoved = options.onRemoved ?? ((): Promise<void> => Promise.resolve());
  }

  // ---- reads ----

  /** @returns every record that parses, oldest first. */
  records(): ServerRecord[] {
    const records: ServerRecord[] = [];
    for (const [key, raw] of this.table.entries()) {
      const parsed = recordSchema.safeParse(raw);
      if (parsed.success && parsed.data.id === key) records.push(parsed.data);
      else this.reportInvalid(key);
    }
    return records.toSorted(
      (one, two) => one.created_at.localeCompare(two.created_at) || one.id.localeCompare(two.id),
    );
  }

  /** @returns the record, or undefined when there is none or it does not parse. */
  record(id: ServerId): ServerRecord | undefined {
    const raw = this.table.get(id);
    if (raw === undefined) return undefined;
    const parsed = recordSchema.safeParse(raw);
    if (parsed.success && parsed.data.id === id) return parsed.data;
    this.reportInvalid(id);
    return undefined;
  }

  /** Report a record that does not parse, by its key, once. */
  private reportInvalid(key: string): void {
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.onInvalidRecord(key);
  }

  /** @returns the record. @throws ServerError `unknown_server`. */
  require(id: ServerId): ServerRecord {
    const record = this.record(id);
    if (record === undefined)
      throw new ServerError("unknown_server", "There is no such server; reload the list.");
    return record;
  }

  /** @returns every server with whether each secret of its kind is stored, oldest first. */
  list(): Promise<ServerView[]> {
    return Promise.all(this.records().map((record) => this.view(record)));
  }

  /** @returns the server as the routes answer it, or undefined. */
  async get(id: ServerId): Promise<ServerView | undefined> {
    const record = this.record(id);
    return record === undefined ? undefined : this.view(record);
  }

  /**
   * @param record - a record.
   * @returns the record with, per slot of its kind, whether a value is stored. A slot the store
   *   cannot describe counts as not stored.
   */
  async view(record: ServerRecord): Promise<ServerView> {
    const secrets: Partial<Record<SecretSlot, boolean>> = {};
    for (const { slot } of KIND_SECRETS[record.kind]) {
      secrets[slot] = await this.isStored(record.id, slot).catch(() => false);
    }
    return { ...record, secrets };
  }

  /**
   * The connection of a stored server, with its secrets resolved now (never kept).
   * @param id - the server.
   * @returns the fields and secrets. @throws ServerError `unknown_server`, `secret_missing`
   *   naming the slot, `storage_failed` when the store cannot be read.
   */
  async connection(id: ServerId): Promise<ServerConnection> {
    const record = this.require(id);
    const secrets: Partial<Record<SecretSlot, string>> = {};
    for (const { slot, required } of KIND_SECRETS[record.kind]) {
      const value = await this.resolve(id, slot);
      if (value !== undefined) secrets[slot] = value;
      else if (required)
        throw new ServerError(
          "secret_missing",
          `The server "${record.name}" has no ${slot} stored; save one in the server settings.`,
          slot,
        );
    }
    return {
      kind: record.kind,
      base_url: record.base_url,
      ...(record.volume === undefined ? {} : { volume: record.volume }),
      secrets,
    };
  }

  /**
   * The connection of a draft that is not stored: its fields checked as a save checks them (not
   * the name's uniqueness nor the limit, which do not change a connection). A slot the draft
   * leaves out takes the stored value of `id` only when `id` is given and the value carries over
   * (`carriesOver`: the same kind, and the slot's origin unchanged); otherwise it is as if nothing
   * were stored, so a stored key never reaches another kind of server or another host.
   * @param draft - the draft.
   * @param id - the server being edited, if any.
   * @returns the fields and secrets. @throws ServerError `invalid_request`, `unknown_server`,
   *   `secret_missing`, `storage_failed`.
   */
  async draftConnection(draft: ServerDraft, id?: ServerId): Promise<ServerConnection> {
    const clean = cleanDraft(draft);
    const stored = id === undefined ? undefined : this.require(id);
    const secrets: Partial<Record<SecretSlot, string>> = {};
    for (const { slot, required } of KIND_SECRETS[clean.kind]) {
      const given = clean.secrets[slot];
      const carried =
        given === undefined && stored !== undefined && carriesOver(stored, clean, slot);
      const value =
        typeof given === "string"
          ? given
          : carried && stored !== undefined
            ? await this.resolve(stored.id, slot)
            : undefined;
      if (value !== undefined) secrets[slot] = value;
      else if (required)
        throw new ServerError(
          "secret_missing",
          given === undefined && stored?.kind === clean.kind && !carried
            ? `The ${boundField(slot)} moved to another origin; type the ${slot} in to test.`
            : `A ${clean.kind} server needs its ${slot}; type it in to test.`,
          slot,
        );
    }
    return {
      kind: clean.kind,
      base_url: clean.base_url,
      ...(clean.volume === undefined ? {} : { volume: clean.volume }),
      secrets,
    };
  }

  // ---- writes ----

  /**
   * Create a server (no `id`) or change one; the write order is in the module comment.
   * @param id - the server to change; undefined to create one.
   * @param draft - the fields and secrets.
   * @returns the server as stored now.
   * @throws ServerError `invalid_request`, `unknown_server`, `name_taken`, `too_many_servers`,
   *   `secret_missing` (nothing written), `storage_failed` (see the module comment).
   */
  save(id: ServerId | undefined, draft: ServerDraft): Promise<ServerView> {
    return this.serial.run(async () => {
      const clean = cleanDraft(draft);
      const existing = id === undefined ? undefined : this.require(id);
      const records = this.records();
      if (existing === undefined && records.length >= SERVER_LIMITS.servers)
        throw new ServerError(
          "too_many_servers",
          `The registry holds at most ${SERVER_LIMITS.servers} servers; delete one first.`,
        );
      const key = nameKey(clean.name);
      if (records.some((record) => record.id !== id && nameKey(record.name) === key))
        throw new ServerError("name_taken", "Another server has this name; choose another one.");
      const plan = await this.planSecrets(existing, clean);
      const stamp = this.now().toISOString();
      const record = recordSchema.parse({
        id: existing?.id ?? this.freshId(),
        name: clean.name,
        kind: clean.kind,
        base_url: clean.base_url,
        ...(clean.volume === undefined ? {} : { volume: clean.volume }),
        created_at: existing?.created_at ?? stamp,
        updated_at: stamp,
      });
      const values = plan.set.map(([, value]) => value);
      let wrote = false;
      try {
        for (const slot of plan.unset) {
          await this.unset(record.id, slot, values);
          wrote = true;
        }
        await this.put(record, values);
        wrote = true;
        try {
          for (const [slot, value] of plan.set) await this.set(record.id, slot, value, values);
        } catch (error) {
          if (existing === undefined) await this.takeBack(record.id, values);
          throw error;
        }
        return await this.view(record);
      } finally {
        if (wrote) this.emit();
      }
    });
  }

  /**
   * Delete a server and its secrets: the secrets first, then the record.
   * @param id - the server.
   * @throws ServerError `unknown_server` (also for a second delete), `storage_failed`.
   */
  remove(id: ServerId): Promise<void> {
    return this.serial.run(async () => {
      // A record that no longer parses can still be deleted, with its secrets.
      if (this.table.get(id) === undefined)
        throw new ServerError("unknown_server", "There is no such server; reload the list.");
      let wrote = false;
      try {
        for (const slot of SECRET_SLOTS) {
          await this.unset(id, slot, []);
          wrote = true;
        }
        await this.deleteRecord(id, []);
        wrote = true;
        await this.onRemoved(id).catch((error: unknown) => {
          this.onListenerError(error);
        });
      } finally {
        if (wrote) this.emit();
      }
    });
  }

  /**
   * @param listener - called after each save or delete that wrote anything.
   * @returns a function that removes it.
   */
  onChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // ---- helpers ----

  /**
   * Which secrets a save writes, checked before anything is written.
   * @param existing - the stored record of a change; undefined for a create.
   * @param clean - the cleaned draft.
   * @returns the slots to unset and the values to set, in that order.
   * @throws ServerError `secret_missing` for a required slot that would be left without a value.
   */
  private async planSecrets(
    existing: ServerRecord | undefined,
    clean: CleanDraft,
  ): Promise<{ unset: SecretSlot[]; set: [SecretSlot, string][] }> {
    const kindChanged = existing !== undefined && existing.kind !== clean.kind;
    // Nothing stored carries over to another kind: every slot goes first, the given ones come back.
    const unset = new Set<SecretSlot>(kindChanged ? SECRET_SLOTS : []);
    const set: [SecretSlot, string][] = [];
    for (const { slot, required } of KIND_SECRETS[clean.kind]) {
      const given = clean.secrets[slot];
      if (typeof given === "string") {
        // A replaced value goes in step (1), so it cannot outlive a failure of step (3).
        if (existing !== undefined) unset.add(slot);
        set.push([slot, given]);
        continue;
      }
      if (existing === undefined) {
        if (required) throw missing(slot, `A ${clean.kind} server needs its ${slot}.`);
        continue;
      }
      if (given === null) {
        unset.add(slot);
        if (required) throw missing(slot, `A ${clean.kind} server needs its ${slot}.`);
        continue;
      }
      if (!carriesOver(existing, clean, slot)) {
        // Left out, but given for another kind or origin: dropped (refused when required).
        unset.add(slot);
        if (required)
          throw missing(
            slot,
            kindChanged
              ? `A server that becomes ${clean.kind} needs its ${slot} in the same save.`
              : `The ${boundField(slot)} moved to another origin; type the ${slot} again.`,
          );
        continue;
      }
      if (required && !(await this.isStored(existing.id, slot)))
        throw missing(slot, `The server has no ${slot} stored; type one in.`);
    }
    return { unset: [...unset], set };
  }

  /** @returns an ID no record has. */
  private freshId(): string {
    for (;;) {
      const id = this.newId();
      if (this.table.get(id) === undefined) return id;
    }
  }

  /** Undo a create whose secrets failed: its secrets, then its record. Failures are reported only. */
  private async takeBack(id: ServerId, values: readonly string[]): Promise<void> {
    try {
      for (const slot of SECRET_SLOTS) await this.unset(id, slot, values);
      await this.deleteRecord(id, values);
    } catch {
      // Reported by the helpers; the record stays listed without its secrets.
    }
  }

  /**
   * @returns whether the store holds a value for the slot in its own file ({@link OWN_SOURCE}); a
   *   value from the environment or a `.env` file does not count.
   */
  private async isStored(id: ServerId, slot: SecretSlot): Promise<boolean> {
    try {
      const info = await this.credentials.describe(refOf(id, slot));
      return info.configured && info.source === OWN_SOURCE;
    } catch (error) {
      throw this.storeFailure(error, [], "DSH's credential store could not be read.");
    }
  }

  /**
   * @returns the value the store holds for the slot in its own file ({@link OWN_SOURCE}), or
   *   undefined; a value from the environment or a `.env` file is never used.
   */
  private async resolve(id: ServerId, slot: SecretSlot): Promise<string | undefined> {
    let found: { value: string; source: string } | undefined;
    try {
      found = await this.credentials.resolve(refOf(id, slot));
    } catch (error) {
      throw this.storeFailure(error, [], "DSH's credential store could not be read.");
    }
    if (found === undefined || found.source !== OWN_SOURCE || found.value === "") return undefined;
    return found.value;
  }

  private async set(
    id: ServerId,
    slot: SecretSlot,
    value: string,
    values: readonly string[],
  ): Promise<void> {
    try {
      await this.credentials.set(refOf(id, slot), value);
    } catch (error) {
      throw this.storeFailure(error, values, `The ${slot} could not be stored; save again.`);
    }
  }

  private async unset(id: ServerId, slot: SecretSlot, values: readonly string[]): Promise<void> {
    try {
      await this.credentials.unset(refOf(id, slot));
    } catch (error) {
      throw this.storeFailure(error, values, `The ${slot} could not be removed; try again.`);
    }
  }

  private async put(record: ServerRecord, values: readonly string[]): Promise<void> {
    try {
      await this.table.put(record.id, record);
    } catch (error) {
      throw this.storeFailure(error, values, "The server list could not be written; save again.");
    }
  }

  private async deleteRecord(id: ServerId, values: readonly string[]): Promise<void> {
    try {
      await this.table.delete(id);
    } catch (error) {
      throw this.storeFailure(error, values, "The server could not be deleted; try again.");
    }
  }

  /**
   * @param error - what a store threw.
   * @param values - the secret values of the call, scrubbed from the report.
   * @param sentence - what the caller is told.
   * @returns the refusal; the original failure goes to `onWriteError`, scrubbed.
   */
  private storeFailure(error: unknown, values: readonly string[], sentence: string): ServerError {
    const name = error instanceof Error ? error.name : "Error";
    this.onWriteError(`${name}: ${scrubMessage(rawMessageOf(error), values)}`);
    return new ServerError("storage_failed", sentence);
  }

  /** Tell every listener; a listener's failure is reported, never thrown into the write. */
  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        this.onListenerError(error);
      }
    }
  }
}
