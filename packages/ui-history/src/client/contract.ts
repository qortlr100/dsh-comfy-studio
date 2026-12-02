// Types only: what the history view's modules share. The store (store.ts) pages the records in,
// the model (model.ts) joins them with the project state into rows, the actions (actions.ts) move
// the project, and the React components draw the rows and call the actions.
// Spec: docs/archive/PLAN_3-6.md "기록 — `@cs/ui-history`".

import type { WireAsset } from "@cs/api/wire";
import type { Actor, HistoryEntry, ProjectRecord, RecordStatus } from "@cs/project/types";
import type { Observable, ProjectFeed } from "@cs/ui-shell/service";

/** The actor filter: one actor, or every record. */
export type ActorFilter = Actor | "all";

/** The status filter: one status, or every record. */
export type StatusFilter = RecordStatus | "all";

/** What the list shows. Both filters are sent to the history route. */
export interface HistoryFilter {
  readonly actor: ActorFilter;
  readonly status: StatusFilter;
}

/**
 * The list the store keeps: the pages read so far, newest first, and what is under way.
 * One object per change.
 */
export interface HistoryListState {
  /** The project the list is of; null while none is open. */
  readonly projectId: string | null;
  readonly filter: HistoryFilter;
  /** The entries read so far, newest first. `place` is as of the read; the model recomputes it. */
  readonly entries: readonly HistoryEntry[];
  /** The store entries of the assets the entries name, by asset id. */
  readonly assets: Readonly<Record<string, WireAsset>>;
  /** Whether older entries may exist beyond the last one. */
  readonly hasMore: boolean;
  /** `loading`: the first page is under way and nothing is shown yet. `failed`: the first read failed. */
  readonly phase: "idle" | "loading" | "ready" | "failed";
  /** Whether an older page is being read. */
  readonly loadingMore: boolean;
  /** Why the last first-page read failed, in words for the user; null otherwise. */
  readonly error: string | null;
}

/** One-shot focus destination for `ShellService.openView`. */
export interface ViewJump {
  readonly viewId: string;
  readonly target: Readonly<Record<string, unknown>>;
}

/** The thumbnail of one output of a record. */
export interface HistoryThumb {
  readonly id: string;
  readonly name: string;
  readonly kind: "image" | "video" | "audio" | "file";
  /** The URL of the preview image; null when there is none to show. */
  readonly src: string | null;
  readonly durationSec: number | null;
  /** Whether the output asset still exists in the current asset library (`place !== "after"`). */
  readonly inLibrary: boolean;
}

/** One row of the list, joined with the project state. */
export interface HistoryRow {
  readonly id: string;
  /** The record in the form the history route answered. */
  readonly record: ProjectRecord;
  /** The operation's name for the label lookup; empty when the record has none. */
  readonly operation: string;
  /** The Korean label of the operation; the operation's name when it has none. */
  readonly label: string;
  readonly intent: string;
  readonly actor: Actor;
  readonly createdAt: string;
  readonly status: RecordStatus;
  /** Where the row stands relative to the current position. */
  readonly place: HistoryEntry["place"];
  /** Whether the record's result is out of date (`components.proj.stale`). */
  readonly stale: boolean;
  /** Whether a later record replaced this one (`components.proj.superseded`). */
  readonly superseded: boolean;
  /** `pending` or `running`: it can be stopped. */
  readonly unfinished: boolean;
  /** At most the first few outputs that the asset store knows. */
  readonly thumbs: readonly HistoryThumb[];
  /** How many outputs have no thumbnail in the row. */
  readonly moreOutputs: number;
  /** Where clicking "화면에서 열기" jumps, or null when not applicable / ahead of current head. */
  readonly jump: ViewJump | null;
}

/** A name and a value of a record's detail, the value already a short text. */
export interface HistoryPair {
  readonly key: string;
  readonly value: string;
}

/** What the expanded row shows. */
export interface HistoryDetail {
  readonly params: readonly HistoryPair[];
  readonly inputs: readonly HistoryPair[];
  readonly error: { readonly code: string; readonly message: string } | null;
  /** The call's wall-clock seconds; null when the record has no cost. */
  readonly wallSeconds: number | null;
  /** Whether the outputs were reused from an identical earlier call. */
  readonly reused: boolean;
}

/** How far a move goes, for the confirmation. `steps` is null when it cannot be told. */
export interface MoveDistance {
  readonly direction: "back" | "forward";
  readonly steps: number | null;
}

/**
 * What the React components may do to the project. Every action returns at once; a failure ends up
 * in the shell's toast, so a component never has to catch. The promise settles with whether the
 * request succeeded. A success is not followed by a re-read: the event stream does that.
 */
export interface HistoryActions {
  /** Move the current position to a record of the list, backwards or forwards (`undo` with `to`). */
  moveTo(this: void, record: string): Promise<boolean>;
  /** Keep a stale record's result as it is (`stale/accept`). */
  acceptStale(this: void, record: string): Promise<boolean>;
  /** Stop a record that has not finished. */
  cancel(this: void, record: string): Promise<boolean>;
  /** Open the row's target item in its center view. */
  openTarget(this: void, jump: ViewJump): void;
  /** Open an output asset's detail in the gallery view. */
  openAsset(this: void, assetId: string): void;
}

/** The list's store as the components use it. */
export interface HistoryListControl {
  /** Start following the open project; returns the stop function. Call from an effect. */
  watch(this: void): () => void;
  /** Change the filter; the list restarts from the newest page. */
  setFilter(this: void, filter: HistoryFilter): void;
  /** Read the first page again (after a failed read). */
  reload(this: void): void;
  /** Read the next older page. */
  loadMore(this: void): Promise<void>;
}

/** What the registration hands the React components. Built once in `apply`. */
export interface HistoryInjected {
  actions: HistoryActions;
  list: HistoryListControl;
  /** Reach a component as `useProject`, `useLabels` and `useHistory`, each taking a selector. */
  hooks: {
    project: Observable<ProjectFeed>;
    labels: Observable<Readonly<Record<string, string>>>;
    history: Observable<HistoryListState>;
  };
}
