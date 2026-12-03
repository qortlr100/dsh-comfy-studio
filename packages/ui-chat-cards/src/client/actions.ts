// What the chat cards do to the project: accept or reject a proposal as the user, through the
// shell's view API. This module sees the service's face only, so its tests run on a hand-made one.
// Spec: docs/archive/PLAN_3-4.md "규칙".

import type { ShellService } from "@cs/ui-shell/service";
import { REVIEW_OPERATIONS, targetKey } from "@cs/review/types";
import type { ChatCardActions } from "./contract.ts";
import { GALLERY_VIEW_ID } from "./ids.ts";
import { strings } from "./strings.ts";

/** The part of the shell's service the chat cards' actions use. */
export type ChatCardsShell = Pick<ShellService, "api" | "reportFailure" | "openView">;

/**
 * Make the chat cards' actions.
 * @param shell - the shell's service, or a fake of the part used.
 * @returns the actions. `decide` resolves true when the view API took the decision, false when it
 *   refused (the failure went to the shell's toast) or when a decision on the same proposal was
 *   still on its way (no request is made then).
 */
export function createChatCardActions(shell: ChatCardsShell): ChatCardActions {
  /** The proposals whose decision is on its way. */
  const inFlight = new Set<string>();

  const decide: ChatCardActions["decide"] = async (proposal, decision) => {
    if (inFlight.has(proposal)) return false;
    inFlight.add(proposal);
    try {
      await shell.api.decideProposal(proposal, decision);
      return true;
    } catch (error) {
      shell.reportFailure(error);
      return false;
    } finally {
      inFlight.delete(proposal);
    }
  };

  const openAsset: ChatCardActions["openAsset"] = (assetId) => {
    shell.openView(GALLERY_VIEW_ID, { assetId });
  };

  const openTarget: ChatCardActions["openTarget"] = (jump) => {
    shell.openView(jump.viewId, jump.target);
  };

  /** The review targets (by key) whose resolution is on its way. */
  const resolving = new Set<string>();

  const resolveReview: ChatCardActions["resolveReview"] = async (target) => {
    const key = targetKey(target);
    if (resolving.has(key)) return false;
    resolving.add(key);
    try {
      await shell.api.run({
        operation: REVIEW_OPERATIONS.resolve,
        params: { targets: [target] },
        intent: strings.review.resolveIntent(target),
      });
      return true;
    } catch (error) {
      shell.reportFailure(error);
      return false;
    } finally {
      resolving.delete(key);
    }
  };

  return { decide, openAsset, openTarget, resolveReview };
}
