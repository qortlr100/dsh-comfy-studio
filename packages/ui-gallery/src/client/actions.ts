// What the gallery does to the project: operation calls and uploads through the shell's
// service. This module sees the service's face only, so its tests run on a hand-made one.
// Spec: docs/archive/PLAN_3-2.md "계약 ②".

import { ASSET_LIMITS, ASSET_OPERATIONS, ASSET_ROUTES } from "@cs/asset/types";
import { CHAR_OPERATIONS } from "@cs/character/types";
import { LOC_OPERATIONS } from "@cs/location/types";
import { STYLE_OPERATIONS } from "@cs/style/types";
import type { Observable, RunCall, ShellService } from "@cs/ui-shell/service";
import type { AddReferenceInput, GalleryActions, UploadProgress } from "./contract.ts";
import { TIMELINE_VIEW_ID, WORKFLOW_VIEW_ID } from "./ids.ts";
import { strings } from "./strings.ts";

/** The part of the shell's service the gallery's actions use. */
export type GalleryShell = Pick<
  ShellService,
  "api" | "project" | "reportFailure" | "reportNotice" | "showChat" | "cite" | "openView"
>;

/** The actions and the upload counter they keep. */
export interface GalleryActionKit {
  actions: GalleryActions;
  uploads: Observable<UploadProgress>;
}

/** The most files sent at the same time. */
export const MAX_PARALLEL_UPLOADS = 3;

/** The input role of the asset operations that change assets: it takes many assets at once. */
const ASSET_ROLE = "asset";

/**
 * @param ids - asset ids.
 * @returns the inputs of one call that names all of them.
 */
function assetInputs(ids: readonly string[]): { role: string; ref: string }[] {
  // The view API takes a ref as a string; an asset's ref is its id.
  return ids.map((id) => ({ role: ASSET_ROLE, ref: id }));
}

/**
 * @param list - a list.
 * @param size - the most entries of a chunk.
 * @returns the list cut into chunks of at most `size` entries.
 */
function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < list.length; at += size) out.push(list.slice(at, at + size));
  return out;
}

/**
 * Make the gallery's actions.
 * @param shell - the shell's service, or a fake of the part used.
 * @returns the actions and the observable upload counter.
 */
export function createGalleryActions(shell: GalleryShell): GalleryActionKit {
  /**
   * Run calls one after the other and stop at the first failure.
   * @param calls - the calls, in order.
   * @returns whether every call was accepted; a failure was reported to the shell.
   */
  const runAll = async (calls: readonly RunCall[]): Promise<boolean> => {
    // The view API runs a call on the project that is open when the call starts. A gesture is
    // about the project it was made in: when the user opens another one between two calls, the
    // rest is not run there (an asset id is a content hash and can exist in both projects).
    const project = shell.project.getSnapshot().projectId;
    try {
      for (const call of calls) {
        if (shell.project.getSnapshot().projectId !== project) return false;
        await shell.api.run(call);
      }
      return true;
    } catch (error) {
      shell.reportFailure(error);
      return false;
    }
  };

  const review: GalleryActions["review"] = (ids, value) =>
    runAll(
      ids.length === 0
        ? []
        : [
            {
              operation: ASSET_OPERATIONS.review,
              params: { review: value },
              inputs: assetInputs(ids),
              intent:
                value === "adopted"
                  ? strings.intents.adopt(ids.length)
                  : strings.intents.hold(ids.length),
            },
          ],
    );

  const move: GalleryActions["move"] = (ids, folder) =>
    runAll(
      ids.length === 0
        ? []
        : [
            {
              operation: ASSET_OPERATIONS.move,
              params: folder === null ? {} : { folder },
              inputs: assetInputs(ids),
              intent: strings.intents.move(ids.length),
            },
          ],
    );

  const tag: GalleryActions["tag"] = (ids, add, remove) => {
    if (ids.length === 0) return Promise.resolve(true);
    const adds = chunks(add, ASSET_LIMITS.tagsPerCall);
    const removes = chunks(remove, ASSET_LIMITS.tagsPerCall);
    const calls: RunCall[] = [];
    for (let at = 0; at < Math.max(adds.length, removes.length); at += 1) {
      const params: Record<string, unknown> = {};
      const addChunk = adds[at];
      const removeChunk = removes[at];
      if (addChunk !== undefined) params["add"] = addChunk;
      if (removeChunk !== undefined) params["remove"] = removeChunk;
      calls.push({
        operation: ASSET_OPERATIONS.tag,
        params,
        inputs: assetInputs(ids),
        intent: strings.intents.tag(ids.length),
      });
    }
    return runAll(calls);
  };

  const remove: GalleryActions["remove"] = (ids) =>
    runAll(
      ids.length === 0
        ? []
        : [
            {
              operation: ASSET_OPERATIONS.delete,
              params: {},
              inputs: assetInputs(ids),
              intent: strings.intents.remove(ids.length),
            },
          ],
    );

  const createFolder: GalleryActions["createFolder"] = (name, parent) =>
    runAll([
      {
        operation: ASSET_OPERATIONS.folderCreate,
        params: parent === null ? { name } : { name, parent },
        intent: strings.intents.createFolder(name),
      },
    ]);

  const renameFolder: GalleryActions["renameFolder"] = (id, name) =>
    runAll([
      {
        operation: ASSET_OPERATIONS.folderUpdate,
        params: { folder: id, name },
        intent: strings.intents.renameFolder(name),
      },
    ]);

  const deleteFolder: GalleryActions["deleteFolder"] = (id) =>
    runAll([
      {
        operation: ASSET_OPERATIONS.folderDelete,
        params: { folder: id },
        intent: strings.intents.deleteFolder,
      },
    ]);

  const cancel: GalleryActions["cancel"] = async (record) => {
    try {
      await shell.api.cancelRecord(record);
      return true;
    } catch (error) {
      shell.reportFailure(error);
      return false;
    }
  };

  // Uploads: a queue with at most MAX_PARALLEL_UPLOADS in flight. The counter is replaced, not
  // changed, so a subscriber sees one new object per change.
  let progress: UploadProgress = { active: 0, done: 0, failed: 0 };
  const listeners = new Set<() => void>();
  const publish = (next: UploadProgress): void => {
    progress = next;
    for (const listener of Array.from(listeners)) listener();
  };
  /** A file waiting to be sent, with the project and session that took it. */
  interface QueuedUpload {
    file: File;
    folder: string | null;
    project: string;
    session: string | null;
  }
  const queue: QueuedUpload[] = [];

  const send = async ({ file, folder, project, session }: QueuedUpload): Promise<void> => {
    try {
      // The project is named, so the file goes to the library that took it even when the user
      // has opened another project (or gone home) while it waited in the queue.
      await shell.api.upload(
        ASSET_ROUTES.upload,
        {
          project,
          session: session ?? undefined,
          name: file.name,
          mime: file.type === "" ? "application/octet-stream" : file.type,
          folder: folder ?? undefined,
        },
        file,
      );
      publish({ ...progress, active: progress.active - 1, done: progress.done + 1 });
    } catch (error) {
      publish({ ...progress, active: progress.active - 1, failed: progress.failed + 1 });
      const reason = error instanceof Error ? error.message : strings.failures.uploadUnknown;
      shell.reportFailure(new Error(strings.failures.upload(file.name, reason)));
    }
    pump();
  };

  function pump(): void {
    while (progress.active < MAX_PARALLEL_UPLOADS) {
      const next = queue.shift();
      if (next === undefined) return;
      publish({ ...progress, active: progress.active + 1 });
      void send(next);
    }
  }

  const upload: GalleryActions["upload"] = (files, folder) => {
    const { projectId, sessionId } = shell.project.getSnapshot();
    if (projectId === null) {
      shell.reportFailure(new Error(strings.failures.noProject));
      return;
    }
    for (const file of files) {
      queue.push({ file, folder, project: projectId, session: sessionId });
    }
    pump();
  };

  const uploads: Observable<UploadProgress> = {
    getSnapshot: () => progress,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  const cite: GalleryActions["cite"] = (id, name) => {
    shell.cite({ kind: "asset", id, label: name });
  };

  const useInWorkflow: GalleryActions["useInWorkflow"] = (workflowId, fieldId, assetId) => {
    shell.openView(WORKFLOW_VIEW_ID, { workflowId, fieldId, assetId, tab: "run" });
  };

  const insertIntoTimeline: GalleryActions["insertIntoTimeline"] = (assetId, kind) => {
    shell.openView(TIMELINE_VIEW_ID, { insertAssetId: assetId, assetKind: kind });
  };

  const addToReference: GalleryActions["addToReference"] = async (input: AddReferenceInput) => {
    const trimmedNote = input.note.trim();
    const call: RunCall =
      input.kind === "character"
        ? {
            operation: CHAR_OPERATIONS.addReferences,
            params:
              trimmedNote === ""
                ? { character: input.targetId, role: input.role }
                : { character: input.targetId, role: input.role, note: trimmedNote },
            inputs: [{ role: "image", ref: input.assetId }],
            intent: strings.intents.addReference(input.targetName),
          }
        : input.kind === "location"
          ? {
              operation: LOC_OPERATIONS.addReferences,
              params:
                trimmedNote === ""
                  ? { location: input.targetId, role: input.role }
                  : { location: input.targetId, role: input.role, note: trimmedNote },
              inputs: [{ role: "image", ref: input.assetId }],
              intent: strings.intents.addReference(input.targetName),
            }
          : {
              operation: STYLE_OPERATIONS.addReferences,
              params:
                trimmedNote === ""
                  ? { style: input.targetId, role: input.role }
                  : { style: input.targetId, role: input.role, note: trimmedNote },
              inputs: [{ role: "image", ref: input.assetId }],
              intent: strings.intents.addReference(input.targetName),
            };
    const ok = await runAll([call]);
    if (ok) shell.reportNotice(strings.notices.referenceAdded(input.targetName));
    return ok;
  };

  return {
    actions: {
      review,
      move,
      tag,
      remove,
      createFolder,
      renameFolder,
      deleteFolder,
      upload,
      cancel,
      showChat: shell.showChat,
      cite,
      useInWorkflow,
      insertIntoTimeline,
      addToReference,
    },
    uploads,
  };
}
