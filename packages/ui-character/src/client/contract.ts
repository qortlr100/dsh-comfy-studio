// Types only: what the reference view's modules share. The model (model.ts) turns the project
// state into these shapes, the actions (actions.ts) change the project, and the React
// components draw the shapes and call the actions. The three kinds (kinds.ts) share them.
// Spec: docs/archive/PLAN_3-6.md "캐릭터", docs/archive/PLAN_7-4.md "③ 레퍼런스 화면".

import type { LibraryActions } from "@cs/ui-library";
import type { MediaKind } from "@cs/ui-kit";
import type { Observable, ProjectFeed } from "@cs/ui-shell/service";
import type { RefKind } from "./kinds.ts";

/** One reference image of an item as the slice holds it. */
export interface RefReference {
  readonly asset: string;
  readonly role: string;
  readonly note: string;
}

/**
 * What the view reads of an item of any kind: a character, a location and a style all have this
 * shape. The text fields other than the summary and the notes differ by kind; they are read by
 * name (`textOf` in model.ts).
 */
export interface RefItem {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly notes: string;
  readonly prompt_tags: readonly string[];
  readonly negative_tags: readonly string[];
  readonly portrait: string | null;
  readonly references: readonly RefReference[];
  readonly created_at: string;
  readonly updated_at: string;
  readonly copied_from?: object;
  readonly shared_id?: string;
  readonly shared_rev?: number;
}

/** One reference role of a kind's vocabulary. */
export interface RefRole {
  readonly key: string;
  readonly label: string;
}

/** The state slice of a kind, as the view reads it. */
export interface RefSlice {
  readonly items: Readonly<Record<string, RefItem>>;
  readonly roles: readonly RefRole[];
}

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
export interface ItemRow {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly portrait: AssetView | null;
  /** An agent's `<component>.update` proposal for this item waits for the user. */
  readonly proposal: boolean;
}

/** One reference image of an item, with its file when the state lists it. */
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

/** The fields of a profile as the form edits them: the name, the text fields and the two tag lists. */
export interface ProfileDraft {
  name: string;
  /** Every text field of the kind, by its key. */
  text: Record<string, string>;
  prompt_tags: string[];
  negative_tags: string[];
}

/** A field of the form: `name`, a text field of the kind, or a tag list. */
export type ProfileField = string;

/** The fields a save sends, flat as the operation takes them: only the ones that changed. */
export type ProfileChanges = Partial<Record<ProfileField, string | string[]>>;

/** One role of the editor: the key of an existing role, or null for a new one. */
export interface RoleRow {
  readonly key: string | null;
  readonly label: string;
}

/** A project the user can copy an item from. */
export interface ProjectChoice {
  readonly id: string;
  readonly title: string;
}

/** An item of another project, as much as the copy dialog shows. */
export interface ForeignItem {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
}

/**
 * What the React components may do to the items of one kind. Every action returns at once; a
 * failure ends up in the shell's toast (`csShell.reportFailure`), so a component never has to
 * catch. The promise an action returns settles when the request did.
 */
export interface RefActions {
  /** `<component>.create`; resolves with the new item's id, or null on failure. */
  create(this: void, name: string, summary: string): Promise<string | null>;
  /** `<component>.update` with the changed fields only. Resolves with the record it wrote; null when it failed. */
  saveProfile(
    this: void,
    item: string,
    name: string,
    changes: ProfileChanges,
  ): Promise<string | null>;
  /** `<component>.update` with the `portrait` input. */
  setPortrait(this: void, item: string, name: string, asset: string): Promise<boolean>;
  /** `<component>.update` with `clear_portrait`. */
  clearPortrait(this: void, item: string, name: string): Promise<boolean>;
  /** `<component>.delete`. */
  remove(this: void, item: string, name: string): Promise<boolean>;
  /** `<component>.add_references` under one role (a key, a label, or a new name). */
  addReferences(
    this: void,
    item: string,
    name: string,
    assets: readonly string[],
    role: string,
    note: string,
  ): Promise<boolean>;
  /** `<component>.remove_reference`. */
  removeReference(this: void, item: string, name: string, asset: string): Promise<boolean>;
  /** `<component>.set_reference`: a new role (its key) and/or a new note for one reference. */
  setReference(
    this: void,
    item: string,
    name: string,
    asset: string,
    change: { role?: string; note?: string },
  ): Promise<boolean>;
  /** `<component>.set_roles`: the whole role list. */
  setRoles(this: void, roles: readonly RoleRow[]): Promise<boolean>;
  /** `<component>.copy` from another project; resolves with the copy's id, or null on failure. */
  copy(this: void, project: string, item: string, name: string | null): Promise<string | null>;
  /** The other projects (`GET /api/cs/projects`); null when the read failed. */
  projects(this: void): Promise<ProjectChoice[] | null>;
  /** The items of this kind in another project, read from its state; null when the read failed. */
  itemsOf(this: void, project: string): Promise<ForeignItem[] | null>;
  /** Insert this item's `cs:<kind>/...` mention into the chat draft. */
  cite(this: void, id: string, name: string): void;
}

/** What the view's registration hands its React components. Built once in `apply`. */
export interface ReferenceInjected {
  /** The actions of each kind. */
  actions: Readonly<Record<RefKind, RefActions>>;
  /** The shared library dialog's actions. */
  library: LibraryActions;
  /** Reach a component as `useProject`, taking a selector. */
  hooks: {
    project: Observable<ProjectFeed>;
  };
}
