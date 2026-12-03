// Types only: what the preset view's modules share. The store (store.ts) keeps the presets and
// the proposals the routes answer, the model (model.ts) turns them into these shapes, the actions
// (actions.ts) change them through the preset routes, and the React components draw the shapes
// and call the actions. Presets are global (the dsh home's store), not project records: nothing
// of them is in the project state, and the event stream does not report their changes.
// Spec: docs/archive/PLAN_3-6.md "프리셋 — `@cs/ui-preset`".

import type {
  Preset,
  PresetCreateBody,
  PresetEdit,
  PresetFamilyChoice,
  PresetInfo,
  PresetProposal,
  PresetProposalStatus,
  PresetUpdateBody,
  PresetVersion,
  PresetVersionInfo,
} from "@cs/preset/types";
import type { Observable } from "@cs/ui-shell/service";
import type { TemplatesRead } from "./guards.ts";

/** What the store holds. One object per change. */
export interface PresetSnapshot {
  /** Every preset, oldest first, as the last good read answered; null before the first. */
  readonly presets: readonly PresetInfo[] | null;
  /** Every proposal, newest first, as the last good read answered; null before the first. */
  readonly proposals: readonly PresetProposal[] | null;
  /** The model families the editor offers as tags; empty until the first read, and with an older host. */
  readonly familyChoices: readonly PresetFamilyChoice[];
  /**
   * `idle`: nothing read yet. `loading`: the first read is under way. `ready`: the lists are the
   * last read. `failed`: the last read failed; the lists keep the last good ones.
   */
  readonly phase: "idle" | "loading" | "ready" | "failed";
  /** Why the last read failed; null otherwise. */
  readonly error: string | null;
  /** Grows with every read that lands, good or failed. */
  readonly revision: number;
}

/** The store: an observable snapshot and the call that reads the routes again. */
export interface PresetStore extends Observable<PresetSnapshot> {
  /**
   * Read the list and the proposals again. Calls in the same tick share one read. Never
   * rejects; the promise settles when that read has landed (or was dropped as late).
   */
  refresh(this: void): Promise<void>;
  /** Whether a component listens now. */
  watched(this: void): boolean;
}

/** One preset in the list. */
export interface PresetRow {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly inline: boolean;
  readonly autoImprove: boolean;
  /** The context tags; empty for none. */
  readonly families: readonly string[];
  readonly roles: readonly string[];
  readonly kinds: readonly string[];
  /** Characters of the content. */
  readonly chars: number;
  /** The agent's proposals for it that wait for the user. */
  readonly pending: number;
  readonly updatedAt: string;
}

/** One context tag field a proposal changes: the whole new list, and the list before when it is known. */
export interface TagChange {
  readonly field: "families" | "roles" | "kinds";
  /** The preset's list now, for a pending update of a preset that exists; null otherwise (a create, or decided). */
  readonly before: readonly string[] | null;
  /** The new list; empty removes the tag. */
  readonly after: readonly string[];
}

/** What a proposal would change, ready to draw. Every part is null when the proposal leaves it as it is. */
export interface ProposalChange {
  /** Partial edits of the content, in order. */
  readonly edits: readonly PresetEdit[] | null;
  /** A whole new content (an update), or the content of a new preset (a create). */
  readonly content: string | null;
  readonly name: string | null;
  /** A new description; an empty one clears it. */
  readonly description: string | null;
  /** For a create: whether the new preset is always loaded. */
  readonly inline: boolean | null;
  /** The context tag fields it changes, in the order families, roles, kinds. */
  readonly tags: readonly TagChange[];
}

/** One proposal as the view and the chat cards draw it. */
export interface ProposalView {
  readonly id: string;
  readonly action: "create" | "update";
  /** The preset an update changes (or an accepted create made); null otherwise. */
  readonly presetId: string | null;
  /** The preset's name now when it still exists, else the name the proposal recorded. */
  readonly presetName: string;
  readonly note: string;
  readonly status: PresetProposalStatus;
  /** Why a `failed` proposal could not be applied; null otherwise. */
  readonly error: string | null;
  readonly change: ProposalChange;
  readonly session: string | null;
  readonly turn: string | null;
  readonly createdAt: string;
  readonly decidedAt: string | null;
}

/** What a write of the editor answered. */
export type PresetWrite =
  | { readonly ok: true; readonly preset: Preset }
  /** `nameTaken`: refused because another preset has the name (not reported to the toast). */
  | { readonly ok: false; readonly nameTaken: boolean };

/**
 * What the React components may do. Nothing rejects: a failure ends up in the shell's toast
 * (`csShell.reportFailure`) and the promise resolves with null or false. Every write reads the
 * list and the proposals again before it resolves.
 */
export interface PresetActions {
  /**
   * Read the list and the proposals again (the store's `refresh`). Never rejects; settles when
   * the read has landed.
   */
  refresh(this: void): Promise<void>;
  /** `GET /api/cs/preset?id=`: one preset with its content. */
  loadPreset(this: void, id: string): Promise<Preset | null>;
  /** `GET /api/cs/preset/versions?id=`: its versions, newest first. */
  loadVersions(this: void, id: string): Promise<readonly PresetVersionInfo[] | null>;
  /** `GET /api/cs/preset/versions?id=&seq=`: one version with its content. */
  loadVersion(this: void, id: string, seq: number): Promise<PresetVersion | null>;
  /** `POST /api/cs/preset`. */
  create(this: void, body: PresetCreateBody): Promise<PresetWrite>;
  /** `POST /api/cs/preset/update` with the changed fields only. */
  update(this: void, body: PresetUpdateBody): Promise<PresetWrite>;
  /** `POST /api/cs/preset/delete`; its pending proposals end. */
  remove(this: void, id: string): Promise<boolean>;
  /** `POST /api/cs/preset/restore`: bring a version's text back. */
  restore(this: void, id: string, seq: number): Promise<Preset | null>;
  /** `POST /api/cs/preset/templates`: add the missing built-in presets; the names made and skipped. */
  addTemplates(this: void): Promise<TemplatesRead | null>;
  /**
   * `POST /api/cs/preset/proposal/decide`. A second call for a proposal whose decision is on its
   * way sends nothing and resolves false.
   */
  decide(this: void, proposal: string, decision: "accept" | "reject"): Promise<boolean>;
}

/** What the registrations hand the React components. Built once in `apply`. */
export interface PresetInjected {
  actions: PresetActions;
  /** Reach a component as `usePresets`, taking a selector. */
  hooks: {
    presets: Observable<PresetSnapshot>;
  };
}
