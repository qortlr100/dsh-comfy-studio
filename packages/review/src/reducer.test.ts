/**
 * Unit tests for `@cs/review/reducer`: the current verdict of each target, re-reviews and resolutions, the cap on the
 * kept reviews, and the agent summary.
 */
import { standIn } from "@cs/project/testing/support";
import type { ProjectRecord, ProjectState, RecordId, SessionId } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { initialSlice, reviewReducer, reviewSummary } from "./reducer.ts";
import {
  REVIEW_LIMITS,
  REVIEW_OPERATIONS,
  openIssueTargets,
  overallVerdict,
  targetKey,
  verdictCounts,
  type ReviewItem,
  type ReviewSlice,
} from "./types.ts";

const rid = (id: string): RecordId => brandString<RecordId>(id);

function record(id: string, operation: string, report: Record<string, unknown>): ProjectRecord {
  return {
    id: rid(id),
    parents: [],
    kind: "operation",
    component: "review",
    operation,
    operation_version: "1",
    params: {},
    inputs: [],
    outputs: [],
    actor: "agent",
    surface: "chat",
    turn: null,
    session: null,
    tool_call: null,
    intent: "review",
    based_on: null,
    supersedes: [],
    deterministic: false,
    status: "done",
    created_at: "2026-12-03T00:00:00.000Z",
    finished_at: "2026-12-03T00:00:01.000Z",
    report,
  };
}

function submit(id: string, items: ReviewItem[], summary?: string): ProjectRecord {
  return record(id, REVIEW_OPERATIONS.submit, {
    verdict: overallVerdict(items),
    counts: verdictCounts(items),
    ...(summary === undefined ? {} : { summary }),
    items,
  });
}

function resolve(id: string, targets: string[]): ProjectRecord {
  return record(id, REVIEW_OPERATIONS.resolve, { targets });
}

function reduce(records: ProjectRecord[]): ReviewSlice {
  let slice = initialSlice();
  for (const each of records) slice = reviewReducer.reduce(slice, each) ?? initialSlice();
  return slice;
}

const fail = (target: string, stage: "story" | "direction" | "production"): ReviewItem => ({
  target,
  verdict: "fail",
  issues: [{ severity: "major", category: "c", detail: "d", root_stage: stage }],
});

describe("reviewReducer", () => {
  it("keeps each target's last verdict and lists the reviews", () => {
    const slice = reduce([
      submit(
        "r1",
        [fail("cs:asset/a1", "direction"), { target: "Shot 2", verdict: "pass", issues: [] }],
        "first",
      ),
      submit("r2", [{ target: "shot 2", verdict: "needs_human", note: "taste", issues: [] }]),
    ]);
    expect(slice.reviews).toEqual([
      {
        id: "r1",
        verdict: "fail",
        summary: "first",
        targets: ["cs:asset/a1", "Shot 2"],
        at: "2026-12-03T00:00:01.000Z",
      },
      { id: "r2", verdict: "needs_human", targets: ["shot 2"], at: "2026-12-03T00:00:01.000Z" },
    ]);
    expect(slice.targets[targetKey("cs:asset/a1")]).toMatchObject({
      review: "r1",
      verdict: "fail",
    });
    expect(slice.targets[targetKey("shot 2")]).toEqual({
      target: "shot 2",
      review: "r2",
      verdict: "needs_human",
      note: "taste",
      issues: [],
    });
    // The re-reviewed target moved to the end.
    expect(Object.keys(slice.targets)).toEqual([targetKey("cs:asset/a1"), targetKey("shot 2")]);
  });

  it("names the session that made each review and the session that delegated it", () => {
    const slice = reduce([
      { ...submit("r1", [fail("a", "story")]), session: brandString<SessionId>("child") },
      {
        ...submit("r2", [fail("b", "story")]),
        session: brandString<SessionId>("child"),
        parent_session: brandString<SessionId>("top"),
      },
      submit("r3", [fail("c", "story")]),
    ]);
    expect(
      slice.reviews.map(({ id, session, parent_session }) => [id, session, parent_session]),
    ).toEqual([
      ["r1", "child", undefined],
      ["r2", "child", "top"],
      ["r3", undefined, undefined],
    ]);
    expect(Object.hasOwn(slice.reviews[2] ?? {}, "session")).toBe(false);
  });

  it("resolves only open verdicts, and a later review drops the resolution", () => {
    const resolved = reduce([
      submit("r1", [fail("a", "story"), { target: "b", verdict: "pass", issues: [] }]),
      resolve("x1", ["A", "b", "missing"]),
    ]);
    expect(resolved.targets[targetKey("a")]?.resolved_by).toBe("x1");
    expect(resolved.targets[targetKey("b")]?.resolved_by).toBeUndefined();

    const again = reduce([
      submit("r1", [fail("a", "story")]),
      resolve("x1", ["a"]),
      submit("r2", [fail("a", "production")]),
    ]);
    expect(again.targets[targetKey("a")]).toMatchObject({ review: "r2", verdict: "fail" });
    expect(again.targets[targetKey("a")]?.resolved_by).toBeUndefined();

    const passed = reduce([
      submit("r1", [fail("a", "story")]),
      submit("r2", [{ target: "a", verdict: "pass", issues: [] }]),
    ]);
    expect(reviewSummary(passed)).toEqual({});
  });

  it("ignores unfinished records, other operations and reports of another shape", () => {
    const start = reduce([submit("r1", [fail("a", "story")])]);
    expect(
      reviewReducer.reduce(start, { ...submit("r2", [fail("b", "story")]), status: "running" }),
    ).toBe(start);
    expect(reviewReducer.reduce(start, record("r3", "doc.create", {}))).toBe(start);
    expect(
      reviewReducer.reduce(start, record("r4", REVIEW_OPERATIONS.submit, { items: "no" })),
    ).toBe(start);
    expect(reviewReducer.reduce(start, resolve("x1", ["nothing"]))).toBe(start);
  });

  it("keeps targets named like Object.prototype members as own entries", () => {
    const names = ["__proto__", "constructor", "toString"];
    const slice = reduce([
      submit(
        "r1",
        names.map((name) => fail(name, "story")),
      ),
    ]);
    expect(Object.keys(slice.targets)).toHaveLength(3);
    expect(Object.getPrototypeOf(slice.targets)).toBe(Object.prototype);
    for (const name of names) {
      expect(Object.hasOwn(slice.targets, targetKey(name))).toBe(true);
      expect(slice.targets[targetKey(name)]).toMatchObject({ target: name, verdict: "fail" });
    }
    expect(openIssueTargets(slice).story).toEqual(names);
    expect(reviewSummary(slice).open_review_issues?.story).toEqual(names);

    const copy: unknown = JSON.parse(JSON.stringify(slice));
    expect(copy).toEqual(slice);

    const resolved = reduce([
      submit(
        "r1",
        names.map((name) => fail(name, "story")),
      ),
      resolve("x1", ["constructor"]),
    ]);
    expect(resolved.targets[targetKey("constructor")]?.resolved_by).toBe("x1");
    expect(openIssueTargets(resolved).story).toEqual(["__proto__", "toString"]);
    // Nothing reviewed under a member name: resolving it changes nothing.
    const start = reduce([submit("r1", [fail("a", "story")])]);
    expect(reviewReducer.reduce(start, resolve("x2", ["constructor", "__proto__"]))).toBe(start);
  });

  it("keeps the last reviewsKept reviews", () => {
    const records = Array.from({ length: REVIEW_LIMITS.reviewsKept + 5 }, (_, at) =>
      submit(`r${String(at)}`, [{ target: `t${String(at)}`, verdict: "pass", issues: [] }]),
    );
    const slice = reduce(records);
    expect(slice.reviews).toHaveLength(REVIEW_LIMITS.reviewsKept);
    expect(slice.reviews[0]?.id).toBe("r5");
    expect(slice.reviews.at(-1)?.id).toBe(`r${String(REVIEW_LIMITS.reviewsKept + 4)}`);
  });
});

describe("reviewSummary", () => {
  it("leaves both fields out while nothing is open", () => {
    expect(reviewSummary(initialSlice())).toEqual({});
    expect(
      reviewReducer.agentSummary?.(
        initialSlice(),
        { url: () => "" },
        standIn<ProjectState>({}),
        brandString<SessionId>("s1"),
      ),
    ).toEqual({});
  });

  it("lists open rejections by stage and the targets that need a person, cut to summaryTargets", () => {
    const many = Array.from({ length: REVIEW_LIMITS.summaryTargets + 3 }, (_, at) =>
      fail(`p${String(at)}`, "production"),
    );
    const slice = reduce([
      submit("r1", [
        fail("cs:asset/a1", "direction"),
        ...many,
        { target: "Shot 9", verdict: "needs_human", issues: [] },
      ]),
    ]);
    const summary = reviewSummary(slice);
    expect(summary.open_review_issues?.direction).toEqual(["cs:asset/a1"]);
    expect(summary.open_review_issues?.story).toBeUndefined();
    expect(summary.open_review_issues?.production).toHaveLength(REVIEW_LIMITS.summaryTargets);
    expect(summary.open_review_issues?.more).toEqual({ production: 3 });
    expect(summary.needs_human_reviews).toEqual({ targets: ["Shot 9"] });
  });
});
