// What this view does to the project: operation calls through the shell's service. This module
// sees the service's face only, so its tests run on a hand-made one.
// Spec: docs/archive/PLAN_3-3.md "생성 — @cs/ui-generation".

import { ASSET_OPERATIONS } from "@cs/asset/types";
import { GEN_OPERATIONS } from "@cs/generation/types";
import type { RunCall, ShellService } from "@cs/ui-shell/service";
import { IMAGE_OPERATIONS } from "@cs/image/types";
import { SPEECH_OPERATIONS } from "@cs/speech/types";
import type { GenerationActions } from "./contract.ts";
import { GALLERY_VIEW_ID, WORKFLOW_VIEW_ID } from "./ids.ts";
import { strings } from "./strings.ts";

/** The part of the shell's service the actions use. */
export type GenerationShell = Pick<
  ShellService,
  "api" | "project" | "reportFailure" | "cite" | "openView"
>;

/** The input role of the asset operations that change assets: it takes many assets at once. */
const ASSET_ROLE = "asset";

/**
 * Make the view's actions.
 * @param shell - the shell's service, or a fake of the part used.
 * @returns the actions.
 */
export function createGenerationActions(shell: GenerationShell): GenerationActions {
  // In-flight guards, keyed by project so a gesture in one project never blocks another's: a
  // double click must not write two records (undo would then need two steps) or stop twice.
  const reviewing = new Set<string>();
  const stopping = new Set<string>();
  const here = (): string => shell.project.getSnapshot().projectId ?? "";

  const review: GenerationActions["review"] = async (ids, value) => {
    if (ids.length === 0) return true;
    const keys = ids.map((id) => `${here()}/${id}`);
    if (keys.some((key) => reviewing.has(key))) return false;
    for (const key of keys) reviewing.add(key);
    try {
      await shell.api.run({
        operation: ASSET_OPERATIONS.review,
        params: { review: value },
        inputs: ids.map((id) => ({ role: ASSET_ROLE, ref: id })),
        intent:
          value === "adopted"
            ? strings.intents.adopt(ids.length)
            : strings.intents.hold(ids.length),
      });
      return true;
    } catch (error) {
      shell.reportFailure(error);
      return false;
    } finally {
      for (const key of keys) reviewing.delete(key);
    }
  };

  const cancel: GenerationActions["cancel"] = async (record) => {
    const key = `${here()}/${record}`;
    if (stopping.has(key)) return false;
    stopping.add(key);
    try {
      await shell.api.cancelRecord(record);
      return true;
    } catch (error) {
      shell.reportFailure(error);
      return false;
    } finally {
      stopping.delete(key);
    }
  };

  /** The server's checks, then the run; the answer of a background operation is the pending record. */
  const submit = async (
    request: RunCall,
  ): Promise<{ ok: true; record: string } | { ok: false; problems: string[] }> => {
    // The view API runs a call on the project open when the call starts: the check and the run
    // are about the project the gesture was made in.
    const project = shell.project.getSnapshot().projectId;
    try {
      const problems = await shell.api.check(request);
      if (problems.length > 0) return { ok: false, problems };
      if (shell.project.getSnapshot().projectId !== project) return { ok: false, problems: [] };
      const record = await shell.api.run(request);
      return { ok: true, record: record.id };
    } catch (error) {
      shell.reportFailure(error);
      return { ok: false, problems: [] };
    }
  };

  const rerun: GenerationActions["rerun"] = (call) =>
    submit({
      operation: GEN_OPERATIONS.run,
      params: call.params,
      inputs: call.inputs,
      intent: strings.intents.rerun,
    });

  const start: GenerationActions["start"] = (call) =>
    submit({
      operation: call.kind === "speech" ? SPEECH_OPERATIONS.synthesize : IMAGE_OPERATIONS.generate,
      params: call.params,
      inputs: call.inputs,
      intent: call.kind === "speech" ? strings.intents.speech : strings.intents.image,
    });

  const cite: GenerationActions["cite"] = (id, label) => {
    shell.cite({ kind: "record", id, label });
  };

  const openAsset: GenerationActions["openAsset"] = (assetId) => {
    shell.openView(GALLERY_VIEW_ID, { assetId });
  };

  const openWorkflow: GenerationActions["openWorkflow"] = (workflowId) => {
    shell.openView(WORKFLOW_VIEW_ID, { workflowId });
  };

  return { review, cancel, rerun, start, cite, openAsset, openWorkflow };
}
