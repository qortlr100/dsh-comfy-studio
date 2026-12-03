// The kinds of reference this view draws: character, location and style. Their feature
// components (`@cs/character`, `@cs/location`, `@cs/style`) have the same slice shape and the same
// operation set; a descriptor says where they differ, so the model, the actions and the React
// components are written once. Spec: docs/archive/PLAN_7-4.md "③ 레퍼런스 화면".

import {
  CHAR_COMPONENT,
  CHAR_LIMITS,
  CHAR_OPERATIONS,
  CHAR_TAG_FIELDS,
  CHAR_TEXT_FIELDS,
} from "@cs/character/types";
import { LOC_COMPONENT, LOC_LIMITS, LOC_OPERATIONS, LOC_TEXT_FIELDS } from "@cs/location/types";
import {
  STYLE_COMPONENT,
  STYLE_LIMITS,
  STYLE_OPERATIONS,
  STYLE_TEXT_FIELDS,
} from "@cs/style/types";
import type { KindStrings } from "./strings.ts";
import { strings } from "./strings.ts";

/** A kind of reference: also its sub-tab, its `cs:` mention kind and its shared library kind. */
export type RefKind = "character" | "location" | "style";

/** The kinds in the order of the sub-tabs. */
export const REF_KINDS: readonly RefKind[] = ["character", "location", "style"];

/** The tag-list fields of a profile; the same two in every kind. */
export const TAG_FIELDS = CHAR_TAG_FIELDS;

/** A tag-list field of a profile. */
export type TagField = (typeof TAG_FIELDS)[number];

/** The operations the view calls, by the key the three components share. */
export interface KindOperations {
  readonly create: string;
  readonly update: string;
  readonly delete: string;
  readonly addReferences: string;
  readonly removeReference: string;
  readonly setReference: string;
  readonly setRoles: string;
  readonly copy: string;
  readonly importShared: string;
  readonly syncShared: string;
}

/** The limits the view checks before it sends, so a reason shows beside the field. */
export interface KindLimits {
  readonly nameChars: number;
  readonly summaryChars: number;
  readonly proseChars: number;
  readonly notesChars: number;
  readonly tags: number;
  readonly tagChars: number;
  readonly roleLabelChars: number;
  readonly roles: number;
  readonly referenceNoteChars: number;
  readonly referencesPerCall: number;
  /** The most items of the kind in a project. */
  readonly items: number;
}

/** Where one kind differs from the others. */
export interface KindDescriptor {
  readonly kind: RefKind;
  /** The component key: the prefix of its operations and the key of its state slice. */
  readonly component: "char" | "loc" | "style";
  readonly operations: KindOperations;
  readonly limits: KindLimits;
  /** The text fields of a profile in the order they are drawn; `summary` first, `notes` last. */
  readonly textFields: readonly string[];
  /** The parameter that names an item in the kind's operations. */
  readonly idParam: "character" | "location" | "style";
  /** The kind of the `cs:<kind>/<id>` mention. */
  readonly citeKind: RefKind;
  /** The key of a focus request (`csShell.openView`) that names an item of the kind. */
  readonly requestKey: "characterId" | "locationId" | "styleId";
  readonly strings: KindStrings;
}

/** The descriptor of each kind. */
export const KINDS: Readonly<Record<RefKind, KindDescriptor>> = {
  character: {
    kind: "character",
    component: CHAR_COMPONENT,
    operations: CHAR_OPERATIONS,
    limits: { ...CHAR_LIMITS, items: CHAR_LIMITS.characters },
    textFields: CHAR_TEXT_FIELDS,
    idParam: "character",
    citeKind: "character",
    requestKey: "characterId",
    strings: strings.kinds.character,
  },
  location: {
    kind: "location",
    component: LOC_COMPONENT,
    operations: LOC_OPERATIONS,
    limits: { ...LOC_LIMITS, items: LOC_LIMITS.locations },
    textFields: LOC_TEXT_FIELDS,
    idParam: "location",
    citeKind: "location",
    requestKey: "locationId",
    strings: strings.kinds.location,
  },
  style: {
    kind: "style",
    component: STYLE_COMPONENT,
    operations: STYLE_OPERATIONS,
    limits: { ...STYLE_LIMITS, items: STYLE_LIMITS.styles },
    textFields: STYLE_TEXT_FIELDS,
    idParam: "style",
    citeKind: "style",
    requestKey: "styleId",
    strings: strings.kinds.style,
  },
};

/**
 * @param value - a value read from the URL hash or a focus request.
 * @returns the kind it names; null for anything else.
 */
export function refKindOf(value: unknown): RefKind | null {
  return value === "character" || value === "location" || value === "style" ? value : null;
}
