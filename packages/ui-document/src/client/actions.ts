// What the document view does to the project: operation calls, one upload and one text read
// through the shell's service. This module sees the service's face only, so its tests run on a
// hand-made one. Spec: docs/archive/PLAN_3-6.md "프로젝트 문서".

import { ASSET_ROUTES } from "@cs/asset/types";
import { DOC_OPERATIONS } from "@cs/document/types";
import type { RunCall, ShellService } from "@cs/ui-shell/service";
import type { DocActions } from "./contract.ts";
import { strings } from "./strings.ts";

/** The part of the shell's service the document actions use. */
export type DocShell = Pick<ShellService, "api" | "project" | "reportFailure" | "cite">;

/** The input role of `doc.import`: the uploaded file. */
const FILE_ROLE = "file";

/**
 * @param value - an upload answer.
 * @returns the staged asset id when the answer has one.
 */
function stagedAsset(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("asset" in value)) return null;
  const { asset } = value;
  return typeof asset === "string" && asset !== "" ? asset : null;
}

/**
 * Make the document view's actions.
 * @param shell - the shell's service, or a fake of the part used.
 * @returns the actions.
 */
export function createDocActions(shell: DocShell): DocActions {
  /**
   * @param call - an operation call.
   * @returns the record id; null after a failure, which was reported to the shell.
   */
  const run = async (call: RunCall): Promise<string | null> => {
    try {
      const record = await shell.api.run(call);
      return record.id;
    } catch (error) {
      shell.reportFailure(error);
      return null;
    }
  };

  const create: DocActions["create"] = (name) =>
    run({
      operation: DOC_OPERATIONS.create,
      params: { name, content: "" },
      intent: strings.intents.create(name),
    });

  const addLink: DocActions["addLink"] = (url, title) =>
    run({
      operation: DOC_OPERATIONS.addLink,
      params: title.trim() === "" ? { url } : { url, title },
      intent: strings.intents.addLink(title.trim() === "" ? url : title),
    });

  const importFile: DocActions["importFile"] = async (file) => {
    const { projectId, sessionId } = shell.project.getSnapshot();
    if (projectId === null) {
      shell.reportFailure(new Error(strings.failures.noProject));
      return null;
    }
    try {
      // The project is named, so the bytes go to the project that took the file.
      const answer = await shell.api.upload(
        ASSET_ROUTES.stage,
        {
          project: projectId,
          session: sessionId ?? undefined,
          name: file.name,
          mime: file.type === "" ? "application/octet-stream" : file.type,
        },
        file,
      );
      const asset = stagedAsset(answer);
      if (asset === null) throw new Error(strings.failures.uploadAnswer);
      // The call runs on the project that is open now: stop when the user left it.
      if (shell.project.getSnapshot().projectId !== projectId) return null;
      const record = await shell.api.run({
        operation: DOC_OPERATIONS.import,
        params: {},
        inputs: [{ role: FILE_ROLE, ref: asset }],
        intent: strings.intents.importFile(file.name),
      });
      return record.id;
    } catch (error) {
      const reason = error instanceof Error ? error.message : strings.failures.unknown;
      shell.reportFailure(new Error(strings.failures.upload(file.name, reason)));
      return null;
    }
  };

  const save: DocActions["save"] = async (doc, change) => {
    const params: Record<string, unknown> = { doc: doc.id };
    if (change.name !== undefined) params["name"] = change.name;
    if (change.content !== undefined) params["content"] = change.content;
    const name = change.name ?? doc.name;
    try {
      const record = await shell.api.run({
        operation: DOC_OPERATIONS.update,
        params,
        intent:
          change.content === undefined ? strings.intents.rename(name) : strings.intents.save(name),
      });
      // A changed text reports its new blob; a rename reports none.
      const content: unknown = record.report?.["content"];
      return {
        record: record.id,
        content: change.content !== undefined && typeof content === "string" ? content : null,
        updatedAt: record.created_at,
      };
    } catch (error) {
      shell.reportFailure(error);
      return null;
    }
  };

  const restore: DocActions["restore"] = async (doc, version) =>
    (await run({
      operation: DOC_OPERATIONS.restore,
      params: { doc: doc.id, record: version.record },
      intent: strings.intents.restore(doc.name),
    })) !== null;

  const remove: DocActions["remove"] = async (doc) =>
    (await run({
      operation: DOC_OPERATIONS.delete,
      params: { doc: doc.id },
      intent: strings.intents.remove(doc.name),
    })) !== null;

  const readText: DocActions["readText"] = async (content) => {
    try {
      return await shell.api.text(ASSET_ROUTES.file, { id: content });
    } catch (error) {
      shell.reportFailure(error);
      return null;
    }
  };

  const cite: DocActions["cite"] = (id, name) => {
    shell.cite({ kind: "document", id, label: name });
  };

  return { create, addLink, importFile, save, restore, remove, readText, cite };
}
