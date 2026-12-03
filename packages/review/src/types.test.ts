/**
 * Unit tests for the pure helpers of `@cs/review/types`: the overall verdict, the target forms and keys, and the open
 * rejections by stage.
 */
import { citationTarget, citationUri, formatCitation } from "@cs/project/grammar";
import type { RecordId } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import {
  TARGET_KEY_PREFIX,
  needsHumanTargets,
  normalizeTarget,
  openIssueTargets,
  overallVerdict,
  targetKey,
  targetReference,
  verdictCounts,
  type ReviewIssue,
  type ReviewSlice,
  type ReviewTargetState,
} from "./types.ts";

const rid = (id: string): RecordId => brandString<RecordId>(id);

function issue(root_stage: ReviewIssue["root_stage"]): ReviewIssue {
  return { severity: "major", category: "c", detail: "d", root_stage };
}

function state(
  target: string,
  verdict: ReviewTargetState["verdict"],
  issues: ReviewIssue[] = [],
  resolved?: string,
): ReviewTargetState {
  return {
    target,
    review: rid("r1"),
    verdict,
    issues,
    ...(resolved === undefined ? {} : { resolved_by: rid(resolved) }),
  };
}

function sliceOf(...states: ReviewTargetState[]): ReviewSlice {
  return {
    reviews: [],
    targets: Object.fromEntries(states.map((entry) => [targetKey(entry.target), entry])),
  };
}

describe("overallVerdict", () => {
  it("is fail when any item fails, else needs_human when any needs a person, else pass", () => {
    expect(
      overallVerdict([{ verdict: "pass" }, { verdict: "needs_human" }, { verdict: "fail" }]),
    ).toBe("fail");
    expect(overallVerdict([{ verdict: "pass" }, { verdict: "needs_human" }])).toBe("needs_human");
    expect(overallVerdict([{ verdict: "pass" }, { verdict: "pass" }])).toBe("pass");
    expect(overallVerdict([])).toBe("pass");
  });

  it("counts every verdict", () => {
    expect(verdictCounts([{ verdict: "pass" }, { verdict: "fail" }, { verdict: "fail" }])).toEqual({
      pass: 1,
      fail: 2,
      needs_human: 0,
    });
  });
});

describe("targets", () => {
  it("stores a whole mention as its URI, trimmed and NFC-normalized", () => {
    expect(normalizeTarget("  @[Hero shot](cs:asset/a1)  ")).toBe("cs:asset/a1");
    expect(normalizeTarget(" shot 3 ")).toBe("shot 3");
    expect(normalizeTarget("@[a](cs:asset/a1) and more")).toBe("@[a](cs:asset/a1) and more");
    expect(normalizeTarget("é")).toBe("é");
  });

  it("keys a target by its stored form in lower case, behind a prefix", () => {
    expect(targetKey(" Shot 3 ")).toBe(`${TARGET_KEY_PREFIX}shot 3`);
    for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(targetKey(name) in Object.prototype).toBe(false);
    }
    expect(targetKey("@[x](cs:asset/A1)")).toBe(targetKey("cs:asset/a1"));
  });

  it("reads a reference target as the citation grammar does", () => {
    for (const [kind, id] of [
      ["asset", "a1"],
      ["document", "p 1(x)"],
      ["timeline", "t%"],
    ] as const) {
      const uri = citationUri(kind, id);
      expect(targetReference(uri)).toEqual(citationTarget(uri));
      expect(targetReference(normalizeTarget(formatCitation("L", kind, id)))).toEqual({ kind, id });
    }
    expect(targetReference("cs:asset/%E0")).toBeNull();
    expect(targetReference("cs:asset")).toBeNull();
    expect(targetReference("cs:/a1")).toBeNull();
    expect(targetReference("shot 3")).toBeNull();
  });
});

describe("openIssueTargets", () => {
  it("lists each open fail under every stage its issues name, and nothing else", () => {
    const slice = sliceOf(
      state("cs:asset/a1", "fail", [issue("production"), issue("story"), issue("story")]),
      state("shot 2", "fail", [issue("direction")]),
      state("shot 3", "fail", [issue("direction")], "r9"),
      state("shot 4", "needs_human"),
      state("shot 5", "pass"),
    );
    expect(openIssueTargets(slice)).toEqual({
      story: ["cs:asset/a1"],
      direction: ["shot 2"],
      production: ["cs:asset/a1"],
    });
    expect(needsHumanTargets(slice)).toEqual(["shot 4"]);
    expect(
      needsHumanTargets(sliceOf(state("shot 4", "needs_human", [], "r2"), state("x", "fail"))),
    ).toEqual([]);
  });
});
