import type { ProjectRecord } from "@cs/project/types";
import type { RunCall } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import { settingsRecord } from "./fixtures.ts";
import { createManageActions, type ManageShell } from "./actions.ts";

function fakeShell() {
  const runs: RunCall[] = [];
  const failures: unknown[] = [];
  const pending: { resolve(): void; reject(error: Error): void }[] = [];
  const shell: ManageShell = {
    api: {
      run(call) {
        runs.push(call);
        return new Promise<ProjectRecord>((resolve, reject) => {
          pending.push({ resolve: () => resolve(settingsRecord()), reject });
        });
      },
      check: () => Promise.resolve([]),
      undo: () => Promise.resolve(),
      redo: () => Promise.resolve(),
      cancelRecord: () => Promise.reject(new Error("unused")),
      acceptStale: () => Promise.reject(new Error("unused")),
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
  };
  return { shell, runs, failures, pending };
}

describe("createManageActions", () => {
  it("writes each setting through its operation and holds the switch while the call is out", async () => {
    const { shell, runs, pending } = fakeShell();
    const { actions, busy } = createManageActions(shell);
    const done = actions.setAgentRun("gen", true);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ operation: "gen.settings", params: { agent_run: true } });
    expect(runs[0]?.intent).toBeTruthy();
    expect(busy.getSnapshot()).toEqual({ gen: true, blender: false, speech: false, image: false });
    // A second flip while the first is out is ignored.
    expect(await actions.setAgentRun("gen", false)).toBe(false);
    expect(runs).toHaveLength(1);
    pending[0]?.resolve();
    expect(await done).toBe(true);
    expect(busy.getSnapshot()).toEqual({ gen: false, blender: false, speech: false, image: false });

    const render = actions.setAgentRun("blender", true);
    expect(runs[1]).toMatchObject({ operation: "blender.settings", params: { agent_run: true } });
    pending[1]?.resolve();
    expect(await render).toBe(true);
    const speech = actions.setAgentRun("speech", true);
    expect(runs[2]).toMatchObject({ operation: "speech.settings", params: { agent_run: true } });
    pending[2]?.resolve();
    expect(await speech).toBe(true);
    const image = actions.setAgentRun("image", false);
    expect(runs[3]).toMatchObject({ operation: "image.settings", params: { agent_run: false } });
    expect(runs[3]?.intent).toBeTruthy();
    pending[3]?.resolve();
    expect(await image).toBe(true);
  });

  it("reports a refusal, releases the switch and resolves false", async () => {
    const { shell, failures, pending } = fakeShell();
    const { actions, busy } = createManageActions(shell);
    const done = actions.setAgentRun("gen", true);
    pending[0]?.reject(new Error("refused"));
    expect(await done).toBe(false);
    expect(failures).toHaveLength(1);
    expect(busy.getSnapshot().gen).toBe(false);
  });
});
