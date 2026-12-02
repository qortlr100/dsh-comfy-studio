// Types only: what the chat cards' modules share. The model (model.ts) reads a tool result's
// meta and the project state into these shapes, the summary (summary.ts) turns a call's params
// into lines, and the React components draw the shapes and call the actions.
// Spec: docs/archive/PLAN_3-4.md.

import type { AssetKind } from "@cs/asset/types";
import type { RecordStatus } from "@cs/project/types";
import type { Observable, OperationInfo, ProjectFeed } from "@cs/ui-shell/service";

/** One output in a tool result's meta. */
export interface ToolOutput {
  readonly role: string;
  readonly assetId: string;
  readonly mime: string;
  readonly url: string;
}

/**
 * What one of our operation tools put in its result for the browser (`block.meta`), after
 * validation. The host writes `{ record, tool, status, outputs, cs_seen? }`
 * (`@cs/project` agent-tools.ts); `tool` there is the operation name.
 */
export interface ToolMeta {
  /** The record of the call, or the proposal (`proj.propose` record) when `status` is `proposed`; empty for a read. */
  readonly record: string;
  /** The operation name, such as `asset.delete`. */
  readonly operation: string;
  /** A record status, or `proposed`. */
  readonly status: string;
  readonly outputs: readonly ToolOutput[];
}

/** A file a card draws as a thumbnail. */
export interface CardAsset {
  readonly id: string;
  /** The file name; the asset id when the project state does not list the file. */
  readonly name: string;
  readonly mime: string;
  readonly kind: AssetKind;
  /** The URL that serves the bytes. */
  readonly url: string;
  /** The URL of the small preview; null when there is none. */
  readonly thumbUrl: string | null;
  /** Whether the asset is currently in the project's asset library (`components.asset.items`). */
  readonly inLibrary: boolean;
}

/** One-shot focus destination for `ShellService.openView`. */
export interface ViewJump {
  readonly viewId: string;
  readonly target: Readonly<Record<string, unknown>>;
}

/** One line of a call's summary: what a param is and its value, both ready to show. */
export interface SummaryLine {
  readonly label: string;
  readonly value: string;
}

/** A call that ran (or is running, or waits to run). */
export interface ResultCard {
  readonly kind: "result";
  /** The record of the call; empty for a read. */
  readonly record: string;
  readonly operation: string;
  /** The operation's Korean label, or its name when it has none. */
  readonly label: string;
  /**
   * The record's status in the current project state; when the state does not hold the record
   * (`live` false), the status the tool result carried.
   */
  readonly status: RecordStatus;
  /** Whether the current project state holds the record (false after an undo, or before the first read). */
  readonly live: boolean;
  readonly outputs: readonly CardAsset[];
  /** The failure's message; null unless the record failed. */
  readonly error: string | null;
  /** Where clicking "열기" jumps, or null when no target view applies. */
  readonly jump: ViewJump | null;
}

/** A call the agent proposed and the user decides. */
export interface ProposalCard {
  readonly kind: "proposal";
  /** The proposal: the id of its `proj.propose` record. */
  readonly id: string;
  readonly operation: string;
  /** The operation's Korean label, or its name when it has none. */
  readonly label: string;
  /** The agent's reason (the proposal's `intent`); empty when unknown. */
  readonly reason: string;
  /**
   * `pending`, `accepted` or `rejected` from the current project state; `unknown` when the
   * state does not hold the proposal (another project is open, or the state is not read yet).
   */
  readonly status: "pending" | "accepted" | "rejected" | "unknown";
  /** The assets among the proposed call's inputs. */
  readonly inputs: readonly CardAsset[];
  /** What the call would do, from its params. */
  readonly lines: readonly SummaryLine[];
  /** The call the accepted proposal ran; null otherwise. */
  readonly result: ResultCard | null;
  /** Whether the buttons show: the proposal is pending and belongs to the session the card is drawn in. */
  readonly decidable: boolean;
  /** Where clicking "열기" jumps, or null when no target view applies. */
  readonly jump: ViewJump | null;
}

export type ToolCard = ResultCard | ProposalCard;

/** What follows a finished turn: its proposals, and the assets its calls made. */
export interface TurnTail {
  /** The proposals the agent made in the turn, oldest first. */
  readonly proposals: readonly ProposalCard[];
  /** The outputs of the records the turn's calls wrote, oldest first, each asset once. */
  readonly outputs: readonly CardAsset[];
}

/**
 * What the React components may do. `decide` returns at once; a failure ends up in the shell's
 * toast, so a component never has to catch. The promise settles when the request did, with
 * whether it succeeded.
 */
export interface ChatCardActions {
  /** Accept or reject a proposal as the user (`POST /api/cs/proposal/decide`). */
  decide(this: void, proposal: string, decision: "accept" | "reject"): Promise<boolean>;
  /** Open one library asset's detail in the gallery view. */
  openAsset(this: void, assetId: string): void;
  /** Focus a center view target from a card's action button. */
  openTarget(this: void, jump: ViewJump): void;
}

/** What the registrations hand the React components. Built once in `apply`. */
export interface ChatCardsInjected {
  actions: ChatCardActions;
  /** Reach a component as `useProject` and `useOperations`, each taking a selector. */
  hooks: {
    project: Observable<ProjectFeed>;
    operations: Observable<readonly OperationInfo[]>;
  };
}
