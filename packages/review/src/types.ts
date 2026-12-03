/**
 * Client-safe types, constants and pure helpers of the review feature component (`@cs/review`). Imports no host module
 * and no third-party value, so browser bundles may import `@cs/review/types` as values. Contract: docs/archive/PLAN_8-0.md
 * "계약".
 *
 * @module @cs/review/types
 */
import type { RecordId, SessionId } from "@cs/project/types";

/** The component key, operation prefix and state slice key. */
export const REVIEW_COMPONENT = "review";

/** Operation names of `@cs/review`. */
export const REVIEW_OPERATIONS = {
  submit: "review.submit",
  resolve: "review.resolve",
  list: "review.list",
} as const;

/** The verdicts of one reviewed target. */
export const REVIEW_VERDICTS = ["pass", "fail", "needs_human"] as const;

/** The stages an issue can come from; an earlier stage comes first. */
export const REVIEW_STAGES = ["story", "direction", "production"] as const;

/** The severities of one issue, worst first. */
export const ISSUE_SEVERITIES = ["critical", "major", "minor"] as const;

/** Input limits and the sizes of the slice, the summary and the list. */
export const REVIEW_LIMITS = {
  items: 50,
  issuesPerItem: 20,
  targetChars: 200,
  noteChars: 1000,
  summaryChars: 2000,
  categoryChars: 60,
  detailChars: 2000,
  fixChars: 2000,
  reviewsKept: 200,
  summaryTargets: 10,
  listReviews: 20,
} as const;

/** One verdict. */
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];
/** One root stage. */
export type ReviewStage = (typeof REVIEW_STAGES)[number];
/** One issue severity. */
export type IssueSeverity = (typeof ISSUE_SEVERITIES)[number];

/** One problem found in a target, with the stage whose work caused it. */
export interface ReviewIssue {
  severity: IssueSeverity;
  category: string;
  detail: string;
  fix?: string;
  root_stage: ReviewStage;
}

/** One reviewed target. */
export interface ReviewItem {
  /** A `cs:<kind>/<id>` reference or free text such as "shot 3". */
  target: string;
  verdict: ReviewVerdict;
  note?: string;
  issues: ReviewIssue[];
}

/** `review.submit`'s params. A `fail` item has at least one issue; a `pass` item has none. */
export interface ReviewSubmitParams {
  summary?: string;
  items: ReviewItem[];
}

/** The report of a `review.submit` record. `verdict` is computed from the items. */
export interface ReviewSubmitReport {
  verdict: ReviewVerdict;
  counts: Record<ReviewVerdict, number>;
  summary?: string;
  items: ReviewItem[];
}

/** `review.resolve`'s params. */
export interface ReviewResolveParams {
  targets: string[];
  note?: string;
}

/** The report of a `review.resolve` record: the targets it marked resolved, as stored. */
export interface ReviewResolveReport {
  targets: string[];
  note?: string;
}

/** One target in `review.list`'s report. */
export interface ReviewListTarget {
  target: string;
  review: RecordId;
  verdict: ReviewVerdict;
  note?: string;
  issues: ReviewIssue[];
}

/** The report of `review.list` (a read). */
export interface ReviewListReport {
  /** The open rejections by root stage, earlier stage first; a target sits under each stage one of its issues names. */
  open: Record<ReviewStage, ReviewListTarget[]>;
  /** The targets whose current verdict is `needs_human` and that are not resolved. */
  needs_human: ReviewListTarget[];
  /** The last `listReviews` reviews, newest first, without the sessions that made them. */
  recent: Array<Omit<ReviewSlice["reviews"][number], "session" | "parent_session">>;
}

/** The current verdict of one target: the one of the last review that covered it. */
export interface ReviewTargetState {
  target: string;
  review: RecordId;
  verdict: ReviewVerdict;
  note?: string;
  issues: ReviewIssue[];
  /** The `review.resolve` record that resolved it. A later review of the target drops it. */
  resolved_by?: RecordId;
}

/** The `review` state slice. */
export interface ReviewSlice {
  /**
   * The last `reviewsKept` reviews, oldest first: record ID, overall verdict, summary, targets, and who made it: the
   * record's chat session and, for a session a delegation started, the top session of the delegation chain (both
   * from the record's origin; absent when the record has none, and in slices of records written before they existed).
   */
  reviews: Array<{
    id: RecordId;
    verdict: ReviewVerdict;
    summary?: string;
    targets: string[];
    at: string;
    session?: SessionId;
    parent_session?: SessionId;
  }>;
  /** Target key (`t:` + NFC, trim, lower case; see {@link targetKey}) → current verdict. */
  targets: Record<string, ReviewTargetState>;
}

declare module "@cs/project/types" {
  interface ComponentStates {
    /** Absent while `@cs/review` is not loaded. */
    review?: ReviewSlice;
  }
}

/** A whole citation `@[label](cs:<kind>/<id>)`, as a chat mention writes it. */
const MENTION = /^@\[[^\]]*\]\((cs:[^)\s]+)\)$/u;

/**
 * The stored form of a target: trimmed and NFC-normalized, and for a whole chat mention `@[label](cs:<kind>/<id>)` its
 * URI `cs:<kind>/<id>`.
 * @param text - a target as given.
 * @returns the stored form.
 */
export function normalizeTarget(text: string): string {
  const trimmed = text.normalize("NFC").trim();
  const mention = MENTION.exec(trimmed);
  return mention?.[1] ?? trimmed;
}

/** What every target key starts with; see {@link targetKey}. */
export const TARGET_KEY_PREFIX = "t:";

/**
 * The key a target is tracked under: {@link TARGET_KEY_PREFIX} and its stored form ({@link normalizeTarget}) in lower
 * case. The prefix keeps a free-text target such as `__proto__` or `constructor` from naming a member of
 * `Object.prototype`: assigning `targets["__proto__"]` would set the dictionary's prototype instead of an entry (the
 * verdict would vanish from listings and from JSON), and reading `targets["constructor"]` would find an inherited
 * function. Every read and write of `ReviewSlice.targets` goes through this function.
 * @param target - a target as given or as stored.
 * @returns the key.
 */
export function targetKey(target: string): string {
  return `${TARGET_KEY_PREFIX}${normalizeTarget(target).toLowerCase()}`;
}

/**
 * The thing a reference target names.
 * @param target - a stored target.
 * @returns the kind and the decoded ID of a `cs:<kind>/<id>` target, as the citation grammar of `@cs/project/grammar`
 *   reads it; null for free text, a URI without both parts, and an ID with a malformed escape.
 */
export function targetReference(target: string): { kind: string; id: string } | null {
  if (!target.startsWith("cs:")) return null;
  const slash = target.indexOf("/");
  if (slash < 0) return null;
  const kind = target.slice("cs:".length, slash);
  let id: string;
  try {
    id = decodeURIComponent(target.slice(slash + 1));
  } catch {
    return null;
  }
  return kind === "" || id === "" ? null : { kind, id };
}

/**
 * The overall verdict of a review: `fail` when any item fails, else `needs_human` when any item needs a person, else
 * `pass`.
 * @param items - the items, or anything with their verdicts.
 * @returns the verdict.
 */
export function overallVerdict(items: readonly Pick<ReviewItem, "verdict">[]): ReviewVerdict {
  if (items.some((item) => item.verdict === "fail")) return "fail";
  if (items.some((item) => item.verdict === "needs_human")) return "needs_human";
  return "pass";
}

/**
 * @param items - the items, or anything with their verdicts.
 * @returns how many items have each verdict.
 */
export function verdictCounts(
  items: readonly Pick<ReviewItem, "verdict">[],
): Record<ReviewVerdict, number> {
  const counts: Record<ReviewVerdict, number> = { pass: 0, fail: 0, needs_human: 0 };
  for (const item of items) counts[item.verdict] += 1;
  return counts;
}

/**
 * @param state - the current verdict of one target.
 * @returns whether it is an open `fail` or `needs_human` verdict: not `pass` and not resolved.
 */
export function isUnresolved(state: ReviewTargetState): boolean {
  return state.verdict !== "pass" && state.resolved_by === undefined;
}

/**
 * The open rejections by root stage, earlier stage first: each unresolved `fail` target is listed under every stage
 * one of its issues names, once per stage, in the order the slice holds the targets. 8-1's stage guard and the agent
 * summary read it.
 * @param slice - the `review` slice.
 * @returns the stored targets per stage.
 */
export function openIssueTargets(slice: ReviewSlice): Record<ReviewStage, string[]> {
  const out: Record<ReviewStage, string[]> = { story: [], direction: [], production: [] };
  for (const state of Object.values(slice.targets)) {
    if (state.verdict !== "fail" || !isUnresolved(state)) continue;
    for (const stage of REVIEW_STAGES) {
      if (state.issues.some((issue) => issue.root_stage === stage)) out[stage].push(state.target);
    }
  }
  return out;
}

/**
 * @param slice - the `review` slice.
 * @returns the stored targets whose current verdict is an unresolved `needs_human`, in slice order.
 */
export function needsHumanTargets(slice: ReviewSlice): string[] {
  return Object.values(slice.targets)
    .filter((state) => state.verdict === "needs_human" && isUnresolved(state))
    .map((state) => state.target);
}
