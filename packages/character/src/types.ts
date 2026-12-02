/**
 * Types of the character feature component: the `char` state slice (a project's characters: a profile and reference
 * images by role) and what its operations report.
 *
 * This file is the client face `@cs/character/types`: it imports no host module, so a browser half can read it. The
 * design is `docs/archive/PLAN_2-3e.md`.
 *
 * @module @cs/character/types
 */
import type { AssetId, ProjectId, RecordId } from "@cs/project/types";

/** The component key, the prefix of every operation name, and the key of the state slice. */
export const CHAR_COMPONENT = "char";

/** The reference kind key characters register in Project (`<id>@<version>`). */
export const CHARACTER_REFERENCE_KIND = "character";

/** The operation names of the component. */
export const CHAR_OPERATIONS = {
  create: "char.create",
  update: "char.update",
  delete: "char.delete",
  addReferences: "char.add_references",
  removeReference: "char.remove_reference",
  setReference: "char.set_reference",
  setRoles: "char.set_roles",
  copy: "char.copy",
  importShared: "char.import_shared",
  syncShared: "char.sync_shared",
  list: "char.list",
  get: "char.get",
} as const;

/** The limits the operations enforce before a record is written. */
export const CHAR_LIMITS = {
  nameChars: 60,
  summaryChars: 200,
  /** Each of the prose fields: appearance, personality, background, speech style, restrictions. */
  proseChars: 4000,
  notesChars: 20_000,
  /** The most tags of one tag list. */
  tags: 60,
  tagChars: 60,
  roleKeyChars: 32,
  roleLabelChars: 40,
  /** The most reference roles of a project. */
  roles: 40,
  referenceNoteChars: 200,
  /** The most images one `char.add_references` call takes. */
  referencesPerCall: 12,
  /** The most reference images of one character. */
  references: 200,
  /** The most characters of a project. */
  characters: 200,
  /** Characters the agent summary lists. */
  summaryItems: 30,
  /** Characters of a one-line summary in the agent summary. */
  summaryLineChars: 120,
  /** The most characters `char.list` answers. */
  listItems: 100,
  /** The most images of one role `char.get` lists; the rest is counted. */
  getImagesPerRole: 30,
} as const;

/** The text fields of a profile; an empty string means the field is not filled in. */
export const CHAR_TEXT_FIELDS = [
  "summary",
  "appearance",
  "personality",
  "background",
  "speech_style",
  "voice_hint",
  "restrictions",
  "notes",
] as const;

/** The tag-list fields of a profile. */
export const CHAR_TAG_FIELDS = ["prompt_tags", "negative_tags"] as const;

/** A text field of a profile. */
export type CharTextField = (typeof CHAR_TEXT_FIELDS)[number];
/** A tag-list field of a profile. */
export type CharTagField = (typeof CHAR_TAG_FIELDS)[number];
/** A field `char.update` can change: the name, a text field, a tag list, or the portrait. */
export type CharField = "name" | CharTextField | CharTagField | "portrait";

/** The profile of a character, without its name. */
export interface CharacterProfile {
  /** One line on who this is. */
  summary: string;
  appearance: string;
  personality: string;
  background: string;
  speech_style: string;
  /** Preferred TTS voice ID, vocal tone, speaking pace, or reference audio asset notes. */
  voice_hint: string;
  /** What must never be violated when writing or generating this character. */
  restrictions: string;
  /** Positive generation tags, in order; trimmed, without duplicates, case kept. */
  prompt_tags: string[];
  /** Negative generation tags, the same way. */
  negative_tags: string[];
  /** Free Markdown: relationships, timeline, version notes. */
  notes: string;
}

/** One reference image of a character. */
export interface CharacterReference {
  /** An image asset; one asset is one reference of a character. */
  asset: AssetId;
  /** The key of its role; the role may have been removed from the project's roles since. */
  role: string;
  note: string;
}

/** One character of the project. */
export interface CharacterItem extends CharacterProfile {
  /** The record that created the character. */
  id: RecordId;
  /** Unique in the project, compared trimmed and without case. */
  name: string;
  /** The image that stands for the character, or none. */
  portrait: AssetId | null;
  /** The reference images, in order; the order within a role is the order here. */
  references: CharacterReference[];
  created_at: string;
  updated_at: string;
  /** Where the character was copied from, for one made by `char.copy`. */
  copied_from?: { project: ProjectId; character: string };
  /** Shared library item ID when imported from `@cs/library`. */
  shared_id?: string;
  /** Shared library revision last imported or synced into this character. */
  shared_rev?: number;
}

/** One reference role of the project's vocabulary. */
export interface CharacterRole {
  /** Lower case, `-` for spaces; letters, digits, `_` and `-`. */
  key: string;
  label: string;
}

/** One revision of a character tracked in slice state for `stale` propagation. */
export interface CharRevision {
  record: RecordId;
  assets: AssetId[];
}

/** The `char` slice of the project state. */
export interface CharSlice {
  /** The characters by ID. */
  items: Record<string, CharacterItem>;
  /** The reference roles, in order. A new project has the six of `DEFAULT_ROLES`. */
  roles: CharacterRole[];
  /**
   * Revisions per character ID, oldest first (optional so hand-built slices need not include it). Kept across
   * `char.delete` so `createdBy` still answers for deleted characters when computing `stale`.
   */
  revisions?: Record<string, CharRevision[]>;
}

/** A value a profile change replaces or sets: text, a tag list, or a portrait (an asset or none). */
export type CharFieldValue = string | string[] | null;

/**
 * The report of `char.create` and `char.copy`: the character as it enters the slice, and the roles its references
 * brought that the project did not have.
 */
export interface CharMadeReport {
  character: CharacterItem;
  new_roles: CharacterRole[];
}

/** The report of `char.update`: the new value of each field it changed, and the fields it left alone. */
export interface CharUpdateReport {
  character: RecordId;
  /** The fields that changed, with their new values. */
  changed: Partial<Record<CharField, CharFieldValue>>;
  /**
   * Fields of an accepted proposal that were left alone, because their value was no longer the one the proposal was
   * made against.
   */
  skipped: CharField[];
}

/** The report of `char.add_references`. */
export interface CharReferencesReport {
  character: RecordId;
  role: string;
  note: string;
  /** Images that became references. */
  added: AssetId[];
  /** Images that were references under another role and moved to this one. */
  moved: AssetId[];
  /** Images that already were references under this role; their note is set when the call gave one. */
  kept: AssetId[];
  /** The role, when the project did not have it. */
  new_role: CharacterRole | null;
}

/** One line of `char.list`. */
export interface CharListEntry {
  id: RecordId;
  name: string;
  summary: string;
  portrait: AssetId | null;
  /** The number of reference images by role key. */
  references: Record<string, number>;
  shared_id?: string;
  shared_rev?: number;
}

/** The answer of `char.list`. */
export interface CharListReport {
  characters: CharListEntry[];
  /** Characters that matched and are not listed. */
  more: number;
  roles: CharacterRole[];
}

/** One reference image in the answer of `char.get`. */
export interface CharReferenceEntry {
  asset: AssetId;
  /** The asset's file name, or none when the store does not hold it. */
  name: string | null;
  note: string;
  /** Whether the asset is marked deleted in the asset library. */
  deleted: boolean;
}

/** The answer of `char.get`: the whole profile and the reference images by role. */
export interface CharGetReport {
  character: Omit<CharacterItem, "references">;
  /** The positive and negative tags joined with `, `, ready for a prompt. */
  prompt: { positive: string; negative: string };
  /** The references by role, in the order of the project's roles; roles the project no longer has come last. */
  references: Array<{
    role: string;
    label: string;
    /** At most `CHAR_LIMITS.getImagesPerRole` images of the role. */
    images: CharReferenceEntry[];
    /** How many more images the role has that are not listed; absent when all are listed. */
    more?: number;
  }>;
}

// Declared here, not in the host entry, so that a browser half that reads this module sees the slice typed.
declare module "@cs/project/types" {
  interface ComponentStates {
    /** The project's characters and reference roles; absent while the character component is not loaded. */
    char?: CharSlice;
  }
  interface ReferenceKinds {
    /** Versioned character reference (`<characterId>@<version>`). */
    character: RecordId;
  }
}
