// Types only: what this view's modules share. The model (model.ts) turns the project state into
// these shapes, the actions (actions.ts) change the project, and the React components draw the
// shapes and call the actions. Spec: docs/archive/PLAN_3-3.md "생성 — @cs/ui-generation".

import type { WireCatalogEntry } from "@cs/api/wire";
import type { AssetKind, AssetReview } from "@cs/asset/types";
import type { FieldValue } from "@cs/generation/types";
import type { Observable, OperationInfo, ProgressMap, ProjectFeed } from "@cs/ui-shell/service";
import type { WorkflowTarget } from "@cs/workflow/types";

/** How far an unfinished batch has got, ready to draw: what is known of its progress, and nothing else. */
export interface ProgressLine {
  /** What the batch is working on now (a node's title); null when it does not say. */
  readonly label: string | null;
  /** The step the work is at; null when none is reported. `fraction` is null when `max` is not above zero. */
  readonly step: {
    readonly value: number;
    readonly max: number;
    readonly fraction: number | null;
  } | null;
  /** Which run of a batch of several this is; null for a single run. */
  readonly part: { readonly index: number; readonly count: number } | null;
}

/** What a batch's state is called on screen: a finished record that was stopped reads `stopped`. */
export type BatchStatus = "pending" | "running" | "done" | "failed" | "stopped";

/** What a batch is: a workflow run (`gen.run`), a speech synthesis or an external image generation. */
export type BatchKind = "workflow" | "speech" | "image";

/** The list's filter: every batch, those not finished, those with outputs to review, those that failed. */
export type BatchFilter = "all" | "active" | "reviewable" | "failed";

/** One output of a run, joined with the asset's file and its review state. */
export interface BatchOutput {
  readonly id: string;
  readonly name: string;
  readonly mime: string;
  readonly kind: AssetKind;
  readonly url: string;
  readonly thumbUrl: string | null;
  readonly durationSec: number | null;
  /** The asset's review state in the library; null when the asset is not in the library (deleted). */
  readonly review: AssetReview | null;
}

/** One run of a batch. */
export interface BatchRun {
  /** 1-based position in the batch. */
  readonly index: number;
  readonly seeds: Readonly<Record<string, number>>;
  readonly outputs: readonly BatchOutput[];
  readonly error: { readonly code: string; readonly message: string } | null;
}

/** One media input of the request: the field it filled and the asset. */
export interface BatchMedia {
  /** The field id (`<node>.<input>`); null when the record names no field for this input. */
  readonly field: string | null;
  readonly asset: string;
  /** The asset's file when the state lists it. */
  readonly output: BatchOutput | null;
}

/** What it takes to run a batch again: the params and the inputs of its record, as the state has them. */
export interface RerunCall {
  readonly params: Readonly<Record<string, unknown>>;
  readonly inputs: readonly { role: string; ref: string }[];
}

/** Why a batch cannot be run again. */
export type RerunBlock = "cut" | "media" | "workflow" | "target" | "untargeted" | "defaults";

/** One batch: a `gen.run`, `speech.synthesize` or `image.generate` record read as the screen needs it. */
export interface Batch {
  /** The record id. */
  readonly id: string;
  readonly kind: BatchKind;
  /** The text a speech batch speaks or the prompt an image batch drew; null for a workflow batch. */
  readonly text: string | null;
  /** The batch's own name (the `label` param) when it has one. */
  readonly label: string | null;
  /** The workflow id; empty for a speech or image batch. */
  readonly workflow: string;
  /** The workflow's name when the batch ran (the report); null before a report exists. */
  readonly workflowName: string | null;
  /** The entry the batch ran on: the request's, else the report's; null when neither names it. */
  readonly target: WorkflowTarget | null;
  readonly status: BatchStatus;
  /** The runs asked for. */
  readonly count: number;
  readonly createdAt: string;
  readonly actor: "user" | "agent" | "system";
  /** The record's error message; null unless it failed or was stopped. */
  readonly errorMessage: string | null;
  /** True when a stop ended the batch before every run was done. */
  readonly stopped: boolean;
  /** What the report warned about before the batch ran (values that do not suit a model's family); never blocks. */
  readonly warnings: readonly string[];
  readonly runs: readonly BatchRun[];
  /** Every output of every run, in order. */
  readonly outputs: readonly BatchOutput[];
  /** The values the batch ran with: the report's, else the request's. */
  readonly values: Readonly<Record<string, FieldValue>>;
  /** The field ids the request itself gave a value for (the rest came from the workflow's defaults). */
  readonly requested: readonly string[];
  readonly media: readonly BatchMedia[];
  /** What to send to run it again; null when it cannot be rebuilt from the state (see `rerunBlock`). */
  readonly rerun: RerunCall | null;
  /** Why `rerun` is null; null when it is not. */
  readonly rerunBlock: "cut" | "media" | "untargeted" | null;
}

/** What the view's actions may do. Every action returns at once; a failure ends up in the shell's toast. */
export interface GenerationActions {
  /** Adopt or hold assets (`asset.review`), one call for all of them. Resolves with whether it was accepted. */
  review(this: void, ids: readonly string[], review: "adopted" | "held"): Promise<boolean>;
  /** Stop a record that has not finished. */
  cancel(this: void, record: string): Promise<boolean>;
  /**
   * Run a batch again (`gen.run`): the server's checks first. Resolves with the new record's id, or with the
   * sentences that refuse it (empty when the call itself failed and the toast said why).
   */
  rerun(
    this: void,
    call: RerunCall,
  ): Promise<{ ok: true; record: string } | { ok: false; problems: string[] }>;
  /** Cite a batch record in the chat composer (`@[title](cs:record/<id>)`). */
  cite(this: void, id: string, label: string): void;
  /** Jump to `cs-gallery` focusing a generated output asset. */
  openAsset(this: void, assetId: string): void;
  /** Jump to `cs-workflow` focusing the batch's source workflow template. */
  openWorkflow(this: void, workflowId: string): void;
  /**
   * Start a speech synthesis or an image generation as the user: the server's checks first, then the run. Resolves
   * with the pending record's id, or with the sentences that refuse it (empty when the call itself failed and the
   * toast said why).
   */
  start(this: void, call: StartCall): Promise<StartOutcome>;
}

/** A call of `speech.synthesize` or `image.generate`. */
export interface StartCall {
  readonly kind: "speech" | "image";
  readonly params: Readonly<Record<string, unknown>>;
  readonly inputs: readonly { role: string; ref: string }[];
}

/** The answer of {@link GenerationActions.start}. */
export type StartOutcome = { ok: true; record: string } | { ok: false; problems: string[] };

/** What the registration hands the React components. Built once in `apply`. */
export interface GenerationInjected {
  actions: GenerationActions;
  /** Reach a component as `useProject`, `useProgress` and `useCatalog`, each taking a selector. */
  hooks: {
    project: Observable<ProjectFeed>;
    progress: Observable<ProgressMap>;
    catalog: Observable<readonly WireCatalogEntry[] | null>;
    operations: Observable<readonly OperationInfo[]>;
  };
}
