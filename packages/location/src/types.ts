/**
 * Types of the location feature component: the `loc` state slice (a project's locations: a profile and reference
 * images by framing role) and what its operations report.
 *
 * This file is the client face `@cs/location/types`: it imports no host module, so a browser half can read it. The
 * design is `docs/archive/PLAN_5-3.md`.
 *
 * @module @cs/location/types
 */
import type { AssetId, ProjectId, RecordId } from "@cs/project/types";

/** The component key, the prefix of every operation name, and the key of the state slice. */
export const LOC_COMPONENT = "loc";

/** The reference kind key locations register in Project (`<id>@<version>`). */
export const LOCATION_REFERENCE_KIND = "location";

/** The operation names of the component. */
export const LOC_OPERATIONS = {
  create: "loc.create",
  update: "loc.update",
  delete: "loc.delete",
  addReferences: "loc.add_references",
  removeReference: "loc.remove_reference",
  setReference: "loc.set_reference",
  setRoles: "loc.set_roles",
  copy: "loc.copy",
  importShared: "loc.import_shared",
  syncShared: "loc.sync_shared",
  list: "loc.list",
  get: "loc.get",
} as const;

/** The limits the operations enforce before a record is written. */
export const LOC_LIMITS = {
  nameChars: 60,
  summaryChars: 200,
  /** Each of the prose fields: space, era_time, lighting, props, atmosphere, restrictions. */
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
  /** The most images one `loc.add_references` call takes. */
  referencesPerCall: 12,
  /** The most reference images of one location. */
  references: 200,
  /** The most locations of a project. */
  locations: 200,
  /** Locations the agent summary lists. */
  summaryItems: 30,
  /** Characters of a one-line summary in the agent summary. */
  summaryLineChars: 120,
  /** The most locations `loc.list` answers. */
  listItems: 100,
  /** The most images of one role `loc.get` lists; the rest is counted. */
  getImagesPerRole: 30,
} as const;

/** The text fields of a location profile; an empty string means the field is not filled in. */
export const LOC_TEXT_FIELDS = [
  "summary",
  "space",
  "era_time",
  "lighting",
  "props",
  "atmosphere",
  "restrictions",
  "notes",
] as const;

/** The tag-list fields of a location profile. */
export const LOC_TAG_FIELDS = ["prompt_tags", "negative_tags"] as const;

/** A text field of a location profile. */
export type LocTextField = (typeof LOC_TEXT_FIELDS)[number];
/** A tag-list field of a location profile. */
export type LocTagField = (typeof LOC_TAG_FIELDS)[number];
/** A field `loc.update` can change: the name, a text field, a tag list, or the portrait. */
export type LocField = "name" | LocTextField | LocTagField | "portrait";

/** The profile of a location, without its name. */
export interface LocationProfile {
  /** One line on what this place is. */
  summary: string;
  /** Physical architecture, layout, materials, landmarks. */
  space: string;
  /** Historical era, season, weather, time of day. */
  era_time: string;
  /** Light sources, practical fixtures, shadows, contrast. */
  lighting: string;
  /** Fixed furniture and key props present in the space. */
  props: string;
  /** Mood, soundscape cues, dramatic tension of the space. */
  atmosphere: string;
  /** What must never be violated or altered in this location. */
  restrictions: string;
  /** Positive generation tags, in order; trimmed, without duplicates, case kept. */
  prompt_tags: string[];
  /** Negative generation tags, the same way. */
  negative_tags: string[];
  /** Free Markdown: continuity notes, camera directions, version notes. */
  notes: string;
}

/** One reference image of a location. */
export interface LocationReference {
  /** An image asset; one asset is one reference of a location. */
  asset: AssetId;
  /** The key of its framing/subject role; the role may have been removed from the project's roles since. */
  role: string;
  note: string;
}

/** One location of the project. */
export interface LocationItem extends LocationProfile {
  /** The record that created the location. */
  id: RecordId;
  /** Unique in the project, compared trimmed and without case. */
  name: string;
  /** The image that stands for the location, or none. */
  portrait: AssetId | null;
  /** The reference images, in order; the order within a role is the order here. */
  references: LocationReference[];
  created_at: string;
  updated_at: string;
  /** Where the location was copied from, for one made by `loc.copy`. */
  copied_from?: { project: ProjectId; location: string };
  /** Shared library item ID when imported from `@cs/library`. */
  shared_id?: string;
  /** Shared library revision last imported or synced into this location. */
  shared_rev?: number;
}

/** One reference role of the project's location vocabulary. */
export interface LocationRole {
  /** Lower case, `-` for spaces; letters, digits, `_` and `-`. */
  key: string;
  label: string;
}

/** One revision of a location tracked in slice state for `stale` propagation. */
export interface LocRevision {
  record: RecordId;
  assets: AssetId[];
}

/** The `loc` slice of the project state. */
export interface LocSlice {
  /** The locations by ID. */
  items: Record<string, LocationItem>;
  /** The reference roles, in order. A new project has the four of `DEFAULT_ROLES`. */
  roles: LocationRole[];
  /**
   * Revisions per location ID, oldest first (optional so hand-built slices need not include it). Kept across
   * `loc.delete` so `createdBy` still answers for deleted locations when computing `stale`.
   */
  revisions?: Record<string, LocRevision[]>;
}

/** A value a profile change replaces or sets: text, a tag list, or a portrait (an asset or none). */
export type LocFieldValue = string | string[] | null;

/**
 * The report of `loc.create` and `loc.copy`: the location as it enters the slice, and the roles its references
 * brought that the project did not have.
 */
export interface LocMadeReport {
  location: LocationItem;
  new_roles: LocationRole[];
}

/**
 * The report of `loc.update`: which fields were changed (each with its new value) and which were left alone because
 * the user edited them after the proposal was made.
 */
export interface LocUpdateReport {
  location: RecordId;
  changed: Partial<Record<LocField, LocFieldValue>>;
  skipped: LocField[];
}

/** The report of `loc.add_references`: what happened to each asset given, and a new role if the call made one. */
export interface LocReferencesReport {
  location: RecordId;
  /** The key of the role the images went to. */
  role: string;
  note: string;
  added: AssetId[];
  moved: AssetId[];
  kept: AssetId[];
  /** Set when the call named an unknown role and created it. */
  new_role: LocationRole | null;
}

/** One line of `loc.list`: summary fields and reference image counts per role. */
export interface LocListEntry {
  id: RecordId;
  name: string;
  summary: string;
  portrait: AssetId | null;
  /** Count of reference images by role key; roles with zero images are omitted. */
  references: Record<string, number>;
  shared_id?: string;
  shared_rev?: number;
}

/** The answer of `loc.list`. */
export interface LocListReport {
  locations: LocListEntry[];
  /** Locations that matched and are not listed. */
  more: number;
  /** The project's reference roles, in order. */
  roles: LocationRole[];
}

/** One reference image in `loc.get`. */
export interface LocReferenceEntry {
  asset: AssetId;
  /** Display name from the asset store; null when the store no longer holds the file. */
  name: string | null;
  note: string;
  /** True when the asset library marked the file deleted. */
  deleted: boolean;
}

/** The answer of `loc.get`: the whole profile, prompt strings ready to paste, and the references by role. */
export interface LocGetReport {
  location: Omit<LocationItem, "references">;
  /** The tags joined with `, `; only these go into a prompt as they are. */
  prompt: { positive: string; negative: string };
  references: Array<{
    role: string;
    label: string;
    images: LocReferenceEntry[];
    /** Reference images under this role beyond the 30 shown. */
    more?: number;
  }>;
}

// Declared here, not in the host entry, so that a browser half that reads this module sees the slice typed.
declare module "@cs/project/types" {
  interface ComponentStates {
    /** The project's locations; absent while the location component is not loaded. */
    loc?: LocSlice;
  }
  interface ReferenceKinds {
    /** Versioned location reference (`<locationId>@<version>`). */
    location: RecordId;
  }
}
