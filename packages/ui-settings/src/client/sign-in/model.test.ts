import { describe, expect, it } from "vitest";
import { attemptOf, flowOf } from "./fixtures.ts";
import {
  answerValue,
  attemptView,
  endsAttempt,
  mergeFlows,
  rowOf,
  runningAttemptIds,
  withAttempt,
} from "./model.ts";

describe("attemptView", () => {
  it("takes the latest sentence and the most recent page and code", () => {
    const view = attemptView(
      attemptOf({
        notices: [
          { message: "Open the page", url: "https://example.test/a", code: "AB-12" },
          { message: "Waiting for you" },
        ],
      }),
    );
    expect(view).toMatchObject({
      message: "Waiting for you",
      url: "https://example.test/a",
      code: "AB-12",
    });
  });

  it("is empty before any notice", () => {
    expect(attemptView(attemptOf())).toMatchObject({ message: null, url: null, code: null });
  });

  it("keeps the failure's sentence", () => {
    expect(attemptView(attemptOf({ status: "failed", error: "Denied" })).error).toBe("Denied");
    expect(attemptView(attemptOf({ status: "failed" })).error).toBeNull();
  });
});

describe("rowOf", () => {
  it("is signed out or signed in by what the host stores", () => {
    expect(rowOf(flowOf()).state).toBe("signed-out");
    const signedIn = rowOf(flowOf({ signedIn: true }));
    expect(signedIn).toMatchObject({ state: "signed-in", canBegin: true, canSignOut: true });
  });

  it("is running while an attempt runs, and then offers neither button", () => {
    const row = rowOf(flowOf({ signedIn: true, attempt: attemptOf() }));
    expect(row).toMatchObject({ state: "running", canBegin: false, canSignOut: false });
  });

  it("shows an ended attempt but is not running", () => {
    const row = rowOf(flowOf({ attempt: attemptOf({ status: "cancelled" }) }));
    expect(row).toMatchObject({ state: "signed-out", canBegin: true });
    expect(row.attempt?.status).toBe("cancelled");
  });

  it("names the methods only when there are several", () => {
    expect(rowOf(flowOf()).namesMethods).toBe(false);
    const two = flowOf({
      methods: [
        { id: "browser", label: "Browser" },
        { id: "device", label: "Device" },
      ],
    });
    expect(rowOf(two).namesMethods).toBe(true);
  });
});

describe("runningAttemptIds", () => {
  it("lists the running ones only", () => {
    const flows = [
      flowOf({ attempt: attemptOf({ id: "1".repeat(32) }) }),
      flowOf({ key: "cs-test-flow/beta", attempt: attemptOf({ status: "failed" }) }),
      flowOf({ key: "cs-test-flow/gamma" }),
    ];
    expect(runningAttemptIds(flows)).toEqual(["1".repeat(32)]);
  });
});

describe("withAttempt", () => {
  it("replaces the attempt of its flow with a newer one", () => {
    const flows = [flowOf({ attempt: attemptOf({ version: 1 }) })];
    const next = withAttempt(flows, attemptOf({ version: 2, status: "authorized" }));
    expect(next[0]?.attempt?.status).toBe("authorized");
  });

  it("drops an older or equal answer for the same attempt", () => {
    const flows = [flowOf({ attempt: attemptOf({ version: 3 }) })];
    expect(withAttempt(flows, attemptOf({ version: 2 }))).toBe(flows);
    expect(withAttempt(flows, attemptOf({ version: 3 }))).toBe(flows);
  });

  it("lets a different attempt of the same key replace the held one", () => {
    const flows = [flowOf({ attempt: attemptOf({ version: 9 }) })];
    const next = withAttempt(flows, attemptOf({ id: "b".repeat(32), version: 1 }));
    expect(next[0]?.attempt?.id).toBe("b".repeat(32));
  });

  it("ignores an attempt of a key that is not listed", () => {
    const flows = [flowOf()];
    expect(withAttempt(flows, attemptOf({ key: "cs-test-flow/other" }))).toBe(flows);
  });
});

describe("mergeFlows", () => {
  it("keeps a held attempt that is newer than the one read", () => {
    const held = [flowOf({ attempt: attemptOf({ version: 5, status: "authorized" }) })];
    const read = [flowOf({ attempt: attemptOf({ version: 4 }), signedIn: true })];
    const merged = mergeFlows(held, read);
    expect(merged[0]).toMatchObject({ signedIn: true });
    expect(merged[0]?.attempt?.version).toBe(5);
  });

  it("takes the read when it is as new or the attempt is another", () => {
    const held = [flowOf({ attempt: attemptOf({ version: 5 }) })];
    expect(
      mergeFlows(held, [flowOf({ attempt: attemptOf({ version: 6 }) })])[0]?.attempt?.version,
    ).toBe(6);
    expect(mergeFlows(held, [flowOf({ attempt: null })])[0]?.attempt).toBeNull();
  });
});

describe("endsAttempt", () => {
  it("is true when a running attempt turns into an ended one", () => {
    const flow = flowOf({ attempt: attemptOf() });
    expect(endsAttempt(flow, attemptOf({ status: "authorized", version: 2 }))).toBe(true);
  });

  it("is false while it runs and when the ended one was known already", () => {
    expect(endsAttempt(flowOf({ attempt: attemptOf() }), attemptOf({ version: 2 }))).toBe(false);
    const ended = flowOf({ attempt: attemptOf({ status: "failed", version: 4 }) });
    expect(endsAttempt(ended, attemptOf({ status: "failed", version: 4 }))).toBe(false);
  });

  it("is true for an ended attempt the list did not know", () => {
    expect(endsAttempt(flowOf(), attemptOf({ status: "failed" }))).toBe(true);
  });
});

describe("answerValue", () => {
  it("trims a text and keeps a secret as typed", () => {
    expect(answerValue("text", "  https://x.test/cb?c=1  ")).toBe("https://x.test/cb?c=1");
    expect(answerValue("secret", " a b ")).toBe(" a b ");
  });

  it("sends nothing for an empty or too long answer", () => {
    expect(answerValue("text", "   ")).toBeNull();
    expect(answerValue("secret", "")).toBeNull();
    expect(answerValue("text", "x".repeat(5000))).toBeNull();
  });
});
