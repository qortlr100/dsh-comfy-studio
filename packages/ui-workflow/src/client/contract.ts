// Types only: what the workflow view's modules share. The model (model.ts) turns the project
// state and the catalog into these shapes, the actions (actions.ts) change the project, and the
// React components draw the shapes and call the actions.

import type { WorkflowParam } from "@cs/comfy/workflow";
import type {
  CandidatesAnswer,
  ImportRunParams,
  ImportSavedParams,
  ReadinessAnswer,
  ServerRunsAnswer,
  ServerSavedAnswer,
} from "@cs/workflow/lookup-wire";
import type { Observable, ProjectFeed } from "@cs/ui-shell/service";
import type { LibraryActions } from "@cs/ui-library";
import type { WireCatalogEntry } from "@cs/api/wire";

/** The place a workflow runs on by default: the key of a catalog `graph` entry. */
export interface TargetKey {
  readonly provider: string;
  readonly target: string;
}

/** One workflow as the list and the detail draw it. */
export interface WorkflowEntry {
  /** The record that created the workflow; it names the workflow in every call. */
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly nodes: number;
  readonly fields: readonly WorkflowParam[];
  /** The workflow it is a variant of; null for none. */
  readonly parentId: string | null;
  /** The parent's name, when the parent is still in the project. */
  readonly parentName: string | null;
  readonly target: TargetKey | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** One place a run can go: a `graph` entry of the catalog. */
export interface TargetChoice {
  /** The string a `Select` carries: the key, encoded. */
  readonly value: string;
  readonly key: TargetKey;
  readonly label: string;
  /** The kind of server, as its provider names it; empty when not known. */
  readonly kind: string;
  /** Why its server did not answer; null when it did. */
  readonly problem: string | null;
}

/**
 * What the user has changed in one workflow and not saved. A null part is untouched. The draft
 * remembers what the workflow was when it began, so a change made elsewhere since is noticed.
 */
export interface Draft {
  readonly name: string | null;
  readonly description: string | null;
  /** The whole list of exposed fields. */
  readonly fields: readonly WorkflowParam[] | null;
  /** The workflow's `updated_at` when the draft began (or was last rebased on a save of ours). */
  readonly baseUpdatedAt: string;
}

/** A change of a draft: from the draft now (null: none) to the draft after. */
export type DraftUpdate = (draft: Draft | null) => Draft | null;

/** What a successful save left behind, read from the record the save returned. */
export interface SaveResult {
  /** The record the save wrote. */
  readonly record: string;
  /** The workflow's new `updated_at`: the record's creation time. */
  readonly updatedAt: string;
}

/** What a save sent: only the parts that changed. */
export interface WorkflowChange {
  readonly name?: string;
  readonly description?: string;
  readonly fields?: readonly WorkflowParam[];
  /** The new default place; null clears it. */
  readonly target?: TargetKey | null;
}

/**
 * A save of ours, kept until the project state shows it. The state arrives over the event stream
 * a moment after the save answers; until then the view draws the workflow as the save left it.
 */
export interface AheadSave extends SaveResult {
  /** The workflow's `updatedAt` the save was built on. */
  readonly from: string;
  readonly change: WorkflowChange;
}

/** One run form's state; every part is the user's own and survives switching workflows. */
export interface FormState {
  /** Values the user set, by field id. A seed field has one only while its seed is fixed. */
  readonly values: Readonly<Record<string, string | number | boolean>>;
  /** The asset the user picked for each media field, by field id. */
  readonly media: Readonly<Record<string, string>>;
  readonly count: number;
  readonly label: string;
  /** The run target the user chose (a `TargetChoice.value`); null: the workflow's own. */
  readonly target: string | null;
  /** The batch the last run started, for the confirmation line. */
  readonly started: StartedRun | null;
  /** What the server said would refuse the last run; empty when nothing did. */
  readonly problems: readonly string[];
}

/** A run the user started from this form. */
export interface StartedRun {
  readonly record: string;
  readonly name: string;
}

/** What a try to run came to: the server refused it, or the batch was started. */
export type RunOutcome =
  | { readonly kind: "refused"; readonly problems: readonly string[] }
  | { readonly kind: "started"; readonly run: StartedRun };

/** What one run call is made of. */
export interface RunRequest {
  readonly params: Readonly<Record<string, unknown>>;
  readonly inputs: readonly { role: string; ref: string }[];
  /** The batch's name, for the history line. */
  readonly name: string;
}

/** Another project, as the copy dialog lists it. */
export interface ProjectChoice {
  readonly id: string;
  readonly title: string;
}

/** A workflow of another project, as the copy dialog lists it. */
export interface ForeignWorkflow {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
}

/** One asset the run form can offer or show. */
export interface AssetView {
  readonly id: string;
  readonly name: string;
  readonly kind: "image" | "audio" | "video" | "file";
  readonly thumbUrl: string | null;
  readonly durationSec: number | null;
}

/**
 * What a read of a lookup route came to. A failure is quiet (no toast): the host may not have the
 * route (an older host answers 404), and the component says what it could not show where it sits.
 */
export type LookupResult<T> =
  | { readonly ok: true; readonly value: T }
  /** `message` is null when the host has no such route or gave no sentence. */
  | { readonly ok: false; readonly message: string | null };

/**
 * What the React components may do. Every action returns at once; a failure ends up in the
 * shell's toast (`csShell.reportFailure`), so a component never has to catch. A promise settles
 * when the request did.
 */
export interface WorkflowActions {
  /** Send a file and make a workflow of it (stage route, then `workflow.create`). @returns the workflow's id; null on failure. */
  importFile(this: void, file: File): Promise<string | null>;
  /** Save what changed (`workflow.update`). @returns what it left behind; null on failure. */
  update(this: void, entry: WorkflowEntry, change: WorkflowChange): Promise<SaveResult | null>;
  /** Delete the workflow (`workflow.delete`). */
  remove(this: void, entry: WorkflowEntry): Promise<boolean>;
  /** Copy a workflow of another project (`workflow.copy`). @returns the new workflow's id; null on failure. */
  copyFrom(this: void, project: string, workflow: string, name: string): Promise<string | null>;
  /** The other projects; null on failure (reported). */
  projects(this: void): Promise<ProjectChoice[] | null>;
  /** The workflows of another project; null on failure (reported). */
  workflowsOf(this: void, project: string): Promise<ForeignWorkflow[] | null>;
  /**
   * Ask the server what would refuse the run (`operation/check`) and, when nothing does, start it
   * (`gen.run`, a background operation: the answer is a pending record). The two calls are one
   * gesture: it stops when the open project changes between them.
   * @returns what came of it; null when a call failed (reported) or the user left the project.
   */
  startRun(this: void, request: RunRequest): Promise<RunOutcome | null>;
  /** The inputs of the workflow that could become exposed fields (`GET` candidates). */
  candidates(this: void, workflow: string): Promise<LookupResult<CandidatesAnswer>>;
  /** The runs a place remembers (`GET` server runs); `target` null lets the host pick the only place. */
  serverRuns(this: void, target: TargetKey | null): Promise<LookupResult<ServerRunsAnswer>>;
  /** What the workflow lacks on a place (`GET` readiness). */
  readiness(
    this: void,
    workflow: string,
    target: TargetKey | null,
  ): Promise<LookupResult<ReadinessAnswer>>;
  /**
   * Declare the family of one model file of a place (`POST` model family; `family` null removes the
   * declaration). A refusal is an outcome, not a toast: the readiness line shows its sentence.
   */
  declareFamily(this: void, request: DeclareFamilyRequest): Promise<DeclareFamilyOutcome>;
  /**
   * Make a workflow from a run a server remembers (`workflow.import_run`, as the user).
   * @returns the workflow's id; null on failure (reported).
   */
  importRun(this: void, params: ImportRunParams): Promise<string | null>;
  /** The workflows a place has saved (`GET` server saved); `target` null lets the host pick the only place. */
  serverSaved(this: void, target: TargetKey | null): Promise<LookupResult<ServerSavedAnswer>>;
  /**
   * Make a workflow from one a server has saved (`workflow.import_saved`, as the user). A refusal is
   * an outcome, not a toast: the dialog shows its sentence.
   */
  importSaved(this: void, params: ImportSavedParams): Promise<ImportSavedOutcome>;
  /** Cite this workflow in the chat composer (`@[name](cs:workflow/<id>)`). */
  cite(this: void, id: string, name: string): void;
  /** Jump to `cs-generation` focusing a started batch record. */
  openBatch(this: void, recordId: string): void;
}

/** A family declaration: the place the readiness answer carried, and the file as it gave it. */
export interface DeclareFamilyRequest {
  readonly target: TargetKey;
  readonly folder: string;
  readonly file: string;
  /** A family ID of the answer's choices; null removes the declaration. */
  readonly family: string | null;
}

/** What a declaration came to. */
export type DeclareFamilyOutcome =
  | { readonly kind: "done" }
  /** `message` is a Korean sentence for the refusal's code. */
  | { readonly kind: "failed"; readonly message: string };

/** What an import of a saved workflow came to. */
export type ImportSavedOutcome =
  /** `notes` are the sentences the conversion left (what it left out or filled in); often none. */
  | { readonly kind: "done"; readonly id: string; readonly notes: readonly string[] }
  /** `message` is the operation's own sentence (English, from the host). */
  | { readonly kind: "failed"; readonly message: string };

/** What this view's registration hands its React components. Built once in `apply`. */
export interface WorkflowInjected {
  actions: WorkflowActions;
  /** The shared library dialog's actions. */
  library: LibraryActions;
  /** Reach a component as `useProject` and `useCatalog`, taking a selector. */
  hooks: {
    project: Observable<ProjectFeed>;
    catalog: Observable<readonly WireCatalogEntry[] | null>;
  };
}
