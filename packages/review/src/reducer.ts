/**
 * Reducer and agent summary of `@cs/review`. Both of its writing operations are outside the history, so this reducer
 * gets their records after the history, in write order: each `review.submit` makes its targets' current verdicts
 * (dropping an earlier resolution) and joins the capped list of reviews; each `review.resolve` marks targets resolved.
 * Contract: docs/archive/PLAN_8-0.md "계약", "연산".
 *
 * @module @cs/review/reducer
 */
import type { ProjectRecord, Reducer } from "@cs/project/types";
import { z as zod } from "zod";
import {
  ISSUE_SEVERITIES,
  REVIEW_LIMITS,
  REVIEW_OPERATIONS,
  REVIEW_STAGES,
  REVIEW_VERDICTS,
  isUnresolved,
  needsHumanTargets,
  openIssueTargets,
  targetKey,
  type ReviewSlice,
  type ReviewStage,
  type ReviewTargetState,
} from "./types.ts";

// The reports are ours, but they are read back from disk: check their shape before trusting them.
const issueSchema = zod.object({
  severity: zod.enum(ISSUE_SEVERITIES),
  category: zod.string(),
  detail: zod.string(),
  fix: zod.string().optional(),
  root_stage: zod.enum(REVIEW_STAGES),
});

const submitReportSchema = zod.object({
  verdict: zod.enum(REVIEW_VERDICTS),
  summary: zod.string().optional(),
  items: zod.array(
    zod.object({
      target: zod.string(),
      verdict: zod.enum(REVIEW_VERDICTS),
      note: zod.string().optional(),
      issues: zod.array(issueSchema),
    }),
  ),
});

const resolveReportSchema = zod.object({ targets: zod.array(zod.string()) });

/** @returns the slice before any record. */
export function initialSlice(): ReviewSlice {
  return { reviews: [], targets: {} };
}

function applySubmit(slice: ReviewSlice, record: ProjectRecord): ReviewSlice {
  const parsed = submitReportSchema.safeParse(record.report);
  if (!parsed.success) return slice;
  const report = parsed.data;
  const targets: Record<string, ReviewTargetState> = { ...slice.targets };
  for (const item of report.items) {
    const key = targetKey(item.target);
    // A later review moves the target to the end, so the slice keeps targets in the order they were last reviewed.
    delete targets[key];
    targets[key] = {
      target: item.target,
      review: record.id,
      verdict: item.verdict,
      ...(item.note === undefined ? {} : { note: item.note }),
      issues: item.issues.map((issue) => ({
        severity: issue.severity,
        category: issue.category,
        detail: issue.detail,
        ...(issue.fix === undefined ? {} : { fix: issue.fix }),
        root_stage: issue.root_stage,
      })),
    };
  }
  const reviews = [
    ...slice.reviews,
    {
      id: record.id,
      verdict: report.verdict,
      ...(report.summary === undefined ? {} : { summary: report.summary }),
      targets: report.items.map((item) => item.target),
      at: record.finished_at ?? record.created_at,
      ...(record.session === null ? {} : { session: record.session }),
      ...(record.parent_session === undefined ? {} : { parent_session: record.parent_session }),
    },
  ].slice(-REVIEW_LIMITS.reviewsKept);
  return { reviews, targets };
}

function applyResolve(slice: ReviewSlice, record: ProjectRecord): ReviewSlice {
  const parsed = resolveReportSchema.safeParse(record.report);
  if (!parsed.success) return slice;
  let targets: Record<string, ReviewTargetState> | null = null;
  for (const target of parsed.data.targets) {
    const key = targetKey(target);
    const current = slice.targets[key];
    if (current === undefined || !isUnresolved(current)) continue;
    targets ??= { ...slice.targets };
    targets[key] = { ...current, resolved_by: record.id };
  }
  return targets === null ? slice : { reviews: slice.reviews, targets };
}

/** The agent summary's view of a list cut to `summaryTargets`. */
function cut(list: readonly string[]): { shown: string[]; more: number } {
  return {
    shown: list.slice(0, REVIEW_LIMITS.summaryTargets),
    more: Math.max(0, list.length - REVIEW_LIMITS.summaryTargets),
  };
}

/** The fields `review` adds to the project summary; empty when nothing is open. */
export type ReviewSummary = {
  /** Open rejections by root stage (only stages that have one); `more` counts the targets cut from a stage. */
  open_review_issues?: Partial<Record<ReviewStage, string[]>> & {
    more?: Partial<Record<ReviewStage, number>>;
  };
  /** Unresolved `needs_human` targets; `more` counts the ones cut. */
  needs_human_reviews?: { targets: string[]; more?: number };
};

/**
 * @param slice - the `review` slice.
 * @returns the summary fields; a field is left out when it would be empty.
 */
export function reviewSummary(slice: ReviewSlice): ReviewSummary {
  const open = openIssueTargets(slice);
  const stages: Partial<Record<ReviewStage, string[]>> = {};
  const more: Partial<Record<ReviewStage, number>> = {};
  for (const stage of REVIEW_STAGES) {
    if (open[stage].length === 0) continue;
    const { shown, more: rest } = cut(open[stage]);
    stages[stage] = shown;
    if (rest > 0) more[stage] = rest;
  }
  const summary: ReviewSummary = {};
  if (Object.keys(stages).length > 0) {
    summary.open_review_issues = { ...stages, ...(Object.keys(more).length > 0 ? { more } : {}) };
  }
  const human = cut(needsHumanTargets(slice));
  if (human.shown.length > 0) {
    summary.needs_human_reviews = {
      targets: human.shown,
      ...(human.more > 0 ? { more: human.more } : {}),
    };
  }
  return summary;
}

/** Reducer of the `review` state slice. */
export const reviewReducer: Reducer<"review"> = {
  initial: initialSlice,
  reduce(slice, record) {
    const current = slice ?? initialSlice();
    if (record.status !== "done") return slice;
    if (record.operation === REVIEW_OPERATIONS.submit) return applySubmit(current, record);
    if (record.operation === REVIEW_OPERATIONS.resolve) return applyResolve(current, record);
    return slice;
  },
  agentSummary(slice) {
    return reviewSummary(slice ?? initialSlice());
  },
};
