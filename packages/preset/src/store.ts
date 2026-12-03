/**
 * The preset store: every rule about presets, their versions and the proposals an agent makes, written against a
 * small table interface ({@link PresetTables}) so that unit tests run it on memory and the plugin binds it to the dsh
 * storage domain. Nothing here imports dsh.
 *
 * - Cleaning and limits: {@link PRESET_LIMITS}. Every length is counted in UTF-16 code units (`String.length`), the
 *   same unit everywhere (names, descriptions, contents, notes, edits, the inline cap of automatic changes).
 * - Versions: a change that really changes the name or the content first stores the name and content it replaces as a
 *   version (`seq` counts up per preset); {@link PRESET_LIMITS.versions} versions of a preset are kept, the newest
 *   ones, except that automatic changes never push out the user's own latest text ({@link userTextVersion}).
 * - Serialisation: every read-modify-write of one preset runs under that preset's lock, one at a time; creating a
 *   preset and changing a name also hold the name lock (taken before a preset lock, never after), so two calls can
 *   never take one name. A decision of one proposal runs once at a time; a second one meanwhile is refused `busy`.
 * - Proposals: an agent never writes a preset directly. Its call writes a pending proposal that only the user accepts
 *   or rejects ({@link PresetStore.decide}); at most {@link PRESET_LIMITS.pendingProposals} wait at once. The single
 *   exception is auto-improve: a call of a top-level agent (not a delegated one) of an enabled preset with
 *   `auto_improve` on, carrying only `edits` that really change the content, made within a turn, applies at once while
 *   the turn has used fewer than {@link PRESET_LIMITS.autoPerTurn} automatic changes of that preset and, for an inline
 *   preset, the result is at most {@link PRESET_LIMITS.inlineAutoChars}; otherwise it falls back to a pending proposal.
 *
 * - Context tags (`families`, `roles`, `kinds`, {@link ../context.ts}): guidance fields of the preset record, not part of
 *   a version (a restore brings back name and content only; a tag-only change leaves no version). An agent's call
 *   that carries any tag is always a proposal, so the auto-improve exception above never covers tags.
 *
 * Writes that touch several records (a version, then the preset, then the proposal) are not atomic together. A crash
 * between them leaves an extra version, or an applied change whose proposal still waits. Accepting such a proposal
 * again does not apply it twice: the preset record that carries an accepted change (an update of any field, or the
 * preset a create made) also carries the proposal's ID in `applied`, a receipt in the same record and so written
 * together with the change. An accept that finds its receipt only finishes the proposal ({@link PresetStore.decide});
 * the next write of the record for another reason drops the receipts of proposals that no longer wait. Once an
 * automatic change is written, a failure of the housekeeping after it (its proposal record, pruning) is reported to
 * `onWriteError` and the change is still answered as applied, so the agent does not retry it.
 *
 * The design is `docs/archive/PLAN_2-3f.md`.
 *
 * @module @cs/preset/store
 */
import { createHash, randomInt } from "node:crypto";
import { applyTextEdits, TextEditError } from "@cs/project/text-edits";
import { cleanContext, ContextError, mergeContext, sameContext } from "./context.ts";
import { PRESET_TEMPLATES } from "./strings.ts";
import {
  PRESET_LIMITS,
  PRESET_SKILL_PREFIX,
  type Preset,
  type PresetCreateBody,
  type PresetEdit,
  type PresetErrorCode,
  type PresetKind,
  type PresetRole,
  type PresetInfo,
  type PresetProposal,
  type PresetProposalStatus,
  type PresetUpdateBody,
  type PresetVersion,
  type PresetVersionInfo,
  type PresetVersionSource,
} from "./types.ts";

/** A refusal: a code from the contract and one English sentence that says why and what to do. */
export class PresetError extends Error {
  readonly code: PresetErrorCode;

  /**
   * @param code - why.
   * @param message - the sentence.
   */
  constructor(code: PresetErrorCode, message: string) {
    super(message);
    this.name = "PresetError";
    this.code = code;
  }
}

/** One table of the store: the subset of the dsh domain table that the store uses. */
export interface StoreTable<V> {
  /** The record, or undefined. */
  get(key: string): V | undefined;
  /** A snapshot of every record. */
  entries(): Iterable<[string, V]>;
  /** Insert or replace one record durably. */
  put(key: string, value: V): Promise<void>;
  /** Delete one record durably; false when it was absent. */
  delete(key: string): Promise<boolean>;
  /** Replace one existing record from its current value; rejects for a missing key. */
  update(key: string, fn: (current: V) => V): Promise<V>;
}

/** The three tables of the store. */
export interface PresetTables {
  presets: StoreTable<Preset>;
  /** Keyed {@link versionKey}. */
  versions: StoreTable<PresetVersion>;
  proposals: StoreTable<PresetProposal>;
}

/** What changed: the presets and proposals whose records were written or deleted. */
export interface PresetChange {
  presets: string[];
  proposals: string[];
}

/** Who makes a call. Only `user` decides proposals. */
export type PresetActor = "user" | "agent" | "system";

/** The chat session and turn an agent's call belongs to; null when the call has none. */
export interface CallOrigin {
  session: string | null;
  turn: string | null;
  /**
   * Whether the caller is a delegated (child) agent, or might be one because its depth could not be read. Such a call
   * never applies at once: each child is its own session with turns of its own, so a per-turn count would not bound
   * one user turn.
   */
  delegated: boolean;
}

/** An agent's change of one preset. */
export interface UpdateProposalInput {
  /** The preset: its ID, its skill name `preset-<id>`, or its name. */
  preset: string;
  edits?: PresetEdit[];
  content?: string;
  name?: string;
  description?: string;
  /** Context tags: the whole new list of a field; an empty list removes the field. */
  families?: string[];
  roles?: string[];
  kinds?: string[];
  note: string;
}

/** An agent's new preset. */
export interface CreateProposalInput {
  name: string;
  description: string;
  content: string;
  inline?: boolean;
  families?: string[];
  roles?: string[];
  kinds?: string[];
  note: string;
}

/** What {@link PresetStore.ensureTemplates} did: the presets it made and the names it skipped. */
export interface TemplatesResult {
  created: Preset[];
  /** The names of the built-in presets that were skipped because a preset of that name exists. */
  skipped: string[];
}

/**
 * Why a call of a preset that takes automatic changes was proposed instead: `approval` (the preset does not take this
 * call automatically), `delegated` (a delegated agent made it), `no_turn` (the call has no turn to count automatic
 * changes in), `inline_too_long` (the result would leave an inline preset over {@link PRESET_LIMITS.inlineAutoChars}),
 * `auto_used_up` (the automatic changes of this preset in this turn are used up).
 */
export type ProposeReason =
  "approval" | "delegated" | "no_turn" | "inline_too_long" | "auto_used_up";

/**
 * What an agent's call did.
 * - `proposed`: a pending proposal waits for the user; `reason` says why it was not applied at once.
 * - `applied`: auto-improve applied the edits; `left` is how many more automatic changes of this preset this turn may
 *   make.
 */
export type ProposeOutcome =
  | { kind: "proposed"; proposal: PresetProposal; reason: ProposeReason }
  | { kind: "applied"; proposal: PresetProposal; preset: Preset; left: number };

/** The proposal after a decision, and the preset it applied to (null when nothing was applied). */
export interface DecideResult {
  proposal: PresetProposal;
  preset: Preset | null;
}

/** Store options; the defaults are the real clock, random IDs and a bounded memory of 256 turn counters. */
export interface StoreOptions {
  now?: () => Date;
  /** A new ID: ten lower-case letters and digits. */
  newId?: () => string;
  /** How many (turn, preset) counters of automatic changes are remembered; the oldest are forgotten. */
  turnMemory?: number;
  /** Told when a change listener throws. */
  onListenerError?: (error: unknown) => void;
  /**
   * Told when a write after the change itself fails and is not thrown: the proposal record of an automatic change,
   * or pruning old versions and decided proposals.
   */
  onWriteError?: (error: unknown) => void;
}

/** The lock key every name change and creation holds. */
const NAME_LOCK = "names";

/** The characters of an ID. */
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** The length of an ID. */
const ID_LENGTH = 10;

/** The statuses of a decision the agent is told about. */
const TOLD_STATUSES: ReadonlySet<PresetProposalStatus> = new Set([
  "accepted",
  "rejected",
  "failed",
]);

/**
 * @returns a new random ID: ten lower-case letters and digits.
 */
export function randomPresetId(): string {
  let id = "";
  for (let index = 0; index < ID_LENGTH; index += 1)
    id += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
  return id;
}

/**
 * @param content - a preset's content.
 * @returns the first eight hex characters of the SHA-256 of its UTF-8 bytes.
 */
export function revOf(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex").slice(0, 8);
}

/**
 * @param name - a preset name.
 * @returns the form two names are compared in: trimmed, NFC, lower-cased.
 */
export function nameKey(name: string): string {
  return name.trim().normalize("NFC").toLowerCase().normalize("NFC");
}

/**
 * @param preset - the preset ID.
 * @param seq - the version number.
 * @returns the key of the version in the versions table. The storage keys must match `[a-zA-Z0-9_-]+` (the
 *   per-record JSON layout makes them file names), so the plan's `<preset>.<seq>` is written with a dash.
 */
export function versionKey(preset: string, seq: number): string {
  return `${preset}-${String(seq)}`;
}

/**
 * @param preset - a preset.
 * @returns it without its content and its bookkeeping (`applied`), with the content's length.
 */
export function presetInfo(preset: Preset): PresetInfo {
  const { content, applied: _applied, ...rest } = preset;
  return { ...rest, chars: content.length };
}

/**
 * @param preset - a preset record.
 * @param applied - the receipts it is to carry.
 * @returns the record with exactly these receipts; without the field when there are none.
 */
function withReceipts(preset: Preset, applied: readonly string[]): Preset {
  const { applied: _old, ...rest } = preset;
  return applied.length === 0 ? rest : { ...rest, applied: [...applied] };
}

/**
 * @param version - a version.
 * @returns it without its content, with the content's length.
 */
export function versionInfo(version: PresetVersion): PresetVersionInfo {
  const { content, ...rest } = version;
  return { ...rest, chars: content.length };
}

/**
 * @param text - a text.
 * @returns whether it holds a control character or a line or paragraph separator.
 */
function breaksLine(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 32 || code === 127 || code === 0x85 || code === 0x2028 || code === 0x2029)
      return true;
  }
  return false;
}

/**
 * Trim a one-line field and check its length.
 * @param value - the value as given.
 * @param field - its name, for the message.
 * @param min - the fewest characters after trimming.
 * @param max - the most characters after trimming.
 * @returns the trimmed value.
 * @throws PresetError `invalid_params`.
 */
function oneLine(value: string, field: string, min: number, max: number): string {
  const trimmed = value.trim();
  if (breaksLine(trimmed))
    throw new PresetError("invalid_params", `The ${field} must be one line of plain text.`);
  if (trimmed.length < min || trimmed.length > max) {
    const range = min === 0 ? `at most ${String(max)}` : `${String(min)} to ${String(max)}`;
    throw new PresetError("invalid_params", `The ${field} must be ${range} characters.`);
  }
  return trimmed;
}

/** @returns the cleaned name. @throws PresetError `invalid_params`. */
function cleanName(name: string): string {
  return oneLine(name, "name", 1, PRESET_LIMITS.nameChars);
}

/** @returns the cleaned description. @throws PresetError `invalid_params`. */
function cleanDescription(description: string): string {
  return oneLine(description, "description", 0, PRESET_LIMITS.descriptionChars);
}

/** @returns the cleaned note. @throws PresetError `invalid_params`. */
function cleanNote(note: string): string {
  return oneLine(note, "note", 1, PRESET_LIMITS.noteChars);
}

/**
 * Clean the context tags a call gives.
 * @param input - the given lists; a field not given stays out of the result.
 * @returns the cleaned lists. @throws PresetError `invalid_params` for an unknown value or too many.
 */
function cleanTags(input: {
  families?: readonly string[] | undefined;
  roles?: readonly string[] | undefined;
  kinds?: readonly string[] | undefined;
}): { families?: string[]; roles?: PresetRole[]; kinds?: PresetKind[] } {
  try {
    return cleanContext(input);
  } catch (error) {
    if (error instanceof ContextError) throw new PresetError("invalid_params", error.message);
    throw error;
  }
}

/**
 * Check a content, which is kept exactly as given.
 * @param content - the content.
 * @param result - whether it is the result of a change (the message then says so).
 * @throws PresetError `invalid_params` for a content that is empty after trimming or too long.
 */
function checkContent(content: string, result = false): void {
  const what = result ? "The changed content" : "The content";
  if (content.trim() === "")
    throw new PresetError(
      "invalid_params",
      result ? "The change would leave the preset empty." : "The content is empty.",
    );
  if (content.length > PRESET_LIMITS.contentChars) {
    throw new PresetError(
      "invalid_params",
      `${what} is ${String(content.length)} characters; the most is ${String(PRESET_LIMITS.contentChars)}.`,
    );
  }
}

/**
 * Check the shape of a list of edits: 1 to {@link PRESET_LIMITS.edits} edits, each naming text, all together at
 * most twice the content limit (an edit may name the whole content and replace it with a whole new one).
 * @param edits - the edits.
 * @throws PresetError `invalid_params`.
 */
function checkEdits(edits: readonly PresetEdit[]): void {
  if (edits.length < 1 || edits.length > PRESET_LIMITS.edits)
    throw new PresetError(
      "invalid_params",
      `Give 1 to ${String(PRESET_LIMITS.edits)} edits; this call has ${String(edits.length)}.`,
    );
  let total = 0;
  for (const [index, edit] of edits.entries()) {
    if (edit.old_text === "")
      throw new PresetError("invalid_params", `Edit ${String(index + 1)}: old_text is empty.`);
    total += edit.old_text.length + edit.new_text.length;
  }
  if (total > 2 * PRESET_LIMITS.contentChars)
    throw new PresetError("invalid_params", "The edits are too long; propose a shorter change.");
}

/**
 * The version that pruning keeps whatever its age: the one that holds the user's own latest text while only
 * automatic changes followed it.
 *
 * A version holds the text a change replaced, and its `source` names who made that change. Every source but `auto`
 * is the user's: `user` and `restore` are the user's own edits, `agent` is a proposal the user accepted. So the text
 * the user last wrote or accepted is the text right after the newest non-`auto` version, which the first automatic
 * change after it replaced: the next version. With no non-`auto` version left, it is the oldest version (the text the
 * preset was created with, or one this rule kept before). With no version after the newest non-`auto` one, the
 * user's text is the current content and nothing needs keeping.
 * @param versions - the versions of one preset, oldest first.
 * @returns the `seq` of that version, or null when there is none.
 */
export function userTextVersion(versions: readonly PresetVersion[]): number | null {
  const own = versions.findLastIndex((version) => version.source !== "auto");
  return versions[own + 1]?.seq ?? null;
}

/** A queue per key: the work of one key runs one at a time, in call order. */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<void>>();

  /**
   * @param key - the key.
   * @param work - the work; it runs once every earlier work of the key has settled.
   * @returns what the work returns.
   */
  async run<T>(key: string, work: () => Promise<T> | T): Promise<T> {
    const before = this.tails.get(key) ?? Promise.resolve();
    // Assigned synchronously by the promise executor below.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = before.then(() => held);
    this.tails.set(key, tail);
    await before;
    try {
      return await work();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

/** The presets, their versions and proposals, with every rule of `docs/archive/PLAN_2-3f.md`. */
export class PresetStore {
  private readonly tables: PresetTables;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly turnMemory: number;
  private readonly onListenerError: (error: unknown) => void;
  private readonly onWriteError: (error: unknown) => void;
  private readonly locks = new KeyedLock();
  /** Pending proposals whose write is under way; counted against the limit before they land. */
  private pendingWrites = 0;
  /** The proposals whose decision is running. */
  private readonly deciding = new Set<string>();
  /** Automatic changes used, by session, turn and preset; insertion order is age. */
  private readonly autoUsed = new Map<string, number>();
  private readonly listeners = new Set<(change: PresetChange) => void>();

  /**
   * @param tables - where the records live.
   * @param options - clock, IDs, and the memory of turn counters.
   */
  constructor(tables: PresetTables, options: StoreOptions = {}) {
    this.tables = tables;
    this.now = options.now ?? ((): Date => new Date());
    this.newId = options.newId ?? randomPresetId;
    this.turnMemory = options.turnMemory ?? 256;
    this.onListenerError = options.onListenerError ?? ((): void => undefined);
    this.onWriteError = options.onWriteError ?? ((): void => undefined);
  }

  // ---- reads ----

  /** @returns every preset, oldest first. */
  list(): Preset[] {
    return [...this.tables.presets.entries()]
      .map(([, preset]) => preset)
      .toSorted((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  }

  /** @returns the preset, or undefined. */
  get(id: string): Preset | undefined {
    return this.tables.presets.get(id);
  }

  /**
   * @param id - a preset ID.
   * @returns the preset. @throws PresetError `unknown_preset`.
   */
  require(id: string): Preset {
    const preset = this.tables.presets.get(id);
    if (preset === undefined)
      throw new PresetError("unknown_preset", `There is no preset with the ID ${id}.`);
    return preset;
  }

  /**
   * The enabled preset an agent names: by ID, by skill name `preset-<id>`, or by name (compared trimmed, NFC and
   * without case, as names are unique).
   * @param ref - what the agent wrote.
   * @returns the preset. @throws PresetError `unknown_preset`, also for a disabled preset, which no agent sees.
   */
  resolve(ref: string): Preset {
    const text = ref.trim();
    const enabled = (id: string): Preset | undefined => {
      const preset = this.tables.presets.get(id);
      return preset?.enabled === true ? preset : undefined;
    };
    const found =
      enabled(text) ??
      (text.startsWith(PRESET_SKILL_PREFIX)
        ? enabled(text.slice(PRESET_SKILL_PREFIX.length))
        : undefined) ??
      this.list().find((preset) => preset.enabled && nameKey(preset.name) === nameKey(text));
    if (found === undefined) {
      throw new PresetError(
        "unknown_preset",
        `There is no preset "${ref}". Name an existing preset by its ID, its skill name (preset-<id>) or its exact name, ` +
          "as the skill list shows them.",
      );
    }
    return found;
  }

  /**
   * @param id - a preset ID.
   * @returns its versions, newest first. @throws PresetError `unknown_preset`.
   */
  versions(id: string): PresetVersion[] {
    this.require(id);
    return this.versionsOf(id).toSorted((a, b) => b.seq - a.seq);
  }

  /**
   * @param id - a preset ID.
   * @param seq - a version number.
   * @returns the version. @throws PresetError `unknown_preset`, `unknown_version`.
   */
  version(id: string, seq: number): PresetVersion {
    this.require(id);
    const version = this.tables.versions.get(versionKey(id, seq));
    if (version === undefined)
      throw new PresetError(
        "unknown_version",
        `Preset ${id} has no version ${String(seq)}; it may have been dropped as one of the oldest.`,
      );
    return version;
  }

  /**
   * @param status - only proposals in this status; every proposal when omitted.
   * @returns the proposals, newest first.
   */
  proposals(status?: PresetProposalStatus): PresetProposal[] {
    return [...this.tables.proposals.entries()]
      .map(([, proposal]) => proposal)
      .filter((proposal) => status === undefined || proposal.status === status)
      .toSorted((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  }

  /** @returns the proposal. @throws PresetError `unknown_proposal`. */
  proposal(id: string): PresetProposal {
    const proposal = this.tables.proposals.get(id);
    if (proposal === undefined)
      throw new PresetError("unknown_proposal", `There is no preset proposal with the ID ${id}.`);
    return proposal;
  }

  /**
   * The decisions the agent of a session has not been told: its accepted, rejected and failed proposals with
   * `told: false`, oldest decision first. Automatic changes are not among them: their tool result told them.
   * @param session - a chat session.
   * @returns the proposals.
   */
  undelivered(session: string): PresetProposal[] {
    return [...this.tables.proposals.entries()]
      .map(([, proposal]) => proposal)
      .filter(
        (proposal) =>
          proposal.session === session && !proposal.told && TOLD_STATUSES.has(proposal.status),
      )
      .toSorted((a, b) => (a.decided_at ?? "").localeCompare(b.decided_at ?? ""));
  }

  /**
   * Record that the agent was told these decisions. A proposal that no longer exists is skipped.
   * @param ids - proposal IDs.
   */
  async markTold(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      if (this.tables.proposals.get(id) === undefined) continue;
      await this.tables.proposals.update(id, (proposal) => ({ ...proposal, told: true }));
    }
    if (ids.length > 0) this.emit({ presets: [], proposals: [...ids] });
  }

  /**
   * @param listener - called after each write with what changed.
   * @returns a function that removes it.
   */
  onChange(listener: (change: PresetChange) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // ---- the user's changes ----

  /**
   * Create a preset as the user. Enabled unless the body says otherwise; inline and auto-improve off unless it says so.
   * @param body - the fields.
   * @returns the preset. @throws PresetError `invalid_params`, `name_taken`.
   */
  async create(body: PresetCreateBody): Promise<Preset> {
    const name = cleanName(body.name);
    const description = cleanDescription(body.description ?? "");
    checkContent(body.content);
    const tags = mergeContext({}, cleanTags(body));
    return this.locks.run(NAME_LOCK, () =>
      this.insert({
        name,
        description,
        content: body.content,
        enabled: body.enabled ?? true,
        inline: body.inline ?? false,
        auto_improve: body.auto_improve ?? false,
        ...tags,
      }),
    );
  }

  /**
   * Change a preset as the user; a changed name or content leaves a version (`user`). A body that changes nothing
   * writes nothing.
   * @param body - the ID and the fields to change.
   * @returns the preset after the change. @throws PresetError `invalid_params`, `unknown_preset`, `name_taken`.
   */
  async update(body: PresetUpdateBody): Promise<Preset> {
    const name = body.name === undefined ? undefined : cleanName(body.name);
    const description =
      body.description === undefined ? undefined : cleanDescription(body.description);
    if (body.content !== undefined) checkContent(body.content);
    const tags = cleanTags(body);
    const change = (): Promise<Preset> =>
      this.locks.run(body.id, async () => {
        const current = this.require(body.id);
        if (name !== undefined && name !== current.name) this.assertNameFree(name, current.id);
        const content = body.content ?? current.content;
        const { families: _f, roles: _r, kinds: _k, ...bare } = current;
        const next: Preset = {
          ...bare,
          ...mergeContext(current, tags),
          name: name ?? current.name,
          description: description ?? current.description,
          content,
          rev: revOf(content),
          enabled: body.enabled ?? current.enabled,
          inline: body.inline ?? current.inline,
          auto_improve: body.auto_improve ?? current.auto_improve,
        };
        return (await this.write(current, next, "user")).preset;
      });
    return name === undefined ? change() : this.locks.run(NAME_LOCK, change);
  }

  /**
   * Delete a preset with its versions; its pending proposals end `failed` ("The preset was deleted.").
   *
   * The order is the proposals, then the versions, then the preset record, so a crash never leaves versions of a
   * preset that no longer exists. A crash part-way can leave the preset with its pending proposals already ended, or
   * without some of its versions; both are accepted (the preset is still there, and deleting it again finishes).
   * @param id - the preset.
   * @throws PresetError `unknown_preset`.
   */
  async remove(id: string): Promise<void> {
    await this.locks.run(id, async () => {
      this.require(id);
      const ended: string[] = [];
      let deleted = false;
      try {
        for (const proposal of this.proposals("pending")) {
          if (proposal.preset !== id) continue;
          await this.finish(
            proposal,
            { status: "failed", error: "The preset was deleted." },
            false,
          );
          ended.push(proposal.id);
        }
        for (const version of this.versionsOf(id))
          await this.tables.versions.delete(versionKey(id, version.seq));
        await this.tables.presets.delete(id);
        deleted = true;
      } finally {
        // Also after a failure part-way: the proposals ended so far are written.
        if (deleted || ended.length > 0)
          this.emit({ presets: deleted ? [id] : [], proposals: ended });
      }
      await this.prune();
    });
  }

  /**
   * Bring back a version as the user: the current name and content become a version (`restore`) and the version's
   * name and content become current. The version itself stays.
   * @param id - the preset.
   * @param seq - the version.
   * @returns the preset after the change. @throws PresetError `unknown_preset`, `unknown_version`, `name_taken`.
   */
  async restore(id: string, seq: number): Promise<Preset> {
    return this.locks.run(NAME_LOCK, () =>
      this.locks.run(id, async () => {
        const current = this.require(id);
        const version = this.version(id, seq);
        if (version.name !== current.name) this.assertNameFree(version.name, id);
        const next: Preset = {
          ...current,
          name: version.name,
          content: version.content,
          rev: revOf(version.content),
        };
        return (await this.write(current, next, "restore")).preset;
      }),
    );
  }

  /**
   * Add the built-in presets ({@link PRESET_TEMPLATES}) whose names no preset has, each as its template says
   * (inline or not, with its context tags), auto-improve off (the user switches it on per preset). A preset that
   * exists is never changed; its name is reported as skipped.
   * @returns the presets this call created and the names it skipped.
   */
  async ensureTemplates(): Promise<TemplatesResult> {
    return this.locks.run(NAME_LOCK, async () => {
      const created: Preset[] = [];
      const skipped: string[] = [];
      for (const template of PRESET_TEMPLATES) {
        if (this.list().some((preset) => nameKey(preset.name) === nameKey(template.name))) {
          skipped.push(template.name);
          continue;
        }
        created.push(
          await this.insert({
            name: template.name,
            description: template.description,
            content: template.content,
            enabled: true,
            inline: template.inline,
            auto_improve: false,
            ...mergeContext({}, template),
          }),
        );
      }
      return { created, skipped };
    });
  }

  // ---- an agent's proposals ----

  /**
   * An agent's change of one preset (`cs_preset_update`). Normally a pending proposal that the user decides; applied
   * at once only on the auto-improve path described in the module comment.
   * @param input - the call's arguments.
   * @param origin - the call's session and turn.
   * @returns what happened. @throws PresetError: `unknown_preset` for a missing or disabled preset; `invalid_params`
   *   for edits together with content, nothing to change, edits that do not match the content as it is now, a result
   *   that is empty or too long, a change that leaves the preset as it is, or a proposal past
   *   {@link PRESET_LIMITS.pendingProposals} waiting ones; `name_taken`. A refused call stores nothing.
   */
  async proposeUpdate(input: UpdateProposalInput, origin: CallOrigin): Promise<ProposeOutcome> {
    const note = cleanNote(input.note);
    if (input.edits !== undefined && input.content !== undefined)
      throw new PresetError(
        "invalid_params",
        "Give either edits or a whole new content, not both.",
      );
    if (
      input.edits === undefined &&
      input.content === undefined &&
      input.name === undefined &&
      input.description === undefined &&
      input.families === undefined &&
      input.roles === undefined &&
      input.kinds === undefined
    )
      throw new PresetError(
        "invalid_params",
        "Nothing to change: give edits, a new content, a new name, a new description or context tags.",
      );
    if (input.edits !== undefined) checkEdits(input.edits);
    if (input.content !== undefined) checkContent(input.content);
    const name = input.name === undefined ? undefined : cleanName(input.name);
    const description =
      input.description === undefined ? undefined : cleanDescription(input.description);
    const tags = cleanTags(input);
    const hasTags =
      input.families !== undefined || input.roles !== undefined || input.kinds !== undefined;
    const target = this.resolve(input.preset);
    return this.locks.run(target.id, async () => {
      // The preset as it is now, under its lock: an earlier call may have changed, disabled or deleted it.
      const preset = this.tables.presets.get(target.id);
      if (preset === undefined || !preset.enabled)
        throw new PresetError(
          "unknown_preset",
          `The preset "${target.name}" was deleted or switched off while this call waited.`,
        );
      let content = input.content ?? preset.content;
      if (input.edits !== undefined) {
        try {
          content = applyTextEdits(preset.content, input.edits);
        } catch (error) {
          if (!(error instanceof TextEditError)) throw error;
          throw new PresetError(
            "invalid_params",
            `${error.message} Read the preset with the skill tool (${PRESET_SKILL_PREFIX}${preset.id}) first.`,
          );
        }
      }
      checkContent(content, true);
      const newName = name !== undefined && name !== preset.name ? name : undefined;
      if (newName !== undefined) this.assertNameFree(newName, preset.id);
      const newDescription =
        description !== undefined && description !== preset.description ? description : undefined;
      const changesContent = content !== preset.content;
      // Only the tag fields that differ from the preset's now are proposed, each as its whole new list.
      const newTags: { families?: string[]; roles?: PresetRole[]; kinds?: PresetKind[] } = {};
      if (
        tags.families !== undefined &&
        !sameContext({ families: tags.families }, { families: preset.families })
      )
        newTags.families = tags.families;
      if (tags.roles !== undefined && !sameContext({ roles: tags.roles }, { roles: preset.roles }))
        newTags.roles = tags.roles;
      if (tags.kinds !== undefined && !sameContext({ kinds: tags.kinds }, { kinds: preset.kinds }))
        newTags.kinds = tags.kinds;
      const changesTags = Object.keys(newTags).length > 0;
      if (!changesContent && newName === undefined && newDescription === undefined && !changesTags)
        throw new PresetError(
          "invalid_params",
          "The change leaves the preset exactly as it is now; there is nothing to propose.",
        );
      // Auto-improve: exactly these conditions, never more (docs/archive/PLAN_2-3f.md "에이전트 도구").
      // A call that carries any tag argument is always a proposal, whether or not the tags differ.
      const editsOnly =
        input.edits !== undefined &&
        input.name === undefined &&
        input.description === undefined &&
        !hasTags;
      let reason: ProposeReason = "approval";
      if (preset.auto_improve && preset.enabled && editsOnly && changesContent) {
        if (origin.delegated) reason = "delegated";
        else if (origin.turn === null) reason = "no_turn";
        else if (preset.inline && content.length > PRESET_LIMITS.inlineAutoChars)
          reason = "inline_too_long";
        else {
          const slot = this.reserveAuto(origin, preset.id);
          if (slot === null) reason = "auto_used_up";
          else return this.applyAuto(preset, content, input.edits ?? [], note, origin, slot);
        }
      }
      const proposal: PresetProposal = {
        id: this.freshId(this.tables.proposals),
        action: "update",
        preset: preset.id,
        preset_name: preset.name,
        session: origin.session,
        turn: origin.turn,
        note,
        ...(changesContent
          ? input.edits !== undefined
            ? { edits: input.edits.map((edit) => ({ ...edit })) }
            : { content }
          : {}),
        ...(newName === undefined ? {} : { name: newName }),
        ...(newDescription === undefined ? {} : { description: newDescription }),
        ...newTags,
        base_rev: preset.rev,
        status: "pending",
        created_at: this.stamp(),
        told: false,
      };
      await this.storePending(proposal);
      return { kind: "proposed", proposal, reason };
    });
  }

  /**
   * An agent's new preset (`cs_preset_create`): always a pending proposal. The preset it makes when accepted is
   * enabled, with auto-improve off.
   * @param input - the call's arguments.
   * @param origin - the call's session and turn.
   * @returns the proposal. @throws PresetError `invalid_params` (also past
   *   {@link PRESET_LIMITS.pendingProposals} waiting proposals), `name_taken`.
   */
  async proposeCreate(input: CreateProposalInput, origin: CallOrigin): Promise<ProposeOutcome> {
    const note = cleanNote(input.note);
    const name = cleanName(input.name);
    const description = cleanDescription(input.description);
    checkContent(input.content);
    const tags = mergeContext({}, cleanTags(input));
    this.assertNameFree(name, null);
    this.assertRoom();
    const proposal: PresetProposal = {
      id: this.freshId(this.tables.proposals),
      action: "create",
      preset: null,
      preset_name: name,
      session: origin.session,
      turn: origin.turn,
      note,
      content: input.content,
      name,
      description,
      inline: input.inline ?? false,
      ...tags,
      base_rev: null,
      status: "pending",
      created_at: this.stamp(),
      told: false,
    };
    await this.storePending(proposal);
    return { kind: "proposed", proposal, reason: "approval" };
  }

  /**
   * Store a new pending proposal while fewer than {@link PRESET_LIMITS.pendingProposals} wait, counting the ones
   * whose write is under way.
   * @param proposal - the proposal.
   * @throws PresetError `invalid_params` when as many wait as allowed; nothing is stored then.
   */
  private async storePending(proposal: PresetProposal): Promise<void> {
    const limit = PRESET_LIMITS.pendingProposals;
    if (this.proposals("pending").length + this.pendingWrites >= limit)
      throw new PresetError(
        "invalid_params",
        `${String(limit)} preset proposals already wait for the user to accept or reject. Do not propose more ` +
          "preset changes until the user has decided some of them.",
      );
    this.pendingWrites += 1;
    try {
      await this.tables.proposals.put(proposal.id, proposal);
    } finally {
      this.pendingWrites -= 1;
    }
    this.emit({ presets: [], proposals: [proposal.id] });
  }

  // ---- decisions ----

  /**
   * Decide a proposal. Only the user decides. A rejection writes nothing but the decision. An acceptance applies the
   * proposal as it says now: `edits` to the content as it is at this moment (so the user's changes in between
   * survive), a whole `content` only while the preset's rev still equals `base_rev`; an accepted change leaves a
   * version (`agent`) that names the proposal. An acceptance that cannot apply ends the proposal `failed` with `error`
   * (a final state). The record an acceptance writes (the changed preset, or the created one) carries the proposal's
   * ID in `applied`, written together with the change; an acceptance that finds that receipt (an earlier acceptance
   * wrote the change, then failed before finishing the proposal) only finishes the proposal as `accepted`, with the
   * preset as it is now (for a create: the preset carrying the receipt, whatever its name is now).
   * @param id - the proposal.
   * @param decision - accept or reject.
   * @param actor - who decides.
   * @returns the proposal after the call and the preset it applied to. A proposal decided already is returned as it
   *   is. @throws PresetError `agent_not_allowed` for anyone but the user, `unknown_proposal`, `busy` while another
   *   decision of the proposal runs.
   */
  async decide(
    id: string,
    decision: "accept" | "reject",
    actor: PresetActor,
  ): Promise<DecideResult> {
    if (actor !== "user")
      throw new PresetError(
        "agent_not_allowed",
        "Only the user accepts or rejects a preset proposal, in the app.",
      );
    const found = this.proposal(id);
    if (found.status !== "pending") return this.decided(found);
    if (this.deciding.has(id))
      throw new PresetError("busy", `Proposal ${id} is being decided already.`);
    this.deciding.add(id);
    try {
      if (found.action === "create")
        return await this.locks.run(NAME_LOCK, () => this.decideCreate(id, decision));
      const target = found.preset ?? "";
      const run = (): Promise<DecideResult> =>
        this.locks.run(target, () => this.decideUpdate(id, decision));
      return await (found.name !== undefined && decision === "accept"
        ? this.locks.run(NAME_LOCK, run)
        : run());
    } finally {
      this.deciding.delete(id);
    }
  }

  /** The decision of an update proposal, under the preset's lock (and the name lock for a rename). */
  private async decideUpdate(id: string, decision: "accept" | "reject"): Promise<DecideResult> {
    const proposal = this.proposal(id);
    if (proposal.status !== "pending") return this.decided(proposal);
    const preset = proposal.preset === null ? undefined : this.tables.presets.get(proposal.preset);
    // The receipt: an earlier accept wrote the change but did not finish the proposal. Finish it, apply nothing.
    // A reject that comes now cannot take the change back, so it ends `accepted` too: the proposal says what is
    // true, and the user brings the earlier text back from the versions.
    if (preset?.applied?.includes(proposal.id) === true) {
      // The version that accept wrote, when it wrote one and it is not pruned yet; information only.
      const previous = this.versionsOf(preset.id)
        .filter((version) => version.proposal === proposal.id)
        .reduce((max, version) => Math.max(max, version.seq), 0);
      const finished = await this.finishOne(proposal, {
        status: "accepted",
        result_rev: preset.rev,
        ...(previous === 0 ? {} : { previous_version: previous }),
      });
      return { proposal: finished.proposal, preset };
    }
    if (decision === "reject") return this.finishOne(proposal, { status: "rejected" });
    if (preset === undefined)
      return this.finishOne(proposal, { status: "failed", error: "The preset was deleted." });
    let content = preset.content;
    if (proposal.edits !== undefined) {
      try {
        content = applyTextEdits(preset.content, proposal.edits);
      } catch (error) {
        if (!(error instanceof TextEditError)) throw error;
        return this.finishOne(proposal, {
          status: "failed",
          error: `The edits no longer match the preset as it is now (${error.message})`,
        });
      }
    } else if (proposal.content !== undefined) {
      if (preset.rev !== proposal.base_rev) {
        return this.finishOne(proposal, {
          status: "failed",
          error:
            "The preset changed after the proposal was made, so its whole new content was not applied.",
        });
      }
      content = proposal.content;
    }
    try {
      checkContent(content, true);
      if (proposal.name !== undefined && proposal.name !== preset.name)
        this.assertNameFree(proposal.name, preset.id);
    } catch (error) {
      if (!(error instanceof PresetError)) throw error;
      return this.finishOne(proposal, { status: "failed", error: error.message });
    }
    const { families: _f, roles: _r, kinds: _k, ...bare } = preset;
    const next: Preset = {
      ...bare,
      ...mergeContext(preset, proposal),
      name: proposal.name ?? preset.name,
      description: proposal.description ?? preset.description,
      content,
      rev: revOf(content),
    };
    const written = await this.write(preset, next, "agent", proposal.id);
    const finished = await this.finishOne(proposal, {
      status: "accepted",
      result_rev: written.preset.rev,
      ...(written.previous === null ? {} : { previous_version: written.previous }),
    });
    return { proposal: finished.proposal, preset: written.preset };
  }

  /** The decision of a create proposal, under the name lock. */
  private async decideCreate(id: string, decision: "accept" | "reject"): Promise<DecideResult> {
    const proposal = this.proposal(id);
    if (proposal.status !== "pending") return this.decided(proposal);
    // The receipt: an earlier accept made the preset (whatever it is named now) but did not finish the proposal.
    // A reject that comes now ends `accepted` too: the preset exists, and the user deletes it if it is not wanted.
    const made = this.list().find((preset) => preset.applied?.includes(proposal.id) === true);
    if (made !== undefined) {
      const finished = await this.finishOne(proposal, {
        status: "accepted",
        result_rev: made.rev,
        created_preset: made.id,
      });
      return { proposal: finished.proposal, preset: made };
    }
    if (decision === "reject") return this.finishOne(proposal, { status: "rejected" });
    let preset: Preset;
    try {
      preset = await this.insert({
        name: proposal.name ?? proposal.preset_name,
        description: proposal.description ?? "",
        content: proposal.content ?? "",
        enabled: true,
        inline: proposal.inline ?? false,
        auto_improve: false,
        ...mergeContext({}, proposal),
        applied: [proposal.id],
      });
    } catch (error) {
      if (!(error instanceof PresetError)) throw error;
      return this.finishOne(proposal, { status: "failed", error: error.message });
    }
    const finished = await this.finishOne(proposal, {
      status: "accepted",
      result_rev: preset.rev,
      created_preset: preset.id,
    });
    return { proposal: finished.proposal, preset };
  }

  /** A decided proposal as `decide` returns it: with its preset while it applied and still exists. */
  private decided(proposal: PresetProposal): DecideResult {
    const id = proposal.created_preset ?? proposal.preset;
    const applied = proposal.status === "accepted" || proposal.status === "auto";
    return {
      proposal,
      preset: applied && id !== null ? (this.tables.presets.get(id) ?? null) : null,
    };
  }

  /** End one proposal, drop the oldest decided proposals past the limit, and tell the listeners. */
  private async finishOne(
    proposal: PresetProposal,
    fields: Partial<PresetProposal>,
  ): Promise<DecideResult> {
    const stored = await this.finish(proposal, fields, false);
    await this.prune();
    // A change of the preset itself was told by the write that made it.
    this.emit({ presets: [], proposals: [stored.id] });
    return this.decided(stored);
  }

  /** Write a proposal's decision. */
  private async finish(
    proposal: PresetProposal,
    fields: Partial<PresetProposal>,
    told: boolean,
  ): Promise<PresetProposal> {
    const stored: PresetProposal = { ...proposal, ...fields, decided_at: this.stamp(), told };
    await this.tables.proposals.put(stored.id, stored);
    return stored;
  }

  // ---- auto-improve ----

  /**
   * Take one automatic change of a preset in the call's turn.
   * @returns how many the turn has used with this one and a function that gives it back; null when none is left.
   */
  private reserveAuto(
    origin: CallOrigin,
    preset: string,
  ): { used: number; release: () => void } | null {
    const key = `${origin.session ?? ""}\u0000${origin.turn ?? ""}\u0000${preset}`;
    const used = this.autoUsed.get(key) ?? 0;
    if (used >= PRESET_LIMITS.autoPerTurn) return null;
    // Re-inserting makes the key the newest; past the memory the oldest counters are forgotten.
    this.autoUsed.delete(key);
    this.autoUsed.set(key, used + 1);
    for (const oldest of this.autoUsed.keys()) {
      if (this.autoUsed.size <= this.turnMemory) break;
      this.autoUsed.delete(oldest);
    }
    let released = false;
    return {
      used: used + 1,
      release: () => {
        if (released) return;
        released = true;
        const count = this.autoUsed.get(key);
        if (count === undefined) return;
        if (count <= 1) this.autoUsed.delete(key);
        else this.autoUsed.set(key, count - 1);
      },
    };
  }

  /** Apply edits under auto-improve: a version (`auto`), the preset, and a proposal record with `status: "auto"`. */
  private async applyAuto(
    preset: Preset,
    content: string,
    edits: readonly PresetEdit[],
    note: string,
    origin: CallOrigin,
    slot: { used: number; release: () => void },
  ): Promise<ProposeOutcome> {
    let written: { preset: Preset; previous: number | null };
    try {
      written = await this.write(preset, { ...preset, content, rev: revOf(content) }, "auto");
    } catch (error) {
      slot.release();
      throw error;
    }
    // The change is applied from here on: nothing below may turn the result into an error, or the agent would retry
    // the call and apply its edits twice.
    const stamp = this.stamp();
    const proposal: PresetProposal = {
      id: this.freshId(this.tables.proposals),
      action: "update",
      preset: preset.id,
      preset_name: preset.name,
      session: origin.session,
      turn: origin.turn,
      note,
      edits: edits.map((edit) => ({ ...edit })),
      base_rev: preset.rev,
      status: "auto",
      result_rev: written.preset.rev,
      ...(written.previous === null ? {} : { previous_version: written.previous }),
      created_at: stamp,
      decided_at: stamp,
      // The tool result tells the agent; no later message repeats it.
      told: true,
    };
    try {
      await this.tables.proposals.put(proposal.id, proposal);
      this.emit({ presets: [], proposals: [proposal.id] });
    } catch (error) {
      // Only the record of the change is missing; the preset and its version are written.
      this.onWriteError(error);
    }
    await this.prune();
    return {
      kind: "applied",
      proposal,
      preset: written.preset,
      left: PRESET_LIMITS.autoPerTurn - slot.used,
    };
  }

  // ---- internals ----

  /**
   * Store a preset's change: a version of the replaced name and content first when either really changes, then the
   * preset, then drop the versions past the limit. Nothing is written when no field changes and no proposal is given.
   *
   * The record's receipts (`applied`) are taken from `current`, never from `next`: those of proposals that no longer
   * wait are dropped, and an accepted proposal's ID is added, so the record that carries its change also carries its
   * receipt (written even when no field changes).
   * @param proposal - the proposal an accept applies: its receipt, and the marker on the version.
   * @returns the preset as stored and the version that holds the replaced text (null when none was written).
   */
  private async write(
    current: Preset,
    next: Preset,
    source: PresetVersionSource,
    proposal?: string,
  ): Promise<{ preset: Preset; previous: number | null }> {
    const textChanged = current.name !== next.name || current.content !== next.content;
    const changed =
      textChanged ||
      current.description !== next.description ||
      current.enabled !== next.enabled ||
      current.inline !== next.inline ||
      current.auto_improve !== next.auto_improve ||
      !sameContext(current, next);
    if (!changed && proposal === undefined) return { preset: current, previous: null };
    const previous = textChanged ? await this.addVersion(current, source, proposal) : null;
    const receipts = (current.applied ?? []).filter(
      (id) => id !== proposal && this.tables.proposals.get(id)?.status === "pending",
    );
    if (proposal !== undefined) receipts.push(proposal);
    const stored: Preset = withReceipts({ ...next, updated_at: this.stamp() }, receipts);
    await this.tables.presets.put(stored.id, stored);
    this.emit({ presets: [stored.id], proposals: [] });
    if (previous !== null) await this.pruneVersions(stored.id);
    return { preset: stored, previous };
  }

  /** Store the name and content of `preset` as its next version. @returns its `seq`. */
  private async addVersion(
    preset: Preset,
    source: PresetVersionSource,
    proposal: string | undefined,
  ): Promise<number> {
    const seq =
      this.versionsOf(preset.id).reduce((max, version) => Math.max(max, version.seq), 0) + 1;
    const version: PresetVersion = {
      preset: preset.id,
      seq,
      name: preset.name,
      content: preset.content,
      source,
      ...(proposal === undefined ? {} : { proposal }),
      created_at: this.stamp(),
    };
    await this.tables.versions.put(versionKey(preset.id, seq), version);
    return seq;
  }

  /**
   * Drop the oldest versions of a preset past {@link PRESET_LIMITS.versions}, keeping the one
   * {@link userTextVersion} names whatever its age (so the limit holds counting it). Housekeeping: a failure is told
   * to `onWriteError`, never thrown, because the change it follows is written already.
   * @param id - the preset.
   */
  private async pruneVersions(id: string): Promise<void> {
    try {
      const versions = this.versionsOf(id).toSorted((a, b) => a.seq - b.seq);
      let excess = versions.length - PRESET_LIMITS.versions;
      const kept = userTextVersion(versions);
      for (const version of versions) {
        if (excess <= 0) break;
        if (version.seq === kept) continue;
        await this.tables.versions.delete(versionKey(id, version.seq));
        excess -= 1;
      }
    } catch (error) {
      this.onWriteError(error);
    }
  }

  /** Create a preset; the caller holds the name lock. @throws PresetError `name_taken`, `invalid_params`. */
  private async insert(
    fields: Omit<Preset, "id" | "rev" | "created_at" | "updated_at">,
  ): Promise<Preset> {
    this.assertNameFree(fields.name, null);
    this.assertRoom();
    checkContent(fields.content);
    const stamp = this.stamp();
    const preset: Preset = {
      id: this.freshId(this.tables.presets),
      ...fields,
      rev: revOf(fields.content),
      created_at: stamp,
      updated_at: stamp,
    };
    await this.tables.presets.put(preset.id, preset);
    this.emit({ presets: [preset.id], proposals: [] });
    return preset;
  }

  /** @throws PresetError `name_taken` when a preset other than `self` has the name. */
  private assertNameFree(name: string, self: string | null): void {
    const key = nameKey(name);
    const other = this.list().find((preset) => preset.id !== self && nameKey(preset.name) === key);
    if (other !== undefined)
      throw new PresetError(
        "name_taken",
        `Another preset is already named "${other.name}"; choose another name.`,
      );
  }

  /** @throws PresetError `invalid_params` when there are as many presets as allowed. */
  private assertRoom(): void {
    if (this.list().length >= PRESET_LIMITS.presets)
      throw new PresetError(
        "invalid_params",
        `There are ${String(PRESET_LIMITS.presets)} presets already, the most there may be.`,
      );
  }

  /**
   * Drop the oldest decided proposals past {@link PRESET_LIMITS.decidedProposals}; pending ones always stay.
   * Housekeeping: a failure is told to `onWriteError`, never thrown.
   */
  private async prune(): Promise<void> {
    try {
      const decided = [...this.tables.proposals.entries()]
        .map(([, proposal]) => proposal)
        .filter((proposal) => proposal.status !== "pending")
        .toSorted((a, b) =>
          (a.decided_at ?? a.created_at).localeCompare(b.decided_at ?? b.created_at),
        );
      const excess = decided.length - PRESET_LIMITS.decidedProposals;
      for (const proposal of decided.slice(0, Math.max(0, excess)))
        await this.tables.proposals.delete(proposal.id);
    } catch (error) {
      this.onWriteError(error);
    }
  }

  /** @returns the versions of one preset, in no order. */
  private versionsOf(id: string): PresetVersion[] {
    return [...this.tables.versions.entries()]
      .map(([, version]) => version)
      .filter((version) => version.preset === id);
  }

  /** @returns an ID that `table` does not hold. */
  private freshId(table: StoreTable<unknown>): string {
    for (;;) {
      const id = this.newId();
      if (table.get(id) === undefined) return id;
    }
  }

  /** @returns the current time as an ISO string. */
  private stamp(): string {
    return this.now().toISOString();
  }

  /** Tell every listener; a listener's failure is reported, never thrown into the write. */
  private emit(change: PresetChange): void {
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch (error) {
        this.onListenerError(error);
      }
    }
  }
}
