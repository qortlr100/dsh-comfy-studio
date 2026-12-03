/**
 * Unit tests for `@cs/review/params`: the rules of a review's items and of a resolve call, the limits, and the stored
 * form.
 */
import { ProjectError } from "@cs/project";
import { describe, expect, it } from "vitest";
import { parseResolveParams, parseSubmitParams } from "./params.ts";
import { REVIEW_LIMITS } from "./types.ts";

const issue = {
  severity: "major",
  category: "continuity",
  detail: "The coat changes colour at 0:03.",
  root_stage: "direction",
};

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ProjectError);
    return error instanceof Error ? error.message : "";
  }
  throw new Error("The call was not refused.");
}

describe("parseSubmitParams", () => {
  it("returns the stored form: trimmed, mentions as URIs, empty optional texts left out", () => {
    expect(
      parseSubmitParams({
        summary: "  ",
        items: [
          { target: " @[Hero](cs:asset/a1) ", verdict: "pass", note: " fine " },
          {
            target: "shot 3",
            verdict: "fail",
            note: "",
            issues: [{ ...issue, category: " continuity ", fix: "  " }],
          },
          { target: "shot 4", verdict: "needs_human", issues: [] },
        ],
      }),
    ).toEqual({
      items: [
        { target: "cs:asset/a1", verdict: "pass", note: "fine", issues: [] },
        { target: "shot 3", verdict: "fail", issues: [{ ...issue }] },
        { target: "shot 4", verdict: "needs_human", issues: [] },
      ],
    });
  });

  it("needs an issue for a fail and none for a pass", () => {
    expect(
      refusal(() => parseSubmitParams({ items: [{ target: "a", verdict: "fail" }] })),
    ).toContain("at least one issue");
    expect(
      refusal(() =>
        parseSubmitParams({ items: [{ target: "a", verdict: "pass", issues: [issue] }] }),
      ),
    ).toContain("no issues");
  });

  it("refuses a target given twice, whatever its case or form", () => {
    expect(
      refusal(() =>
        parseSubmitParams({
          items: [
            { target: "cs:asset/A1", verdict: "pass" },
            { target: "@[x](cs:asset/a1)", verdict: "pass" },
          ],
        }),
      ),
    ).toContain("given twice");
  });

  it("refuses values the shape or the limits do not allow", () => {
    expect(refusal(() => parseSubmitParams({ items: [] }))).toContain("at least one");
    expect(
      refusal(() =>
        parseSubmitParams({
          items: Array.from({ length: REVIEW_LIMITS.items + 1 }, (_, at) => ({
            target: `t${String(at)}`,
            verdict: "pass",
          })),
        }),
      ),
    ).toContain(`at most ${String(REVIEW_LIMITS.items)}`);
    expect(
      refusal(() =>
        parseSubmitParams({
          items: [
            {
              target: "a",
              verdict: "fail",
              issues: Array.from({ length: REVIEW_LIMITS.issuesPerItem + 1 }, () => issue),
            },
          ],
        }),
      ),
    ).toContain(`at most ${String(REVIEW_LIMITS.issuesPerItem)}`);
    expect(
      refusal(() =>
        parseSubmitParams({
          items: [{ target: "x".repeat(REVIEW_LIMITS.targetChars + 1), verdict: "pass" }],
        }),
      ),
    ).toContain("items[0].target");
    expect(
      refusal(() => parseSubmitParams({ items: [{ target: "two\nlines", verdict: "pass" }] })),
    ).toContain("one line");
    expect(
      refusal(() =>
        parseSubmitParams({
          items: [{ target: "a", verdict: "fail", issues: [{ ...issue, category: "a\nb" }] }],
        }),
      ),
    ).toContain("category must be one line");
    expect(
      refusal(() =>
        parseSubmitParams({
          items: [{ target: "a", verdict: "pass", note: "n".repeat(REVIEW_LIMITS.noteChars + 1) }],
        }),
      ),
    ).toContain("note");
    expect(
      refusal(() =>
        parseSubmitParams({
          items: [{ target: "a", verdict: "fail", issues: [{ ...issue, detail: " " }] }],
        }),
      ),
    ).toContain("detail must not be empty");
    expect(
      refusal(() =>
        parseSubmitParams({
          items: [{ target: "a", verdict: "fail", issues: [{ ...issue, root_stage: "edit" }] }],
        }),
      ),
    ).toContain("root_stage");
    expect(refusal(() => parseSubmitParams({ items: [{ target: "a", verdict: "ok" }] }))).toContain(
      "verdict",
    );
    expect(
      refusal(() =>
        parseSubmitParams({
          summary: "s".repeat(REVIEW_LIMITS.summaryChars + 1),
          items: [{ target: "a", verdict: "pass" }],
        }),
      ),
    ).toContain("summary");
  });
});

describe("parseResolveParams", () => {
  it("normalizes the targets and keeps each once", () => {
    expect(
      parseResolveParams({ targets: ["Shot 3", " shot 3", "@[x](cs:asset/a1)"], note: " done " }),
    ).toEqual({ targets: ["Shot 3", "cs:asset/a1"], note: "done" });
  });

  it("needs at least one target", () => {
    expect(refusal(() => parseResolveParams({ targets: [] }))).toContain("at least one");
    expect(refusal(() => parseResolveParams({ targets: [" "] }))).toContain("must not be empty");
  });
});
