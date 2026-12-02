// Types only: what the character view's modules share. The model (model.ts) turns the project
// state into these shapes, the actions (actions.ts) change the project, and the React
// components draw the shapes and call the actions. Spec: docs/archive/PLAN_3-6.md "캐릭터".

import type { CharTagField, CharTextField } from "@cs/character/types";
import type { MediaKind } from "@cs/ui-kit";
import type { Observable, ProjectFeed } from "@cs/ui-shell/service";

/** An asset as the view draws it: a tile and a name. */
export interface AssetView {
  readonly id: string;
  readonly name: string;
  readonly kind: MediaKind;
  /** What the tile shows: the preview, or the image itself for an image without one; null for none. */
  readonly thumbUrl: string | null;
  readonly durationSec: number | null;
}

/** One row of the list column. */
export interface CharacterRow {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly portrait: AssetView | null;
  /** An agent's `char.update` proposal for this character waits for the user. */
  readonly proposal: boolean;
}

/** One reference image of a character, with its file when the state lists it. */
export interface ReferenceView {
  readonly asset: string;
  /** Null when the state does not list the file (it was removed from the store). */
  readonly view: AssetView | null;
  readonly note: string;
  readonly role: string;
}

/** The references of one role. */
export interface RoleGroup {
  readonly key: string;
  readonly label: string;
  /** False for a role the project's list no longer has; its references come after the known roles. */
  readonly known: boolean;
  readonly references: readonly ReferenceView[];
}

/** The text fields of a profile as the form edits them, with the name and the two tag lists. */
export interface ProfileDraft {
  name: string;
  summary: string;
  appearance: string;
  personality: string;
  background: string;
  speech_style: string;
  voice_hint: string;
  restrictions: string;
  notes: string;
  prompt_tags: string[];
  negative_tags: string[];
}

/** A field of the form. */
export type ProfileField = "name" | CharTextField | CharTagField;

/** The fields a save sends: only the ones that changed. */
export type ProfileChanges = Partial<Record<ProfileField, string | string[]>>;

/** One role of the editor: the key of an existing role, or null for a new one. */
export interface RoleRow {
  readonly key: string | null;
  readonly label: string;
}

/** A project the user can copy a character from. */
export interface ProjectChoice {
  readonly id: string;
  readonly title: string;
}

/** A character of another project, as much as the copy dialog shows. */
export interface ForeignCharacter {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
}

/**
 * What the React components may do. Every action returns at once; a failure ends up in the
 * shell's toast (`csShell.reportFailure`), so a component never has to catch. The promise an
 * action returns settles when the request did.
 */
export interface CharacterActions {
  /** `char.create`; resolves with the new character's id, or null on failure. */
  create(this: void, name: string, summary: string): Promise<string | null>;
  /** `char.update` with the changed fields only. Resolves with the record it wrote; null when it failed. */
  saveProfile(
    this: void,
    character: string,
    name: string,
    changes: ProfileChanges,
  ): Promise<string | null>;
  /** `char.update` with the `portrait` input. */
  setPortrait(this: void, character: string, name: string, asset: string): Promise<boolean>;
  /** `char.update` with `clear_portrait`. */
  clearPortrait(this: void, character: string, name: string): Promise<boolean>;
  /** `char.delete`. */
  remove(this: void, character: string, name: string): Promise<boolean>;
  /** `char.add_references` under one role (a key, a label, or a new name). */
  addReferences(
    this: void,
    character: string,
    name: string,
    assets: readonly string[],
    role: string,
    note: string,
  ): Promise<boolean>;
  /** `char.remove_reference`. */
  removeReference(this: void, character: string, name: string, asset: string): Promise<boolean>;
  /** `char.set_reference`: a new role (its key) and/or a new note for one reference. */
  setReference(
    this: void,
    character: string,
    name: string,
    asset: string,
    change: { role?: string; note?: string },
  ): Promise<boolean>;
  /** `char.set_roles`: the whole role list. */
  setRoles(this: void, roles: readonly RoleRow[]): Promise<boolean>;
  /** `char.copy` from another project; resolves with the copy's id, or null on failure. */
  copy(this: void, project: string, character: string, name: string | null): Promise<string | null>;
  /** The other projects (`GET /api/cs/projects`); null when the read failed. */
  projects(this: void): Promise<ProjectChoice[] | null>;
  /** The characters of another project, read from its state; null when the read failed. */
  charactersOf(this: void, project: string): Promise<ForeignCharacter[] | null>;
  /** Insert this character's `cs:character/...` mention into the chat draft. */
  cite(this: void, id: string, name: string): void;
}

/** What the view's registration hands its React components. Built once in `apply`. */
export interface CharacterInjected {
  actions: CharacterActions;
  /** Reach a component as `useProject`, taking a selector. */
  hooks: {
    project: Observable<ProjectFeed>;
  };
}
