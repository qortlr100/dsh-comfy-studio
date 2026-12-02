import { describe, expect, it } from "vitest";
import {
  NO_VIEW_FIELDS,
  applyViewFieldsPatch,
  formatUrlHash,
  parseUrlHash,
  sameParsedUrlHash,
} from "./url-hash.ts";

describe("url-hash", () => {
  it("parses project, view, session and sorted viewFields", () => {
    expect(parseUrlHash("")).toBeNull();
    expect(parseUrlHash("#")).toBeNull();
    expect(parseUrlHash("#view=cs-gallery")).toBeNull();
    expect(parseUrlHash("#project=%20")).toBeNull();
    expect(parseUrlHash("#project=p1&view=cs-history&z=2&a=1&session=s1&empty=")).toEqual({
      projectId: "p1",
      view: "cs-history",
      sessionId: "s1",
      viewFields: { a: "1", z: "2" },
    });
    expect(parseUrlHash("project=p2")).toEqual({
      projectId: "p2",
      view: null,
      sessionId: null,
      viewFields: NO_VIEW_FIELDS,
    });
  });

  it("formats canonical hashes and omits reserved or empty fields", () => {
    expect(
      formatUrlHash({
        projectId: null,
        view: "cs-gallery",
        sessionId: "s1",
        viewFields: { a: "1" },
      }),
    ).toBe("");
    expect(
      formatUrlHash({
        projectId: "p1",
        view: "cs-timeline",
        sessionId: "s2",
        viewFields: {
          timeline: "t2",
          alpha: "ok",
          view: "bad",
          project: "bad",
          session: "bad",
          empty: "",
        },
      }),
    ).toBe("#project=p1&view=cs-timeline&session=s2&alpha=ok&timeline=t2");
  });

  it("applies patches cleanly with identity stability on no-ops", () => {
    const first = applyViewFieldsPatch(NO_VIEW_FIELDS, { b: "2", a: "1", project: "ignored" });
    expect(first).toEqual({ a: "1", b: "2" });
    expect(applyViewFieldsPatch(first, { a: "1", project: "nope" })).toBe(first);
    const second = applyViewFieldsPatch(first, { a: null, b: "" });
    expect(second).toBe(NO_VIEW_FIELDS);
  });

  it("compares parsed hashes accurately", () => {
    const a = parseUrlHash("#project=p1&view=cs-gallery&x=1");
    const b = parseUrlHash("#project=p1&view=cs-gallery&x=1");
    const c = parseUrlHash("#project=p1&view=cs-gallery&x=2");
    expect(sameParsedUrlHash(a, b)).toBe(true);
    expect(sameParsedUrlHash(a, c)).toBe(false);
    expect(sameParsedUrlHash(a, null)).toBe(false);
  });
});
