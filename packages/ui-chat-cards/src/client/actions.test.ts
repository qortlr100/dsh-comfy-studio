import type { WireProposalDecision } from "@cs/api/wire";
import type { ProjectRecord } from "@cs/project/types";
import type { RunCall, ViewApi } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import { createChatCardActions } from "./actions.ts";
import type { ChatCardsShell } from "./actions.ts";

function isDecision(value: unknown): value is WireProposalDecision {
  return typeof value === "object" && value !== null && "proposal" in value;
}

const answer: unknown = { proposal: { id: "p1", status: "accepted" }, record: null };
if (!isDecision(answer)) throw new Error("unreachable");
const decided: WireProposalDecision = answer;

function isRecord(value: unknown): value is ProjectRecord {
  return typeof value === "object" && value !== null && "id" in value;
}

const ranAnswer: unknown = { id: "x1", status: "done" };
if (!isRecord(ranAnswer)) throw new Error("unreachable");
const ran: ProjectRecord = ranAnswer;

const unused = (): Promise<never> => Promise.reject(new Error("not used by the chat cards"));

/** A hand-made shell face whose decisions settle when the test says so. */
function fakeShell() {
  const calls: { proposal: string; decision: string; settle: PromiseWithResolvers<void> }[] = [];
  const opened: { viewId: string; target: Readonly<Record<string, unknown>> }[] = [];
  const failures: unknown[] = [];
  const runs: { call: RunCall; settle: PromiseWithResolvers<void> }[] = [];
  const api: ViewApi = {
    async run(call) {
      const answered = Promise.withResolvers<void>();
      runs.push({ call, settle: answered });
      await answered.promise;
      return ran;
    },
    check: unused,
    undo: unused,
    redo: unused,
    cancelRecord: unused,
    acceptStale: unused,
    history: unused,
    get: unused,
    text: unused,
    post: unused,
    upload: unused,
    async decideProposal(proposal, decision) {
      const answered = Promise.withResolvers<void>();
      calls.push({ proposal, decision, settle: answered });
      await answered.promise;
      return decided;
    },
  };
  const shell: ChatCardsShell = {
    api,
    reportFailure: (failure) => {
      failures.push(failure);
    },
    openView: (viewId, target = {}) => {
      opened.push({ viewId, target });
    },
  };
  return { shell, calls, opened, failures, runs };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe("createChatCardActions", () => {
  it("decides through the view API and resolves true", async () => {
    const { shell, calls, failures } = fakeShell();
    const actions = createChatCardActions(shell);
    const done = actions.decide("p1", "accept");
    expect(calls.map(({ proposal, decision }) => ({ proposal, decision }))).toEqual([
      { proposal: "p1", decision: "accept" },
    ]);
    calls[0]?.settle.resolve();
    await expect(done).resolves.toBe(true);
    expect(failures).toEqual([]);
  });

  it("reports a refusal to the shell and resolves false", async () => {
    const { shell, calls, failures } = fakeShell();
    const actions = createChatCardActions(shell);
    const done = actions.decide("p1", "reject");
    const refusal = new Error("proposal_busy");
    calls[0]?.settle.reject(refusal);
    await expect(done).resolves.toBe(false);
    expect(failures).toEqual([refusal]);
  });

  it("makes no second request for a proposal whose decision is on its way", async () => {
    const { shell, calls } = fakeShell();
    const actions = createChatCardActions(shell);
    const first = actions.decide("p1", "accept");
    await expect(actions.decide("p1", "reject")).resolves.toBe(false);
    // Another proposal is not held up.
    const other = actions.decide("p2", "reject");
    expect(calls.map((call) => call.proposal)).toEqual(["p1", "p2"]);
    calls[0]?.settle.resolve();
    calls[1]?.settle.resolve();
    await expect(first).resolves.toBe(true);
    await expect(other).resolves.toBe(true);
    // Once settled, the proposal can be sent again (the server answers a decided one as it stands).
    const again = actions.decide("p1", "accept");
    await settle();
    expect(calls).toHaveLength(3);
    calls[2]?.settle.resolve();
    await expect(again).resolves.toBe(true);
  });

  it("frees the proposal after a refusal", async () => {
    const { shell, calls } = fakeShell();
    const actions = createChatCardActions(shell);
    const first = actions.decide("p1", "accept");
    calls[0]?.settle.reject(new Error("down"));
    await expect(first).resolves.toBe(false);
    const second = actions.decide("p1", "accept");
    expect(calls).toHaveLength(2);
    calls[1]?.settle.resolve();
    await expect(second).resolves.toBe(true);
  });

  it("opens gallery assets and target views through ShellService.openView", () => {
    const { shell, opened } = fakeShell();
    const actions = createChatCardActions(shell);
    actions.openAsset("a1");
    actions.openTarget({ viewId: "cs-generation", target: { recordId: "r1" } });
    expect(opened).toEqual([
      { viewId: "cs-gallery", target: { assetId: "a1" } },
      { viewId: "cs-generation", target: { recordId: "r1" } },
    ]);
  });

  it("resolves a review target as the user, once at a time per target", async () => {
    const { shell, runs, failures } = fakeShell();
    const actions = createChatCardActions(shell);
    const first = actions.resolveReview("Shot 1");
    await expect(actions.resolveReview("shot 1")).resolves.toBe(false);
    expect(runs.map(({ call }) => call)).toEqual([
      {
        operation: "review.resolve",
        params: { targets: ["Shot 1"] },
        intent: "검수 대상 Shot 1을(를) 해결됨으로 표시",
      },
    ]);
    runs[0]?.settle.resolve();
    await expect(first).resolves.toBe(true);

    const refused = actions.resolveReview("Shot 1");
    const refusal = new Error("no unresolved");
    runs[1]?.settle.reject(refusal);
    await expect(refused).resolves.toBe(false);
    expect(failures).toEqual([refusal]);
  });
});
