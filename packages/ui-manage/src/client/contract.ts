// Types only: what the manage view's modules share. The model (model.ts) reads the project state
// and the storage answers into the shapes the components draw, the actions (actions.ts) change
// settings, and the storage store (store.ts) keeps what `/api/cs/storage` says.
// Spec: docs/archive/PLAN_3-6.md "관리 — `@cs/ui-manage`".

import type { MirrorJob, StorageCheck, StorageStatus } from "@cs/storage/types";
import type { Observable, OperationInfo, ProjectFeed } from "@cs/ui-shell/service";

/** The settings the view switches: the agent's generation, Blender render, speech synthesis and external image generation. */
export type AgentSetting = "gen" | "blender" | "speech" | "image";

/** Which setting writes are under way. One object per change. */
export interface SettingsBusy {
  readonly gen: boolean;
  readonly blender: boolean;
  readonly speech: boolean;
  readonly image: boolean;
}

/** The storage section's state. One object per change. */
export interface StorageViewState {
  /** `loading`: the first read is under way. `failed`: it failed and nothing was read yet. */
  readonly phase: "loading" | "ready" | "failed";
  /** The last answer of `GET /api/cs/storage`; null before the first one. */
  readonly status: StorageStatus | null;
  /** Why the last read failed, in words for the user; null otherwise. */
  readonly error: string | null;
  /** The connection check: under way, or the last answer. */
  readonly check: { readonly running: boolean; readonly result: StorageCheck | null };
  /** Whether a copy was just asked for and the answer has not come. */
  readonly starting: boolean;
}

/** What the React components may do to the project's settings. */
export interface ManageActions {
  /** Switch whether the agent's generation or render runs without asking. Resolves with success. */
  setAgentRun(this: void, setting: AgentSetting, on: boolean): Promise<boolean>;
}

/** The storage store as the components use it. */
export interface StorageControl {
  /** Read the status now and follow a running copy every two seconds; returns the stop function. */
  watch(this: void): () => void;
  /** Read the status again (after a failed read). */
  reload(this: void): void;
  /** `POST /api/cs/storage/check`. */
  check(this: void): Promise<void>;
  /** `POST /api/cs/storage/mirror` for the open project. */
  mirror(this: void): Promise<void>;
}

/** What the registration hands the React components. Built once in `apply`. */
export interface ManageInjected {
  actions: ManageActions;
  storage: StorageControl;
  /** Reach a component as `useProject`, `useOperations`, `useBusy` and `useStorage`, each taking a selector. */
  hooks: {
    project: Observable<ProjectFeed>;
    operations: Observable<readonly OperationInfo[]>;
    busy: Observable<SettingsBusy>;
    storage: Observable<StorageViewState>;
  };
}

export type { MirrorJob, StorageCheck, StorageStatus };
