// What the gallery does to the project: operation calls and uploads through the shell's
// service. This module sees the service's face only, so its tests run on a hand-made one.
// Spec: docs/archive/PLAN_3-2.md "계약 ②".

import type { Observable, ShellService } from "@cs/ui-shell/service";
import type { GalleryActions, UploadProgress } from "./contract.ts";

/** The part of the shell's service the gallery's actions use. */
export type GalleryShell = Pick<ShellService, "api" | "project" | "reportFailure" | "showChat">;

/** The actions and the upload counter they keep. */
export interface GalleryActionKit {
  actions: GalleryActions;
  uploads: Observable<UploadProgress>;
}

/** Placeholder until the actions are written. */
function unsupported(): Promise<boolean> {
  return Promise.resolve(false);
}

/**
 * Make the gallery's actions.
 * @param shell - the shell's service, or a fake of the part used.
 * @returns the actions and the observable upload counter.
 */
export function createGalleryActions(shell: GalleryShell): GalleryActionKit {
  const uploads: UploadProgress = { active: 0, done: 0, failed: 0 };
  return {
    actions: {
      review: unsupported,
      move: unsupported,
      tag: unsupported,
      remove: unsupported,
      createFolder: unsupported,
      renameFolder: unsupported,
      deleteFolder: unsupported,
      upload: () => undefined,
      cancel: unsupported,
      showChat: shell.showChat,
    },
    uploads: { getSnapshot: () => uploads, subscribe: () => () => undefined },
  };
}
