import type { WireState } from "@cs/api/wire";
import type { ProjectId, RecordId, SessionId } from "@cs/project/types";
import { targetKey, type ReviewSlice, type ReviewTargetState } from "@cs/review/types";
import type { OperationInfo } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import type { ToolMeta } from "./contract.ts";
import {
  DELEGATED_REVIEWS_SHOWN,
  countsText,
  delegatedReviewsOf,
  readReviewItems,
  reviewCardFromState,
  reviewCardOf,
  targetMarkOf,
} from "./review.ts";

function isRecordId(value: string): value is RecordId {
  return value !== "";
}
function recordId(value: string): RecordId {
  if (!isRecordId(value)) throw new Error("empty");
  return value;
}
function isSessionId(value: string): value is SessionId {
  return value !== "";
}
function sessionId(value: string): SessionId {
  if (!isSessionId(value)) throw new Error("empty");
  return value;
}
function isProjectId(value: string): value is ProjectId {
  return value !== "";
}
function projectId(value: string): ProjectId {
  if (!isProjectId(value)) throw new Error("empty");
  return value;
}

function target(
  name: string,
  review: string,
  verdict: ReviewTargetState["verdict"],
  resolvedBy?: string,
): ReviewTargetState {
  return {
    target: name,
    review: recordId(review),
    verdict,
    issues: [],
    ...(resolvedBy === undefined ? {} : { resolved_by: recordId(resolvedBy) }),
  };
}

/** A slice holding the given current verdicts, each under its target's key. */
function sliceOf(...states: ReviewTargetState[]): ReviewSlice {
  return {
    reviews: [],
    targets: Object.fromEntries(states.map((each) => [targetKey(each.target), each])),
  };
}

function stateWith(
  review: ReviewSlice | undefined,
  extra: Record<string, unknown> = {},
): WireState {
  return {
    project: { id: projectId("p"), title: "P", created_at: "2026-12-03T00:00:00.000Z", path: "/p" },
    head: recordId("h"),
    tip: recordId("h"),
    components: {
      proj: { records: [], stale: {}, superseded: {}, created_by: {}, proposals: {} },
      ...(review === undefined ? {} : { review }),
      ...extra,
    },
    progress: {},
    assets: [],
  };
}

const meta: ToolMeta = { record: "r1", operation: "review.submit", status: "done", outputs: [] };
const operations: OperationInfo[] = [
  { name: "review.submit", label: "검수 판정 기록", agent: "run" },
];

const issue = {
  severity: "major",
  category: " framing ",
  detail: "Wide instead of close-up.",
  fix: "Regenerate.",
  root_stage: "direction",
};

describe("readReviewItems", () => {
  it("reads the call's items as the host stores them and drops what it cannot read", () => {
    expect(
      readReviewItems([
        { target: " @[Hero](cs:asset/a1) ", verdict: "fail", note: " ", issues: [issue, { x: 1 }] },
        { target: "shot 2", verdict: "maybe" },
        "junk",
        { target: "shot 3", verdict: "pass" },
      ]),
    ).toEqual([
      {
        target: "cs:asset/a1",
        verdict: "fail",
        note: null,
        issues: [
          {
            severity: "major",
            category: "framing",
            detail: "Wide instead of close-up.",
            fix: "Regenerate.",
            stage: "direction",
          },
        ],
      },
      { target: "shot 3", verdict: "pass", note: null, issues: [] },
    ]);
    expect(readReviewItems("nope")).toBeNull();
    expect(readReviewItems([{ target: "", verdict: "pass" }])).toBeNull();
  });
});

describe("targetMarkOf", () => {
  const slice = sliceOf(
    target("Shot 1", "r1", "fail"),
    target("Shot 2", "r1", "needs_human", "x1"),
    target("Shot 3", "r2", "fail"),
    target("Shot 4", "r1", "pass"),
  );
  const state = stateWith(slice);

  it("says whether this review's verdict is still open, resolved, covered by a later one, or a pass", () => {
    expect(targetMarkOf(state, "r1", "Shot 1")).toBe("open");
    expect(targetMarkOf(state, "r1", "shot 2")).toBe("resolved");
    expect(targetMarkOf(state, "r1", "Shot 3")).toBe("superseded");
    expect(targetMarkOf(state, "r1", "Shot 4")).toBe("settled");
    expect(targetMarkOf(state, "r1", "Shot 5")).toBe("unknown");
    expect(targetMarkOf(stateWith(undefined), "r1", "Shot 1")).toBe("unknown");
    expect(targetMarkOf(null, "r1", "Shot 1")).toBe("unknown");
  });

  it("finds no verdict for an unreviewed target named like an Object.prototype member", () => {
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(targetMarkOf(state, "r1", name)).toBe("unknown");
    }
    const members = stateWith(
      sliceOf(target("__proto__", "r1", "fail"), target("constructor", "r1", "needs_human", "x1")),
    );
    expect(targetMarkOf(members, "r1", "__proto__")).toBe("open");
    expect(targetMarkOf(members, "r1", "constructor")).toBe("resolved");
    expect(targetMarkOf(members, "r1", "toString")).toBe("unknown");
  });
});

describe("reviewCardOf", () => {
  it("computes the verdict and counts, and marks and links each target", () => {
    const slice = sliceOf(
      target("cs:asset/a1", "r1", "fail"),
      target("shot 3", "r1", "pass"),
      target("Shot 4", "r1", "needs_human"),
    );
    const state = stateWith(slice, { asset: { items: { a1: { id: "a1" } } } });
    const card = reviewCardOf(
      meta,
      {
        summary: " Shot one misses. ",
        items: [
          { target: "cs:asset/a1", verdict: "fail", issues: [issue] },
          { target: "shot 3", verdict: "pass" },
          { target: "Shot 4", verdict: "needs_human" },
        ],
      },
      state,
      operations,
    );
    expect(card).toMatchObject({
      kind: "review",
      record: "r1",
      label: "검수 판정 기록",
      verdict: "fail",
      counts: { pass: 1, fail: 1, needs_human: 1 },
      summary: "Shot one misses.",
    });
    expect(card?.items.map((item) => [item.target, item.mark, item.jump])).toEqual([
      ["cs:asset/a1", "open", { viewId: "cs-gallery", target: { assetId: "a1" } }],
      ["shot 3", "settled", null],
      ["Shot 4", "open", null],
    ]);
    expect(reviewCardOf(meta, { summary: 1, items: [] }, state, operations)).toBeNull();
    expect(
      reviewCardOf(
        { ...meta, record: "" },
        { summary: null, items: [{ target: "a", verdict: "pass" }] },
        state,
        [],
      ),
    ).toBeNull();
  });

  it("writes the counts that occur", () => {
    expect(countsText({ pass: 1, fail: 2, needs_human: 0 })).toBe("통과 1 · 반려 2");
    expect(countsText({ pass: 0, fail: 0, needs_human: 3 })).toBe("사람 확인 3");
  });
});

/** One entry of `ReviewSlice.reviews`. */
function reviewEntry(
  id: string,
  verdict: ReviewTargetState["verdict"],
  targets: string[],
  extra: { summary?: string; session?: string; parent?: string } = {},
): ReviewSlice["reviews"][number] {
  return {
    id: recordId(id),
    verdict,
    ...(extra.summary === undefined ? {} : { summary: extra.summary }),
    targets,
    at: "2026-12-03T00:00:00.000Z",
    ...(extra.session === undefined ? {} : { session: sessionId(extra.session) }),
    ...(extra.parent === undefined ? {} : { parent_session: sessionId(extra.parent) }),
  };
}

/** r1 passed cs:record/a and failed Shot 2; r2 passed Shot 2 again. `current` is Shot 2's current verdict. */
function twoReviews(current: ReviewTargetState): ReviewSlice {
  return {
    reviews: [
      reviewEntry("r1", "fail", ["cs:record/a", "Shot 2"], { summary: " Shot 2 breaks. " }),
      reviewEntry("r2", "pass", ["Shot 2"]),
    ],
    targets: {
      [targetKey("cs:record/a")]: target("cs:record/a", "r1", "pass"),
      [targetKey("Shot 2")]: current,
    },
  };
}

describe("reviewCardFromState", () => {
  const failed: ReviewTargetState = {
    target: "Shot 2",
    review: recordId("r1"),
    verdict: "fail",
    note: " jumpy ",
    issues: [
      {
        severity: "major",
        category: "continuity",
        detail: "The colour jumps.",
        fix: "Retake it.",
        root_stage: "production",
      },
    ],
  };

  it("gives the targets this review still holds in full, with the slice's verdict and summary", () => {
    const card = reviewCardFromState(stateWith(twoReviews(failed)), "r1", operations);
    expect(card).toEqual({
      kind: "review",
      record: "r1",
      label: "검수 판정 기록",
      verdict: "fail",
      counts: { pass: 1, fail: 1, needs_human: 0 },
      summary: "Shot 2 breaks.",
      items: [
        {
          target: "cs:record/a",
          verdict: "pass",
          note: null,
          issues: [],
          mark: "settled",
          jump: null,
        },
        {
          target: "Shot 2",
          verdict: "fail",
          note: "jumpy",
          issues: [
            {
              severity: "major",
              category: "continuity",
              detail: "The colour jumps.",
              fix: "Retake it.",
              stage: "production",
            },
          ],
          mark: "open",
          jump: null,
        },
      ],
    });
  });

  it("gives a target a later review covered by name only, superseded, and counts what it knows", () => {
    const state = stateWith(twoReviews(target("shot 2", "r2", "pass")));
    const first = reviewCardFromState(state, "r1", operations);
    expect(first?.verdict).toBe("fail");
    expect(first?.counts).toEqual({ pass: 1, fail: 0, needs_human: 0 });
    expect(first?.items[1]).toEqual({
      target: "Shot 2",
      verdict: null,
      note: null,
      issues: [],
      mark: "superseded",
      jump: null,
    });
    const second = reviewCardFromState(state, "r2", operations);
    expect(second?.items).toEqual([
      expect.objectContaining({ target: "shot 2", verdict: "pass", mark: "settled" }),
    ]);
  });

  it("marks a resolved target and one the slice no longer holds", () => {
    const resolved = { ...failed, resolved_by: recordId("x") };
    expect(
      reviewCardFromState(stateWith(twoReviews(resolved)), "r1", operations)?.items[1]?.mark,
    ).toBe("resolved");
    const lost: ReviewSlice = { reviews: [reviewEntry("r1", "fail", ["gone"])], targets: {} };
    expect(reviewCardFromState(stateWith(lost), "r1", operations)?.items).toEqual([
      expect.objectContaining({ target: "gone", verdict: null, mark: "unknown" }),
    ]);
  });

  it("is null when the state does not list the review, and names an unregistered operation", () => {
    expect(reviewCardFromState(null, "r1", operations)).toBeNull();
    expect(reviewCardFromState(stateWith(undefined), "r1", operations)).toBeNull();
    expect(reviewCardFromState(stateWith(twoReviews(failed)), "r9", operations)).toBeNull();
    expect(reviewCardFromState(stateWith(twoReviews(failed)), "r1", [])?.label).toBe(
      "review.submit",
    );
  });
});

describe("delegatedReviewsOf", () => {
  it("gives the last reviews whose parent_session is this chat's session, newest last", () => {
    const reviews = [
      reviewEntry("own", "pass", ["a"], { session: "top" }),
      ...Array.from({ length: DELEGATED_REVIEWS_SHOWN + 1 }, (_, index) =>
        reviewEntry(`c${String(index)}`, "pass", ["a"], { session: "child", parent: "top" }),
      ),
      reviewEntry("elsewhere", "pass", ["a"], { session: "child2", parent: "other" }),
      reviewEntry("old", "pass", ["a"]),
    ];
    const state = stateWith({ reviews, targets: { [targetKey("a")]: target("a", "c3", "pass") } });
    const cards = delegatedReviewsOf(state, "top", operations);
    expect(cards.map((card) => card.record)).toEqual(["c1", "c2", "c3"]);
    expect(delegatedReviewsOf(state, "child", operations)).toEqual([]);
    expect(delegatedReviewsOf(null, "top", operations)).toEqual([]);
  });
});
