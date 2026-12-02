/**
 * Types of the style feature component: the `style` state slice (a project's visual styles: a profile and reference
 * images by visual role) and what its operations report.
 *
 * This file is the client face `@cs/style/types`: it imports no host module, so a browser half can read it. The design
 * is `docs/archive/PLAN_5-3.md`.
 *
 * @module @cs/style/types
 */
import type { AssetId, ProjectId, RecordId } from "@cs/project/types";

/** The component key, the prefix of every operation name, and the key of the state slice. */
export const STYLE_COMPONENT = "style";

/** The reference kind key styles register in Project (`<id>@<version>`). */
export const STYLE_REFERENCE_KIND = "style";

/** The operation names of the component. */
export const STYLE_OPERATIONS = {
  create: "style.create",
  update: "style.update",
  delete: "style.delete",
  addReferences: "style.add_references",
  removeReference: "style.remove_reference",
  setReference: "style.set_reference",
  setRoles: "style.set_roles",
  copy: "style.copy",
  importShared: "style.import_shared",
  syncShared: "style.sync_shared",
  list: "style.list",
  get: "style.get",
} as const;

/** The limits the operations enforce before a record is written. */
export const STYLE_LIMITS = {
  nameChars: 60,
  summaryChars: 200,
  /** Each of the prose fields: visual_style, color_palette, camera_lens, texture_grain, lighting_mood, restrictions. */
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
  /** The most images one `style.add_references` call takes. */
  referencesPerCall: 12,
  /** The most reference images of one style. */
  references: 200,
  /** The most styles of a project. */
  styles: 200,
  /** Styles the agent summary lists. */
  summaryItems: 30,
  /** Characters of a one-line summary in the agent summary. */
  summaryLineChars: 120,
  /** The most styles `style.list` answers. */
  listItems: 100,
  /** The most images of one role `style.get` lists; the rest is counted. */
  getImagesPerRole: 30,
} as const;

/** The text fields of a style profile; an empty string means the field is not filled in. */
export const STYLE_TEXT_FIELDS = [
  "summary",
  "visual_style",
  "color_palette",
  "camera_lens",
  "texture_grain",
  "lighting_mood",
  "restrictions",
  "notes",
] as const;

/** The tag-list fields of a style profile. */
export const STYLE_TAG_FIELDS = ["prompt_tags", "negative_tags"] as const;

/** A text field of a style profile. */
export type StyleTextField = (typeof STYLE_TEXT_FIELDS)[number];
/** A tag-list field of a style profile. */
export type StyleTagField = (typeof STYLE_TAG_FIELDS)[number];
/** A field `style.update` can change: the name, a text field, a tag list, or the portrait. */
export type StyleField = "name" | StyleTextField | StyleTagField | "portrait";

/** The profile of a visual style, without its name. */
export interface StyleProfile {
  /** One line on what this visual style is. */
  summary: string;
  /** Rendering medium, cinematography grammar, aesthetic lineage. */
  visual_style: string;
  /** Dominant hues, contrast curves, color temperature, saturation rules. */
  color_palette: string;
  /** Focal length conventions, depth of field, framing geometry. */
  camera_lens: string;
  /** Film grain, halation, brush texture, surface finish. */
  texture_grain: string;
  /** Key/fill ratio, shadow hardness, volumetric or specular mood. */
  lighting_mood: string;
  /** What must never be violated when applying this visual style. */
  restrictions: string;
  /** Positive generation tags, in order; trimmed, without duplicates, case kept. */
  prompt_tags: string[];
  /** Negative generation tags, the same way. */
  negative_tags: string[];
  /** Free Markdown: lookbook notes, model pairings, CFG/LoRA reminders. */
  notes: string;
}

/** One reference image of a style. */
export interface StyleReference {
  /** An image asset; one asset is one reference of a style. */
  asset: AssetId;
  /** The key of its visual role; the role may have been removed from the project's roles since. */
  role: string;
  note: string;
}

/** One style of the project. */
export interface StyleItem extends StyleProfile {
  /** The record that created the style. */
  id: RecordId;
  /** Unique in the project, compared trimmed and without case. */
  name: string;
  /** The image that stands for the style, or none. */
  portrait: AssetId | null;
  /** The reference images, in order; the order within a role is the order here. */
  references: StyleReference[];
  created_at: string;
  updated_at: string;
  /** Where the style was copied from, for one made by `style.copy`. */
  copied_from?: { project: ProjectId; style: string };
  /** Shared library item ID when imported from `@cs/library`. */
  shared_id?: string;
  /** Shared library revision last imported or synced into this style. */
  shared_rev?: number;
}

/** One reference role of the project's style vocabulary. */
export interface StyleRole {
  /** Lower case, `-` for spaces; letters, digits, `_` and `-`. */
  key: string;
  label: string;
}

/** One revision of a style tracked in slice state for `stale` propagation. */
export interface StyleRevision {
  record: RecordId;
  assets: AssetId[];
}

/** The `style` slice of the project state. */
export interface StyleSlice {
  /** The styles by ID. */
  items: Record<string, StyleItem>;
  /** The reference roles, in order. A new project has the four of `DEFAULT_ROLES`. */
  roles: StyleRole[];
  /**
   * Revisions per style ID, oldest first (optional so hand-built slices need not include it). Kept across
   * `style.delete` so `createdBy` still answers for deleted styles when computing `stale`.
   */
  revisions?: Record<string, StyleRevision[]>;
}

/** A value a profile change replaces or sets: text, a tag list, or a portrait (an asset or none). */
export type StyleFieldValue = string | string[] | null;

/**
 * The report of `style.create` and `style.copy`: the style as it enters the slice, and the roles its references brought
 * that the project did not have.
 */
export interface StyleMadeReport {
  style: StyleItem;
  new_roles: StyleRole[];
}

/**
 * The report of `style.update`: which fields were changed (each with its new value) and which were left alone because
 * the user edited them after the proposal was made.
 */
export interface StyleUpdateReport {
  style: RecordId;
  changed: Partial<Record<StyleField, StyleFieldValue>>;
  skipped: StyleField[];
}

/** The report of `style.add_references`: what happened to each asset given, and a new role if the call made one. */
export interface StyleReferencesReport {
  style: RecordId;
  /** The key of the role the images went to. */
  role: string;
  note: string;
  added: AssetId[];
  moved: AssetId[];
  kept: AssetId[];
  /** Set when the call named an unknown role and created it. */
  new_role: StyleRole | null;
}

/** One line of `style.list`: summary fields and reference image counts per role. */
export interface StyleListEntry {
  id: RecordId;
  name: string;
  summary: string;
  portrait: AssetId | null;
  /** Count of reference images by role key; roles with zero images are omitted. */
  references: Record<string, number>;
  shared_id?: string;
  shared_rev?: number;
}

/** The answer of `style.list`. */
export interface StyleListReport {
  styles: StyleListEntry[];
  /** Styles that matched and are not listed. */
  more: number;
  /** The project's reference roles, in order. */
  roles: StyleRole[];
}

/** One reference image in `style.get`. */
export interface StyleReferenceEntry {
  asset: AssetId;
  /** Display name from the asset store; null when the store no longer holds the file. */
  name: string | null;
  note: string;
  /** True when the asset library marked the file deleted. */
  deleted: boolean;
}

/** The answer of `style.get`: the whole profile, prompt strings ready to paste, and the references by role. */
export interface StyleGetReport {
  style: Omit<StyleItem, "references">;
  /** The tags joined with `, `; only these go into a prompt as they are. */
  prompt: { positive: string; negative: string };
  references: Array<{
    role: string;
    label: string;
    images: StyleReferenceEntry[];
    /** Reference images under this role beyond the 30 shown. */
    more?: number;
  }>;
}

// Declared here, not in the host entry, so that a browser half that reads this module sees the slice typed.
declare module "@cs/project/types" {
  interface ComponentStates {
    /** The project's visual styles; absent while the style component is not loaded. */
    style?: StyleSlice;
  }
  interface ReferenceKinds {
    /** Versioned style reference (`<styleId>@<version>`). */
    style: RecordId;
  }
}
