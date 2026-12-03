/**
 * Unit tests for `topParentSession` of the `dsh-session` module: the top session of a delegation chain, read from
 * session headers by shape.
 */
import { describe, expect, it } from "vitest";
import { DELEGATION_HOPS, topParentSession } from "./dsh-session.ts";

/** A delegated session's header that names `parent`. */
const child = (parent: string): Record<string, unknown> => ({
  origin: "subagent",
  parentSession: parent,
});

/** Reads headers from a table; an absent session cannot be read. */
const table =
  (headers: Record<string, unknown>) =>
  (id: string): unknown =>
    headers[id];

describe("topParentSession", () => {
  it("is null for a session a delegation did not start, or whose header names no parent", () => {
    const none = table({});
    expect(topParentSession(undefined, none)).toBeNull();
    expect(topParentSession({ cwd: "/p" }, none)).toBeNull();
    // An ordinary fork may keep its source as `parentSession`; without the delegation's origin it is no parent.
    expect(topParentSession({ parentSession: "a" }, none)).toBeNull();
    expect(topParentSession({ origin: "subagent" }, none)).toBeNull();
    expect(topParentSession({ origin: "subagent", parentSession: "" }, none)).toBeNull();
  });

  it("is the direct parent when that one is a top-level session", () => {
    expect(topParentSession(child("top"), table({ top: { cwd: "/p" } }))).toBe("top");
  });

  it("walks up while the parent is a delegated session", () => {
    const headers = table({ b: child("a"), a: child("top"), top: {} });
    expect(topParentSession(child("b"), headers)).toBe("top");
  });

  it("stops at the nearest parent whose header cannot be read", () => {
    expect(topParentSession(child("b"), table({ b: child("a") }))).toBe("a");
    expect(topParentSession(child("b"), table({}))).toBe("b");
    const odd = (id: string): unknown => (id === "b" ? child("a") : "not a header");
    expect(topParentSession(child("b"), odd)).toBe("a");
  });

  it("reads at most DELEGATION_HOPS parents, and stops at a loop", () => {
    const long: Record<string, unknown> = {};
    for (let index = 0; index < 20; index++)
      long[`s${String(index)}`] = child(`s${String(index + 1)}`);
    expect(topParentSession(child("s0"), table(long))).toBe(`s${String(DELEGATION_HOPS - 1)}`);
    expect(topParentSession(child("x"), table({ x: child("y"), y: child("x") }))).toBe("y");
  });
});
