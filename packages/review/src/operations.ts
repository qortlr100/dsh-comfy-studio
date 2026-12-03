/**
 * The three operations of `@cs/review`: `review.submit` (record a review's verdicts; outside the history, an agent's
 * call runs at once), `review.resolve` (mark open verdicts resolved; outside the history, an agent's call is a
 * proposal) and `review.list` (a read). Contract: docs/archive/PLAN_8-0.md "연산".
 *
 * @module @cs/review/operations
 */
import { ProjectError } from "@cs/project";
import type { OperationSpec } from "@cs/project";
import type { ProjectState } from "@cs/project/types";
import { parseResolveParams, parseSubmitParams } from "./params.ts";
import { initialSlice } from "./reducer.ts";
import { OPERATION_LABELS } from "./strings.ts";
import {
  ISSUE_SEVERITIES,
  REVIEW_COMPONENT,
  REVIEW_LIMITS,
  REVIEW_OPERATIONS,
  REVIEW_STAGES,
  REVIEW_VERDICTS,
  isUnresolved,
  overallVerdict,
  targetKey,
  targetReference,
  verdictCounts,
  type ReviewListReport,
  type ReviewListTarget,
  type ReviewResolveReport,
  type ReviewSlice,
  type ReviewSubmitReport,
  type ReviewTargetState,
} from "./types.ts";

/** What a reference target's kind and ID come to in a project state. */
export type TargetCheck = "known" | "unknown_id" | "unknown_kind";

/** Host capabilities the operations use. */
export interface ReviewDeps {
  /**
   * Whether the project knows the thing a `cs:<kind>/<id>` target names: through the project layer's mention kinds,
   * and for `record`, the records of the history up to the current position.
   */
  checkReference(state: ProjectState, kind: string, id: string): Promise<TargetCheck>;
  /** The kinds a reference target may name, for the message of a refused one. */
  referenceKinds(): readonly string[];
}

const BASE = {
  component: REVIEW_COMPONENT,
  version: "1",
  deterministic: false,
  resource: "none",
} as const;

const STAGE_MEANINGS =
  "Root stages: `story` = a problem of the script or the setting (the documents the work follows); " +
  "`direction` = a problem of the shot list, the style or the direction notes (how a scene was planned); " +
  "`production` = a problem of generation, compositing or editing (the plan was right, the making went wrong).";

/** @returns the `review` slice of a state, or an empty one while it has none. */
function sliceOf(state: ProjectState): ReviewSlice {
  return state.components.review ?? initialSlice();
}

/**
 * Refuse a target that looks like a reference but names nothing the project knows. Free text passes as it is.
 * @param target - a stored target.
 * @param where - where it stands, for the message.
 */
async function checkTarget(
  deps: ReviewDeps,
  state: ProjectState,
  target: string,
  where: string,
): Promise<void> {
  if (target.startsWith("@[")) {
    throw new ProjectError(
      "invalid_params",
      `${where} (${target}) is not one whole mention; give one cs:<kind>/<id> reference or plain text per target.`,
    );
  }
  if (!target.startsWith("cs:")) return;
  const reference = targetReference(target);
  if (reference === null) {
    throw new ProjectError(
      "invalid_params",
      `${where} (${target}) is not a cs:<kind>/<id> reference; write it as cs:<kind>/<id> or as plain text without the cs: prefix.`,
    );
  }
  const check = await deps.checkReference(state, reference.kind, reference.id);
  if (check === "unknown_kind") {
    throw new ProjectError(
      "invalid_params",
      `${where} (${target}) names the kind ${JSON.stringify(reference.kind)}, which nothing in this project resolves. ` +
        `Known kinds: ${deps.referenceKinds().join(", ")}; or write the target as plain text.`,
    );
  }
  if (check === "unknown_id") {
    throw new ProjectError(
      "invalid_params",
      `${where} (${target}) names no ${reference.kind} with the ID ${JSON.stringify(reference.id)} in this project; check the ID.`,
    );
  }
}

function listTarget(state: ReviewTargetState): ReviewListTarget {
  return {
    target: state.target,
    review: state.review,
    verdict: state.verdict,
    ...(state.note === undefined ? {} : { note: state.note }),
    issues: state.issues,
  };
}

/**
 * @param slice - the `review` slice.
 * @returns `review.list`'s report.
 */
export function listReport(slice: ReviewSlice): ReviewListReport {
  const open: ReviewListReport["open"] = { story: [], direction: [], production: [] };
  const human: ReviewListTarget[] = [];
  for (const state of Object.values(slice.targets)) {
    if (!isUnresolved(state)) continue;
    if (state.verdict === "needs_human") {
      human.push(listTarget(state));
      continue;
    }
    for (const stage of REVIEW_STAGES) {
      if (state.issues.some((issue) => issue.root_stage === stage)) {
        open[stage].push(listTarget(state));
      }
    }
  }
  return {
    open,
    needs_human: human,
    // Who made a review is for the screens; the agent's list leaves the session IDs out.
    recent: slice.reviews
      .slice(-REVIEW_LIMITS.listReviews)
      .toReversed()
      .map(({ id, verdict, summary, targets, at }) => ({
        id,
        verdict,
        ...(summary === undefined ? {} : { summary }),
        targets,
        at,
      })),
  };
}

function countText(count: number, word: string): string {
  return `${String(count)} ${word}`;
}

/**
 * The operations of `@cs/review`.
 * @param deps - the target check.
 * @returns `[submit, resolve, list]`.
 */
export function reviewOperations(deps: ReviewDeps): OperationSpec[] {
  const submit: OperationSpec = {
    ...BASE,
    name: REVIEW_OPERATIONS.submit,
    label: OPERATION_LABELS.submit,
    inputs: {},
    outputs: [],
    description:
      "Record the verdict of a review: for each target you checked, `pass`, `fail` or `needs_human`, with the issues " +
      "you found. Judge the result itself (look at it with cs_media_view, read the script, shot list and reference " +
      "documents) against those documents, not the description of whoever made it. Record `pass` targets too: a later " +
      "review of a target replaces its earlier verdict, so a `pass` clears an earlier rejection. A `fail` item needs at " +
      "least one issue; a `pass` item has none. Give each issue the stage whose work caused it. " +
      STAGE_MEANINGS +
      " The overall verdict is computed from the items (any fail → fail, else any needs_human → needs_human, else " +
      "pass); do not state it yourself. A target is a cs:<kind>/<id> reference to what you reviewed (cs:asset/<id>, " +
      "cs:record/<id>, cs:document/<id>, cs:timeline/<id>, cs:character/<id> …; a timeline clip is its cs:timeline " +
      "reference with the clip named in `note`) or plain text such as `shot 3`. Unresolved rejections show in the " +
      "project summary until a later review passes the target or the user marks it resolved. The verdicts are kept " +
      "outside the undo history.",
    params: {
      summary: {
        type: "string",
        description: `One or two sentences on the review as a whole, up to ${String(REVIEW_LIMITS.summaryChars)} characters.`,
      },
      items: {
        type: "array",
        required: true,
        description: `One item per reviewed target, at most ${String(REVIEW_LIMITS.items)}; no target twice.`,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            target: {
              type: "string",
              required: true,
              description: `cs:<kind>/<id> reference or plain text, one line, up to ${String(REVIEW_LIMITS.targetChars)} characters.`,
            },
            verdict: {
              type: "string",
              enum: REVIEW_VERDICTS,
              required: true,
              description:
                "`pass`, `fail` (needs rework) or `needs_human` (a person must decide: taste, rights, anything you cannot check).",
            },
            note: {
              type: "string",
              description: `What you checked and saw, up to ${String(REVIEW_LIMITS.noteChars)} characters.`,
            },
            issues: {
              type: "array",
              description: `The problems found, at most ${String(REVIEW_LIMITS.issuesPerItem)}; required for fail, empty for pass.`,
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  severity: {
                    type: "string",
                    enum: ISSUE_SEVERITIES,
                    required: true,
                    description: "`critical`, `major` or `minor`.",
                  },
                  category: {
                    type: "string",
                    required: true,
                    description: `A short label such as continuity, anatomy, lip sync; one line, up to ${String(REVIEW_LIMITS.categoryChars)} characters.`,
                  },
                  detail: {
                    type: "string",
                    required: true,
                    description: `What is wrong and where (the time in a video), up to ${String(REVIEW_LIMITS.detailChars)} characters.`,
                  },
                  fix: {
                    type: "string",
                    description: `How to fix it, up to ${String(REVIEW_LIMITS.fixChars)} characters.`,
                  },
                  root_stage: {
                    type: "string",
                    enum: REVIEW_STAGES,
                    required: true,
                    description:
                      "`story`, `direction` or `production`: the stage whose work caused it.",
                  },
                },
              },
            },
          },
        },
      },
    },
    agent: "run",
    // Judges results: the call guards of the drama team (`@cs/roles`) read it.
    pipelineStage: "review",
    outsideHistory: true,
    omitParamsFromResult: true,
    summarize(record) {
      const verdict = record.report?.["verdict"];
      const items = record.report?.["items"];
      const count = Array.isArray(items) ? items.length : 0;
      return `recorded a review of ${countText(count, count === 1 ? "target" : "targets")}${
        typeof verdict === "string" ? `: ${verdict}` : ""
      }`;
    },
    async precondition(request, state) {
      const params = parseSubmitParams(request.params);
      for (const [index, item] of params.items.entries()) {
        await checkTarget(deps, state, item.target, `items[${String(index)}].target`);
      }
    },
    execute(context) {
      const params = parseSubmitParams(context.params);
      const report: ReviewSubmitReport = {
        verdict: overallVerdict(params.items),
        counts: verdictCounts(params.items),
        ...(params.summary === undefined ? {} : { summary: params.summary }),
        items: params.items,
      };
      return Promise.resolve({ outputs: [], report: { ...report } });
    },
  };

  const resolve: OperationSpec = {
    ...BASE,
    name: REVIEW_OPERATIONS.resolve,
    label: OPERATION_LABELS.resolve,
    inputs: {},
    outputs: [],
    description:
      "Mark the open `fail` or `needs_human` verdicts of review targets as resolved, so they leave the project's open " +
      "review issues. Use it only when the user said the issue is settled; when the work was redone, review the target " +
      "again with cs_review_submit instead (a `pass` clears it). Each target must currently have an unresolved fail or " +
      "needs_human verdict (cs_review_list).",
    params: {
      targets: {
        type: "array",
        required: true,
        items: { type: "string" },
        description: "The targets, as the review wrote them (cs:<kind>/<id> or plain text).",
      },
      note: {
        type: "string",
        description: `Why they are resolved, up to ${String(REVIEW_LIMITS.noteChars)} characters.`,
      },
    },
    agent: "propose",
    outsideHistory: true,
    summarize(record) {
      const targets = record.report?.["targets"] ?? record.params["targets"];
      const list = Array.isArray(targets)
        ? targets.filter((entry): entry is string => typeof entry === "string")
        : [];
      return `marked ${countText(list.length, list.length === 1 ? "review target" : "review targets")} resolved${
        list.length > 0 ? `: ${list.join(", ")}` : ""
      }`;
    },
    precondition(request, state) {
      const params = parseResolveParams(request.params);
      const slice = sliceOf(state);
      for (const target of params.targets) {
        const current = slice.targets[targetKey(target)];
        if (current === undefined || !isUnresolved(current)) {
          throw new ProjectError(
            "invalid_params",
            `${target} has no unresolved fail or needs_human verdict to resolve.`,
          );
        }
      }
      return Promise.resolve();
    },
    execute(context) {
      const params = parseResolveParams(context.params);
      const slice = sliceOf(context.state);
      const report: ReviewResolveReport = {
        targets: params.targets.map((target) => slice.targets[targetKey(target)]?.target ?? target),
        ...(params.note === undefined ? {} : { note: params.note }),
      };
      return Promise.resolve({ outputs: [], report: { ...report } });
    },
  };

  const list: OperationSpec = {
    ...BASE,
    name: REVIEW_OPERATIONS.list,
    label: OPERATION_LABELS.list,
    inputs: {},
    outputs: [],
    description:
      "List the open review issues: the unresolved `fail` targets by root stage (story first) with their issues and " +
      "fixes, the unresolved `needs_human` targets, and the latest reviews. " +
      STAGE_MEANINGS,
    params: {},
    readOnly: true,
    isConcurrencySafe: () => true,
    summarize(record) {
      const open = record.report?.["open"];
      let count = 0;
      if (typeof open === "object" && open !== null) {
        for (const stage of REVIEW_STAGES) {
          const entries: unknown = Reflect.get(open, stage);
          if (Array.isArray(entries)) count += entries.length;
        }
      }
      return `listed ${countText(count, count === 1 ? "open review issue" : "open review issues")}`;
    },
    execute(context) {
      const report = listReport(sliceOf(context.state));
      return Promise.resolve({ outputs: [], report: { ...report } });
    },
  };

  return [submit, resolve, list];
}
