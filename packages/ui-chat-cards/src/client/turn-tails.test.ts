import { describe, expect, it } from "vitest";
import { createTurnTails } from "./turn-tails.ts";

describe("createTurnTails", () => {
  it("maps each session to its highest drawn turn and tells the listeners when that changes", () => {
    const tails = createTurnTails();
    let calls = 0;
    const unsubscribe = tails.subscribe(() => {
      calls += 1;
    });
    const first = tails.add("s1", 1);
    const second = tails.add("s1", 3);
    tails.add("s2", 2);
    expect([...tails.getSnapshot()]).toEqual([
      ["s1", 3],
      ["s2", 2],
    ]);
    expect(calls).toBe(3);
    // A lower turn changes nothing; the snapshot stays the same object.
    const before = tails.getSnapshot();
    const lower = tails.add("s1", 2);
    expect(tails.getSnapshot()).toBe(before);
    expect(calls).toBe(3);
    second();
    expect(tails.getSnapshot().get("s1")).toBe(2);
    lower();
    first();
    expect(tails.getSnapshot().has("s1")).toBe(false);
    unsubscribe();
    tails.add("s1", 9);
    expect(calls).toBe(6);
  });

  it("keeps a turn two tails draw until both are gone, and ignores a second removal", () => {
    const tails = createTurnTails();
    const a = tails.add("s1", 4);
    const b = tails.add("s1", 4);
    a();
    a();
    expect(tails.getSnapshot().get("s1")).toBe(4);
    b();
    expect(tails.getSnapshot().get("s1")).toBeUndefined();
  });
});
