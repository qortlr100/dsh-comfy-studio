// Pure functions from what the preset routes answer to what the view and the chat cards draw:
// the list rows, the proposals with what they would change, the editor's draft and its checks,
// and what a chat's tool call or turn shows of its proposals. No React, no network.

import { PRESET_CONTEXT_LIMITS, PRESET_LIMITS } from "@cs/preset/types";
import type { Preset, PresetInfo, PresetProposal, PresetUpdateBody } from "@cs/preset/types";
import type { PresetRow, ProposalChange, ProposalView, TagChange } from "./contract.ts";
import type { PresetToolMeta } from "./guards.ts";

/** Decided proposals the view lists under the pending ones. */
export const HISTORY_LIMIT = 20;

/** A text longer than this many characters, or lines, is drawn folded. */
export const FOLD_CHARS = 600;
export const FOLD_LINES = 12;

/**
 * @param proposals - every proposal.
 * @returns preset id → how many of its proposals wait.
 */
export function pendingByPreset(proposals: readonly PresetProposal[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const proposal of proposals) {
    if (proposal.status !== "pending" || proposal.preset === null) continue;
    counts.set(proposal.preset, (counts.get(proposal.preset) ?? 0) + 1);
  }
  return counts;
}

/**
 * @param proposals - every proposal.
 * @returns how many wait for the user.
 */
export function pendingCount(proposals: readonly PresetProposal[]): number {
  return proposals.filter((proposal) => proposal.status === "pending").length;
}

/**
 * @param presets - the list, as the route answers it.
 * @param proposals - every proposal.
 * @returns the rows of the list, in the route's order.
 */
export function presetRows(
  presets: readonly PresetInfo[],
  proposals: readonly PresetProposal[],
): PresetRow[] {
  const pending = pendingByPreset(proposals);
  return presets.map((preset) => ({
    id: preset.id,
    name: preset.name,
    description: preset.description,
    enabled: preset.enabled,
    inline: preset.inline,
    autoImprove: preset.auto_improve,
    families: preset.families ?? [],
    roles: preset.roles ?? [],
    kinds: preset.kinds ?? [],
    chars: preset.chars,
    pending: pending.get(preset.id) ?? 0,
    updatedAt: preset.updated_at,
  }));
}

/** The tag fields, in the order they are drawn. */
const TAG_FIELDS = ["families", "roles", "kinds"] as const;

/**
 * @param proposal - a proposal.
 * @param current - the preset it changes as the list has it now; given only for a pending update, so a decided
 *   proposal does not show a "before" that is no longer the one it replaced.
 * @returns the tag fields it sets, each with its list before when known.
 */
function tagChangesOf(proposal: PresetProposal, current: PresetInfo | undefined): TagChange[] {
  const changes: TagChange[] = [];
  for (const field of TAG_FIELDS) {
    const after = proposal[field];
    if (after === undefined) continue;
    if (proposal.action === "create" && after.length === 0) continue;
    changes.push({
      field,
      before: proposal.action === "update" && current !== undefined ? (current[field] ?? []) : null,
      after,
    });
  }
  return changes;
}

/**
 * @param proposal - a proposal.
 * @param current - the preset it changes as the list has it now, for a pending update; else undefined.
 * @returns what it would change (or changed).
 */
export function changeOf(proposal: PresetProposal, current?: PresetInfo): ProposalChange {
  return {
    edits: proposal.edits !== undefined && proposal.edits.length > 0 ? proposal.edits : null,
    content: proposal.content ?? null,
    name: proposal.name ?? null,
    description: proposal.description ?? null,
    inline: proposal.action === "create" ? (proposal.inline ?? false) : null,
    tags: tagChangesOf(proposal, current),
  };
}

/**
 * @param proposal - a proposal.
 * @param presets - the list, for the preset's name as it is now.
 * @returns the proposal as the view and the cards draw it.
 */
export function proposalView(
  proposal: PresetProposal,
  presets: readonly PresetInfo[],
): ProposalView {
  const presetId = proposal.preset ?? proposal.created_preset ?? null;
  const current = presetId === null ? undefined : presets.find((preset) => preset.id === presetId);
  return {
    id: proposal.id,
    action: proposal.action,
    presetId,
    presetName: current?.name ?? proposal.preset_name,
    note: proposal.note,
    status: proposal.status,
    error: proposal.status === "failed" ? (proposal.error ?? null) : null,
    change: changeOf(proposal, proposal.status === "pending" ? current : undefined),
    session: proposal.session,
    turn: proposal.turn,
    createdAt: proposal.created_at,
    decidedAt: proposal.decided_at ?? null,
  };
}

/**
 * @param proposals - every proposal, newest first.
 * @param presets - the list.
 * @param presetId - only this preset's proposals; null for all.
 * @returns the pending proposals (newest first) and the latest decided ones.
 */
export function proposalSections(
  proposals: readonly PresetProposal[],
  presets: readonly PresetInfo[],
  presetId: string | null = null,
): { pending: ProposalView[]; decided: ProposalView[] } {
  const mine =
    presetId === null
      ? proposals
      : proposals.filter(
          (proposal) => proposal.preset === presetId || proposal.created_preset === presetId,
        );
  const pending = mine.filter((proposal) => proposal.status === "pending");
  const decided = mine
    .filter((proposal) => proposal.status !== "pending")
    .toSorted((a, b) => (b.decided_at ?? b.created_at).localeCompare(a.decided_at ?? a.created_at))
    .slice(0, HISTORY_LIMIT);
  return {
    pending: pending.map((proposal) => proposalView(proposal, presets)),
    decided: decided.map((proposal) => proposalView(proposal, presets)),
  };
}

/**
 * @param text - a text.
 * @returns whether it is drawn folded at first.
 */
export function isLong(text: string): boolean {
  if (text.length > FOLD_CHARS) return true;
  let lines = 1;
  for (const char of text) {
    if (char === "\n") lines += 1;
    if (lines > FOLD_LINES) return true;
  }
  return false;
}

/**
 * @param text - a long text.
 * @returns its start, for the folded view: the first lines, at most {@link FOLD_CHARS} characters.
 */
export function foldedText(text: string): string {
  const lines = text.split("\n").slice(0, FOLD_LINES).join("\n");
  return lines.length > FOLD_CHARS ? lines.slice(0, FOLD_CHARS) : lines;
}

// The editor.

/** What the editor holds while the user types. */
export interface PresetDraft {
  readonly name: string;
  readonly description: string;
  readonly content: string;
  readonly enabled: boolean;
  readonly inline: boolean;
  readonly autoImprove: boolean;
  /** The context tags the user picked; empty for none. */
  readonly families: readonly string[];
  readonly roles: readonly string[];
  readonly kinds: readonly string[];
}

/**
 * @param a - a list of tags.
 * @param b - a list of tags.
 * @returns whether both hold the same values, whatever their order.
 */
export function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

/**
 * @param list - the tags picked.
 * @param value - one tag.
 * @returns the list with the tag taken out when it was in, else with it added at the end.
 */
export function toggleTag(list: readonly string[], value: string): string[] {
  return list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];
}

/** The draft of a new preset: empty, switched on, read on demand, no automatic changes. */
export const NEW_DRAFT: PresetDraft = {
  name: "",
  description: "",
  content: "",
  enabled: true,
  inline: false,
  autoImprove: false,
  families: [],
  roles: [],
  kinds: [],
};

/**
 * @param preset - a preset with its content.
 * @returns the draft that holds it unchanged.
 */
export function draftOf(preset: Preset): PresetDraft {
  return {
    name: preset.name,
    description: preset.description,
    content: preset.content,
    enabled: preset.enabled,
    inline: preset.inline,
    autoImprove: preset.auto_improve,
    families: preset.families ?? [],
    roles: preset.roles ?? [],
    kinds: preset.kinds ?? [],
  };
}

/**
 * The draft after a save of ours: a field that still holds what was sent takes the stored value,
 * a field the user changed while the save was out keeps what they typed.
 * @param sent - the draft as it was when the save was sent.
 * @param now - the draft as it is when the answer arrives.
 * @param saved - the preset the save left.
 * @returns the draft to go on with.
 */
export function draftAfterSave(sent: PresetDraft, now: PresetDraft, saved: Preset): PresetDraft {
  const stored = draftOf(saved);
  return {
    name: now.name === sent.name ? stored.name : now.name,
    description: now.description === sent.description ? stored.description : now.description,
    content: now.content === sent.content ? stored.content : now.content,
    enabled: now.enabled === sent.enabled ? stored.enabled : now.enabled,
    inline: now.inline === sent.inline ? stored.inline : now.inline,
    autoImprove: now.autoImprove === sent.autoImprove ? stored.autoImprove : now.autoImprove,
    families: sameTags(now.families, sent.families) ? stored.families : now.families,
    roles: sameTags(now.roles, sent.roles) ? stored.roles : now.roles,
    kinds: sameTags(now.kinds, sent.kinds) ? stored.kinds : now.kinds,
  };
}

/** The fields an update may send, without the id. */
export type PresetChanges = Omit<PresetUpdateBody, "id">;

/**
 * @param base - the preset as it was loaded.
 * @param draft - the editor's draft.
 * @returns the fields the draft changes, and only those. Name and description compare trimmed
 *   (the route trims them); the content compares exactly (the route keeps it as given).
 */
export function draftChanges(base: Preset, draft: PresetDraft): PresetChanges {
  const changes: { -readonly [K in keyof PresetChanges]: PresetChanges[K] } = {};
  if (draft.name.trim() !== base.name) changes.name = draft.name.trim();
  if (draft.description.trim() !== base.description) changes.description = draft.description.trim();
  if (draft.content !== base.content) changes.content = draft.content;
  if (draft.enabled !== base.enabled) changes.enabled = draft.enabled;
  if (draft.inline !== base.inline) changes.inline = draft.inline;
  if (draft.autoImprove !== base.auto_improve) changes.auto_improve = draft.autoImprove;
  // A field sends its whole list; an empty one removes the tag.
  if (!sameTags(draft.families, base.families ?? [])) changes.families = [...draft.families];
  if (!sameTags(draft.roles, base.roles ?? [])) changes.roles = [...draft.roles];
  if (!sameTags(draft.kinds, base.kinds ?? [])) changes.kinds = [...draft.kinds];
  return changes;
}

/** The editor's state: the preset as last read, the draft, and whether the stored one moved under a touched draft. */
export interface EditState {
  /** The stored preset as last read; null for a new preset or before the first read. */
  readonly base: Preset | null;
  readonly draft: PresetDraft;
  /** The stored preset changed while the draft held changes of the user's. */
  readonly stale: boolean;
}

/** The state of a new preset. */
export const NEW_EDIT: EditState = { base: null, draft: NEW_DRAFT, stale: false };

/**
 * Take in a preset just read. A draft the user has not touched follows it; a touched draft stays
 * as it is, and is marked stale when the stored preset differs from the one it was made against.
 * @param state - the editor's state.
 * @param stored - the preset as read now.
 * @returns the next state.
 */
export function absorbStored(state: EditState, stored: Preset): EditState {
  const before = state.base;
  const touched = before !== null && Object.keys(draftChanges(before, state.draft)).length > 0;
  if (!touched) return { base: stored, draft: draftOf(stored), stale: false };
  const moved = Object.keys(draftChanges(before, draftOf(stored))).length > 0;
  return { base: stored, draft: state.draft, stale: state.stale || moved };
}

/** Why a field of the draft cannot be saved. */
export type DraftProblem = "required" | "tooLong" | "oneLine" | "tooMany";

/** The problems of a draft, by field; a field without one is absent. */
export interface DraftProblems {
  readonly name?: DraftProblem;
  readonly description?: DraftProblem;
  readonly content?: DraftProblem;
  readonly families?: DraftProblem;
}

/** @returns whether the text holds a line break or another control character. */
function breaksLine(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 32 || code === 127 || code === 0x85 || code === 0x2028 || code === 0x2029)
      return true;
  }
  return false;
}

/**
 * The route's checks, run before a save so the field can say so at once.
 * @param draft - the editor's draft.
 * @returns the problems; empty when it can be saved.
 */
export function draftProblems(draft: PresetDraft): DraftProblems {
  const problems: { -readonly [K in keyof DraftProblems]: DraftProblems[K] } = {};
  const name = draft.name.trim();
  if (name === "") problems.name = "required";
  else if (breaksLine(name)) problems.name = "oneLine";
  else if (name.length > PRESET_LIMITS.nameChars) problems.name = "tooLong";
  const description = draft.description.trim();
  if (breaksLine(description)) problems.description = "oneLine";
  else if (description.length > PRESET_LIMITS.descriptionChars) problems.description = "tooLong";
  if (draft.content.trim() === "") problems.content = "required";
  else if (draft.content.length > PRESET_LIMITS.contentChars) problems.content = "tooLong";
  if (draft.families.length > PRESET_CONTEXT_LIMITS.perField) problems.families = "tooMany";
  return problems;
}

// The chat.

/** What a settled preset tool call draws. */
export type ToolRow =
  /** The card of the proposal the call stored. */
  | { readonly kind: "card"; readonly proposal: PresetProposal }
  /** The call names a proposal the store has not shown yet; a read is under way. */
  | { readonly kind: "finding" }
  /**
   * A row of the result text: the call stored nothing it names (`meta` null: refused, or a
   * result of another shape), or the proposal it names is gone after a read (`meta` set).
   */
  | { readonly kind: "plain"; readonly meta: PresetToolMeta | null };

/**
 * The card is found only by the proposal id the result names in its meta; nothing is matched by
 * likeness (note, time), so an approval card is never put on a proposal another call stored.
 * @param meta - the result's meta, read by `readPresetMeta`; null when it has no such meta.
 * @param proposals - every proposal as the store holds it; null before its first read.
 * @param read - whether a read asked for after the result arrived has landed.
 * @returns what the call draws.
 */
export function toolRowOf(
  meta: PresetToolMeta | null,
  proposals: readonly PresetProposal[] | null,
  read: boolean,
): ToolRow {
  if (meta === null) return { kind: "plain", meta: null };
  const proposal = proposals?.find((entry) => entry.id === meta.proposal);
  if (proposal !== undefined) return { kind: "card", proposal };
  return read ? { kind: "plain", meta } : { kind: "finding" };
}

/**
 * @param proposals - every proposal, newest first.
 * @param session - a chat session.
 * @param turn - a turn number of that session.
 * @returns the proposals the session's agent made in that turn, oldest first.
 */
export function proposalsOfTurn(
  proposals: readonly PresetProposal[],
  session: string,
  turn: number,
): PresetProposal[] {
  const key = String(turn);
  return proposals
    .filter((proposal) => proposal.session === session && proposal.turn === key)
    .toSorted((a, b) => a.created_at.localeCompare(b.created_at));
}
