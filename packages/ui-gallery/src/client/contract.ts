// Types only: what the gallery's modules share. The model (model.ts) turns the project state
// into these shapes, the actions (actions.ts) change the project, and the React components draw
// the shapes and call the actions. Spec: docs/archive/PLAN_3-2.md "계약 ②".

import type { AssetKind, AssetReview } from "@cs/asset/types";
import type { Observable, ProgressMap, ProjectFeed } from "@cs/ui-shell/service";

/** One asset of the library, as the gallery draws it: the library entry joined with the file's facts. */
export interface GalleryItem {
  readonly id: string;
  readonly name: string;
  readonly mime: string;
  readonly kind: AssetKind;
  /** The URL that serves the bytes. */
  readonly url: string;
  /** The URL of the small preview; null when the asset has none. */
  readonly thumbUrl: string | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly durationSec: number | null;
  readonly sizeBytes: number | null;
  readonly review: AssetReview;
  /** `import`: a person brought the file in. `output`: an operation made it. */
  readonly origin: "import" | "output";
  /** The folder id; null for the project root. */
  readonly folder: string | null;
  /** Lower-case tags, sorted. */
  readonly tags: readonly string[];
  /** When the asset entered the library, ISO-8601 UTC. */
  readonly addedAt: string;
  /** The record that brought the asset into the library. */
  readonly record: string;
  /** The operation that made the asset; null for an import. */
  readonly madeBy: string | null;
}

export type ReviewFilter = AssetReview | "all";
export type KindFilter = AssetKind | "all";
export type GallerySort = "newest" | "oldest" | "name";

/** What the gallery shows. */
export interface GalleryFilter {
  readonly review: ReviewFilter;
  /** `FOLDER_ALL`, `FOLDER_ROOT` (ids.ts) or a folder id; a folder includes its subfolders. */
  readonly folder: string;
  readonly kind: KindFilter;
  /** Words matched against the name and the tags, ignoring case; every word must match. */
  readonly query: string;
  /** Only assets with this tag; null for any. */
  readonly tag: string | null;
  readonly sort: GallerySort;
}

/** How many assets of the library are in each review state. */
export interface ReviewCounts {
  readonly adopted: number;
  readonly pending: number;
  readonly held: number;
  readonly all: number;
}

/** The assets waiting for review that one record made: one batch. */
export interface PendingGroup {
  /** The record that made the assets. */
  readonly record: string;
  /** The record's operation; null when the record is not in the current state. */
  readonly operation: string | null;
  /** The batch's own name (a `label` param of the record) when it has one. */
  readonly label: string | null;
  /** When the record was written, ISO-8601 UTC; the newest asset's time when the record is unknown. */
  readonly createdAt: string;
  /** Newest first. */
  readonly items: readonly GalleryItem[];
}

/** A record of the current state that has not finished. */
export interface RunningRecord {
  readonly id: string;
  readonly operation: string | null;
  readonly status: "pending" | "running";
  /** The batch's own name (a `label` param of the record) when it has one. */
  readonly label: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
}

/** How far a running record has got, ready to draw: what is known of its progress, and nothing else. */
export interface ProgressLine {
  /** What the record is working on now (a node's title); null when it does not say. */
  readonly label: string | null;
  /** The step the work is at; null when the record reports none. `fraction` is null when `max` is not above zero. */
  readonly step: {
    readonly value: number;
    readonly max: number;
    readonly fraction: number | null;
  } | null;
  /** Which run of a batch of several this is; null for a single run. */
  readonly part: { readonly index: number; readonly count: number } | null;
}

/** What the uploads started from this view are doing. One object per change. */
export interface UploadProgress {
  /** Files being sent now. */
  readonly active: number;
  /** Files that arrived since the view was opened. */
  readonly done: number;
  /** Upload progress across the browser session. */
  readonly failed: number;
}

/** One compatible media field on a workflow template (`ui-workflow`). */
export interface WorkflowFieldTarget {
  readonly id: string;
  readonly label: string;
}

/** One workflow template that accepts the focused asset's media kind. */
export interface WorkflowMediaChoice {
  readonly id: string;
  readonly name: string;
  readonly fields: readonly WorkflowFieldTarget[];
}

export type ReferenceKind = "character" | "location" | "style";

export interface ReferenceEntityOption {
  readonly id: string;
  readonly name: string;
}

export interface ReferenceRoleOption {
  readonly key: string;
  readonly label: string;
}

export type ReferenceTargets = Readonly<
  Record<
    ReferenceKind,
    {
      readonly items: readonly ReferenceEntityOption[];
      readonly roles: readonly ReferenceRoleOption[];
    }
  >
>;

/** Parameters for adding an image asset as a reference of a character, location, or style. */
export interface AddReferenceInput {
  readonly kind: ReferenceKind;
  readonly targetId: string;
  readonly targetName: string;
  readonly assetId: string;
  readonly role: string;
  readonly note: string;
}

/**
 * What the React components may do. Every action returns at once; a failure ends up in the
 * shell's toast (`csShell.reportFailure`), so a component never has to catch. The promise an
 * action returns settles when the request did, with whether it succeeded, for a component
 * that wants to close a dialog or clear a selection afterwards.
 */
export interface GalleryActions {
  /** Adopt or hold assets (`asset.review`). */
  review(this: void, ids: readonly string[], review: "adopted" | "held"): Promise<boolean>;
  /** Move assets to a folder, or to the root with null (`asset.move`). */
  move(this: void, ids: readonly string[], folder: string | null): Promise<boolean>;
  /** Add and remove tags (`asset.tag`). */
  tag(
    this: void,
    ids: readonly string[],
    add: readonly string[],
    remove: readonly string[],
  ): Promise<boolean>;
  /** Take assets out of the library (`asset.delete`); the files stay and undo brings them back. */
  remove(this: void, ids: readonly string[]): Promise<boolean>;
  createFolder(this: void, name: string, parent: string | null): Promise<boolean>;
  renameFolder(this: void, id: string, name: string): Promise<boolean>;
  /** Delete a folder and its subfolders; their assets go to the root. */
  deleteFolder(this: void, id: string): Promise<boolean>;
  /** Send files to the library (`/api/cs/asset/upload`), into a folder or the root. */
  upload(this: void, files: readonly File[], folder: string | null): void;
  /** Stop a record that has not finished. */
  cancel(this: void, record: string): Promise<boolean>;
  /** Expand the chat panel. */
  showChat(this: void): void;
  /** Cite an asset in the chat composer (`@[name](cs:asset/<id>)`). */
  cite(this: void, id: string, name: string): void;
  /** Jump to `cs-workflow` with the chosen workflow's media field pre-filled. */
  useInWorkflow(this: void, workflowId: string, fieldId: string, assetId: string): void;
  /** Insert a video or audio asset into the active project timeline in `cs-timeline`. */
  insertIntoTimeline(this: void, assetId: string, kind: "video" | "audio"): void;
  /** Add an image asset as a reference to a character, location, or style. */
  addToReference(this: void, input: AddReferenceInput): Promise<boolean>;
}

/** What the gallery's registration hands its React components. Built once in `apply`. */
export interface GalleryInjected {
  actions: GalleryActions;
  /** Reach a component as `useProject`, `useLabels`, `useProgress` and `useUploads`, each taking a selector. */
  hooks: {
    project: Observable<ProjectFeed>;
    progress: Observable<ProgressMap>;
    labels: Observable<Readonly<Record<string, string>>>;
    uploads: Observable<UploadProgress>;
  };
}
