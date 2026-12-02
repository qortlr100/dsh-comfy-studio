import { describe, expect, it } from "vitest";
import { createHistoryActions, type HistoryActionShell } from "./actions.ts";
import { record } from "./fixtures.ts";

function fakeShell(failOn: string | null = null) {
  const calls: string[] = [];
  const opened: { viewId: string; target: Readonly<Record<string, unknown>> }[] = [];
  const failures: unknown[] = [];
  const answer = (name: string, record_: string): Promise<void> => {
    calls.push(`${name}:${record_}`);
    return failOn === name ? Promise.reject(new Error(`${name} refused`)) : Promise.resolve();
  };
  const shell: HistoryActionShell = {
    api: {
      run: () => Promise.reject(new Error("unused")),
      check: () => Promise.resolve([]),
      undo: (to) => answer("undo", to ?? ""),
      redo: () => Promise.resolve(),
      cancelRecord: (id) => answer("cancel", id).then(() => record({ id })),
      acceptStale: (id) => answer("accept", id).then(() => record({ id })),
      decideProposal: () => Promise.reject(new Error("unused")),
      history: () => Promise.reject(new Error("unused")),
      get: () => Promise.resolve({}),
      text: () => Promise.resolve(""),
      post: () => Promise.resolve({}),
      upload: () => Promise.resolve({}),
    },
    reportFailure: (failure) => {
      failures.push(failure);
    },
    openView: (viewId, target = {}) => {
      opened.push({ viewId, target });
    },
  };
  return { shell, calls, opened, failures };
}

describe("createHistoryActions", () => {
  it("moves, accepts and cancels through the view API", async () => {
    const { shell, calls, failures } = fakeShell();
    const actions = createHistoryActions(shell);
    expect(await actions.moveTo("r1")).toBe(true);
    expect(await actions.acceptStale("r2")).toBe(true);
    expect(await actions.cancel("r3")).toBe(true);
    expect(calls).toEqual(["undo:r1", "accept:r2", "cancel:r3"]);
    expect(failures).toEqual([]);
  });

  it("reports a refusal and resolves false", async () => {
    const { shell, failures } = fakeShell("undo");
    const actions = createHistoryActions(shell);
    expect(await actions.moveTo("r1")).toBe(false);
    expect(failures).toHaveLength(1);
  });

  it("opens target views and gallery assets via openView", () => {
    const { shell, opened } = fakeShell();
    const actions = createHistoryActions(shell);
    actions.openTarget({ viewId: "cs-document", target: { documentId: "d1" } });
    actions.openAsset("a1");
    expect(opened).toEqual([
      { viewId: "cs-document", target: { documentId: "d1" } },
      { viewId: "cs-gallery", target: { assetId: "a1" } },
    ]);
  });
});
