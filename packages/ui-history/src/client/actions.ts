// What the history view does to the project: moving the current position, keeping a stale result
// and stopping a record, through the shell's service. This module sees the service's face only,
// so its tests run on a hand-made one. Spec: docs/archive/PLAN_3-6.md "기록 — `@cs/ui-history`".

import type { ShellService } from "@cs/ui-shell/service";
import type { HistoryActions } from "./contract.ts";
import { GALLERY_VIEW_ID } from "./ids.ts";

/** The part of the shell's service the history actions use. */
export type HistoryActionShell = Pick<ShellService, "api" | "reportFailure" | "openView">;

/**
 * Make the history view's actions.
 * @param shell - the shell's service, or a fake of the part used.
 * @returns the actions; none rejects, a failure is reported to the shell and the promise resolves
 *   `false`.
 */
export function createHistoryActions(shell: HistoryActionShell): HistoryActions {
  /**
   * @param call - one request.
   * @returns whether it was accepted; a refusal was reported to the shell.
   */
  const attempt = async (call: () => Promise<unknown>): Promise<boolean> => {
    try {
      await call();
      return true;
    } catch (failure) {
      shell.reportFailure(failure);
      return false;
    }
  };

  return {
    moveTo: (record) => attempt(() => shell.api.undo(record)),
    acceptStale: (record) => attempt(() => shell.api.acceptStale(record)),
    cancel: (record) => attempt(() => shell.api.cancelRecord(record)),
    openTarget: (jump) => {
      shell.openView(jump.viewId, jump.target);
    },
    openAsset: (assetId) => {
      shell.openView(GALLERY_VIEW_ID, { assetId });
    },
  };
}
