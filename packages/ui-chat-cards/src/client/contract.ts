// Types only: what the chat cards' modules share. The model (model.ts) reads a tool result's
// meta and the project state into these shapes, the summary (summary.ts) turns a call's params
// into lines, and the React components draw the shapes and call the actions.
// Spec: docs/archive/PLAN_3-4.md.

import type { AssetKind } from "@cs/asset/types";
import type { RecordStatus } from "@cs/project/types";
import type { IssueSeverity, ReviewStage, ReviewVerdict } from "@cs/review/types";
import type { Observable, OperationInfo, ProjectFeed } from "@cs/ui-shell/service";
import type { TurnTails } from "./turn-tails.ts";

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
  /**
   * Whether the buttons show: the proposal is pending and belongs to the session the card is drawn in, or a child
   * session that one delegated to (`parent_session`).
   */
  readonly decidable: boolean;
  /** Where clicking "열기" jumps, or null when no target view applies. */
  readonly jump: ViewJump | null;
}

export type ToolCard = ResultCard | ProposalCard;

/**
 * Where one target of a review stands now, read from the live `review` slice:
 * - `open`: this review's `fail` or `needs_human` is still the target's verdict and nobody resolved it;
 * - `resolved`: this review's verdict was marked resolved (`review.resolve`);
 * - `superseded`: a later review covered the target;
 * - `settled`: this review's `pass` is still the target's verdict;
 * - `unknown`: the state does not hold the target (not read yet, another project open).
 */
export type ReviewTargetMark = "open" | "resolved" | "superseded" | "settled" | "unknown";

/** One issue of a reviewed target, ready to show. */
export interface ReviewCardIssue {
  readonly severity: IssueSeverity;
  readonly category: string;
  readonly detail: string;
  /** How to fix it; null when the review gave none. */
  readonly fix: string | null;
  readonly stage: ReviewStage;
}

/** One reviewed target. */
export interface ReviewCardItem {
  /** The target as stored (`cs:<kind>/<id>` or plain text). */
  readonly target: string;
  /**
   * This review's verdict of the target; null when the card does not know it: a card read from the state (a
   * delegated child's review) knows only the targets whose current verdict is still this review's.
   */
  readonly verdict: ReviewVerdict | null;
  /** The review's note; null when it gave none. */
  readonly note: string | null;
  readonly issues: readonly ReviewCardIssue[];
  readonly mark: ReviewTargetMark;
  /** Where clicking the target jumps; null for plain text and for a reference the state no longer holds. */
  readonly jump: ViewJump | null;
}

/**
 * The card of a `review.submit` call: the review as the call gave it, marked with where each target stands now. For a
 * review a delegated child made (its call is in the child's session, not in this chat), the card is read from the
 * `review` slice instead: what the state still holds of it.
 */
export interface ReviewCard {
  readonly kind: "review";
  /** The `review.submit` record. */
  readonly record: string;
  /** The operation's Korean label, or its name when it has none. */
  readonly label: string;
  /** The overall verdict, computed from the items (for a card read from the state, the slice's verdict). */
  readonly verdict: ReviewVerdict;
  /** How many items have each verdict; for a card read from the state, of the items whose verdict it knows. */
  readonly counts: Readonly<Record<ReviewVerdict, number>>;
  /** The review's summary; null when it gave none. */
  readonly summary: string | null;
  readonly items: readonly ReviewCardItem[];
}

/**
 * What the chat of a session draws of the sessions it delegated to (subagent children), after its last turn: their
 * pending proposals, which the user decides here, and their latest reviews.
 */
export interface DelegatedTail {
  /** The pending proposals whose `parent_session` is this chat's session, oldest first. */
  readonly proposals: readonly ProposalCard[];
  /** The latest reviews whose `parent_session` is this chat's session, newest last. */
  readonly reviews: readonly ReviewCard[];
}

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
  /**
   * Mark one review target resolved as the user (`review.resolve` through the view API). Resolves true when the
   * call ran, false when it was refused (the failure went to the shell's toast) or when a call for the same target was
   * still on its way (no request is made then).
   */
  resolveReview(this: void, target: string): Promise<boolean>;
}

/** What the registrations hand the React components. Built once in `apply`. */
export interface ChatCardsInjected {
  actions: ChatCardActions;
  /** Where the tails of closed turns say which turns they draw (turn-tails.ts). */
  turnTails: TurnTails;
  /** Reach a component as `useProject`, `useOperations` and `useLastTurns`, each taking a selector. */
  hooks: {
    project: Observable<ProjectFeed>;
    operations: Observable<readonly OperationInfo[]>;
    /** Each chat session's highest drawn closed turn. */
    lastTurns: Observable<ReadonlyMap<string, number>>;
  };
}
