// The review card's model (`review.submit`): the review as the call's arguments gave it, normalized the way the host
// stores it, and where each target stands in the live `review` slice. Pure. A `review.submit` record is outside the
// history, so the state's record list does not hold it; its items come from the call. Spec: docs/archive/PLAN_8-0.md "화면".

import type { WireState } from "@cs/api/wire";
import {
  ISSUE_SEVERITIES,
  REVIEW_OPERATIONS,
  REVIEW_STAGES,
  REVIEW_VERDICTS,
  normalizeTarget,
  overallVerdict,
  targetKey,
  verdictCounts,
  type IssueSeverity,
  type ReviewStage,
  type ReviewVerdict,
} from "@cs/review/types";
import type { OperationInfo } from "@cs/ui-shell/service";
import type {
  ReviewCard,
  ReviewCardIssue,
  ReviewCardItem,
  ReviewTargetMark,
  ToolMeta,
} from "./contract.ts";
import { referenceJumpOf } from "./jump.ts";
import { strings } from "./strings.ts";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isVerdict(value: unknown): value is ReviewVerdict {
  return REVIEW_VERDICTS.some((verdict) => verdict === value);
}

function isSeverity(value: unknown): value is IssueSeverity {
  return ISSUE_SEVERITIES.some((severity) => severity === value);
}

function isStage(value: unknown): value is ReviewStage {
  return REVIEW_STAGES.some((stage) => stage === value);
}

/** A trimmed text, or null for anything else and for an empty text. */
function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function readIssue(value: unknown): ReviewCardIssue | null {
  if (!isObject(value)) return null;
  const { severity, category, detail, fix, root_stage: stage } = value;
  const categoryText = text(category);
  const detailText = text(detail);
  if (!isSeverity(severity) || !isStage(stage) || categoryText === null || detailText === null) {
    return null;
  }
  return { severity, category: categoryText, detail: detailText, fix: text(fix), stage };
}

/** One item of the call, before its mark: what the review said. */
export type ReviewArgItem = Omit<ReviewCardItem, "mark" | "jump" | "verdict"> & {
  readonly verdict: ReviewVerdict;
};

/**
 * Read the items of a `review.submit` call's arguments.
 * @param value - the `items` argument; anything.
 * @returns the items the host would store (targets normalized, texts trimmed, malformed issues and items dropped);
 *   null when none is readable.
 */
export function readReviewItems(value: unknown): ReviewArgItem[] | null {
  if (!Array.isArray(value)) return null;
  const entries: unknown[] = value;
  const items: ReviewArgItem[] = [];
  for (const entry of entries) {
    if (!isObject(entry)) continue;
    const target = typeof entry["target"] === "string" ? normalizeTarget(entry["target"]) : "";
    const verdict = entry["verdict"];
    if (target === "" || !isVerdict(verdict)) continue;
    const rawIssues: unknown = entry["issues"];
    const issues = Array.isArray(rawIssues)
      ? rawIssues.flatMap((issue: unknown) => {
          const read = readIssue(issue);
          return read === null ? [] : [read];
        })
      : [];
    items.push({ target, verdict, note: text(entry["note"]), issues });
  }
  return items.length === 0 ? null : items;
}

/**
 * Where one target of a review stands in the state.
 * @param state - the project state, or null before the first read.
 * @param record - the `review.submit` record.
 * @param target - the target as stored.
 * @returns the mark (see {@link ReviewTargetMark}).
 */
export function targetMarkOf(
  state: WireState | null,
  record: string,
  target: string,
): ReviewTargetMark {
  const current = state?.components.review?.targets[targetKey(target)];
  if (current === undefined) return "unknown";
  if (current.review !== record) return "superseded";
  if (current.resolved_by !== undefined) return "resolved";
  return current.verdict === "pass" ? "settled" : "open";
}

/**
 * The card of a `review.submit` call.
 * @param meta - the tool result's meta.
 * @param args - the call's `summary` and `items` arguments.
 * @param state - the project state, or null before the first read.
 * @param operations - the registered operations, for the label.
 * @returns the card; null when the call's items cannot be read (the generic result card draws it then).
 */
export function reviewCardOf(
  meta: ToolMeta,
  args: { summary: unknown; items: unknown },
  state: WireState | null,
  operations: readonly OperationInfo[],
): ReviewCard | null {
  const read = readReviewItems(args.items);
  if (read === null || meta.record === "") return null;
  const items: ReviewCardItem[] = read.map((item) => ({
    ...item,
    mark: targetMarkOf(state, meta.record, item.target),
    jump: referenceJumpOf(item.target, state),
  }));
  return {
    kind: "review",
    record: meta.record,
    label: operations.find((info) => info.name === meta.operation)?.label ?? meta.operation,
    verdict: overallVerdict(read),
    counts: verdictCounts(read),
    summary: text(args.summary),
    items,
  };
}

/** How many reviews of the sessions a chat delegated to the chat draws. */
export const DELEGATED_REVIEWS_SHOWN = 3;

/**
 * The card of a review read from the `review` slice, for a review whose call is not in this chat (a delegated child
 * made it). The slice keeps each target's latest verdict only: a target whose current verdict is this review's gets
 * its full row; a target a later review covered gets a row with its name only (`superseded`, verdict unknown).
 * @param state - the project state, or null before the first read.
 * @param review - the `review.submit` record.
 * @param operations - the registered operations, for the label.
 * @returns the card; null when the slice does not list the review.
 */
export function reviewCardFromState(
  state: WireState | null,
  review: string,
  operations: readonly OperationInfo[],
): ReviewCard | null {
  const slice = state?.components.review;
  const entry = slice?.reviews.find((candidate) => candidate.id === review);
  if (slice === undefined || entry === undefined) return null;
  const items: ReviewCardItem[] = [];
  const seen = new Set<string>();
  for (const target of entry.targets) {
    const key = targetKey(target);
    if (seen.has(key)) continue;
    seen.add(key);
    const current = slice.targets[key];
    const jump = referenceJumpOf(target, state);
    if (current === undefined || current.review !== review) {
      items.push({
        target,
        verdict: null,
        note: null,
        issues: [],
        mark: current === undefined ? "unknown" : "superseded",
        jump,
      });
      continue;
    }
    items.push({
      target: current.target,
      verdict: current.verdict,
      note: text(current.note),
      issues: current.issues.map((issue) => ({
        severity: issue.severity,
        category: issue.category,
        detail: issue.detail,
        fix: text(issue.fix),
        stage: issue.root_stage,
      })),
      mark: targetMarkOf(state, review, current.target),
      jump,
    });
  }
  const known = items.flatMap((item) => (item.verdict === null ? [] : [{ verdict: item.verdict }]));
  return {
    kind: "review",
    record: review,
    label:
      operations.find((info) => info.name === REVIEW_OPERATIONS.submit)?.label ??
      REVIEW_OPERATIONS.submit,
    verdict: entry.verdict,
    counts: verdictCounts(known),
    summary: text(entry.summary),
    items,
  };
}

/**
 * The latest reviews of the sessions a chat delegated to: the reviews whose `parent_session` is the chat's session.
 * @param state - the project state, or null before the first read.
 * @param sessionId - the chat session.
 * @param operations - the registered operations, for the label.
 * @returns the cards of the last {@link DELEGATED_REVIEWS_SHOWN} of them, newest last.
 */
export function delegatedReviewsOf(
  state: WireState | null,
  sessionId: string,
  operations: readonly OperationInfo[],
): ReviewCard[] {
  const reviews = state?.components.review?.reviews ?? [];
  return reviews
    .filter((review) => review.parent_session === sessionId && review.session !== sessionId)
    .slice(-DELEGATED_REVIEWS_SHOWN)
    .flatMap((review) => reviewCardFromState(state, review.id, operations) ?? []);
}

/**
 * @param counts - a review's counts.
 * @returns "통과 1 · 반려 2": the verdicts that occur, in the order pass, fail, needs_human.
 */
export function countsText(counts: Readonly<Record<ReviewVerdict, number>>): string {
  return REVIEW_VERDICTS.filter((verdict) => counts[verdict] > 0)
    .map((verdict) => strings.review.count(strings.review.verdict[verdict], counts[verdict]))
    .join(strings.review.countSeparator);
}
