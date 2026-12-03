// What the library dialog does: the shared library's routes (global, owner only) and the
// operations that import and sync (run as the user on the open project). This module sees the
// shell service's face only, so its tests run on a hand-made one.

import { LIBRARY_ROUTES } from "@cs/library/types";
import type { ShellService } from "@cs/ui-shell/service";
import type { LibraryActions, Outcome } from "./contract.ts";
import { failureMessage, KIND_OPERATIONS, parseList, parsePublished } from "./model.ts";
import { KIND_LABELS, strings } from "./strings.ts";

/** The part of the shell's service the actions use. */
export type LibraryShell = Pick<
  ShellService,
  "api" | "globalApi" | "project" | "reportFailure" | "reportNotice"
>;

/**
 * Run a route call and turn a refusal into an outcome with a sentence.
 * @param call - the call.
 * @returns what it answered, or the sentence of its failure.
 */
async function guarded<T>(call: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
  try {
    return await call();
  } catch (error) {
    return { ok: false, message: failureMessage(error) };
  }
}

/** @returns the outcome of a route that answered something that is not what it promises. */
function unreadable<T>(): Outcome<T> {
  return { ok: false, message: strings.failures.unreadable };
}

/**
 * Make the dialog's actions.
 * @param shell - the shell's service, or a fake of the part used.
 * @returns the actions.
 */
export function createLibraryActions(shell: LibraryShell): LibraryActions {
  return {
    list: (kind) =>
      guarded(async () => {
        const answer = await shell.globalApi.get(LIBRARY_ROUTES.list, { kind });
        const items = parseList(answer, kind);
        return items === null ? unreadable() : { ok: true, value: items };
      }),

    publish: (kind, project, item, options) =>
      guarded(async () => {
        const answer = await shell.globalApi.post(LIBRARY_ROUTES.publish, {
          kind,
          project,
          item: item.id,
          ...(options?.sharedId === undefined ? {} : { id: options.sharedId }),
        });
        const info = parsePublished(answer);
        if (info === null) return unreadable();
        shell.reportNotice(
          options?.sharedId === undefined
            ? strings.notices.published(info.name)
            : strings.notices.updated(info.name),
        );
        return { ok: true, value: info };
      }),

    rename: (id, name) =>
      guarded(async () => {
        const answer = await shell.globalApi.post(LIBRARY_ROUTES.rename, { id, name });
        const info = parsePublished(answer);
        shell.reportNotice(strings.notices.renamed(info === null ? name : info.name));
        return { ok: true, value: null };
      }),

    remove: (id, name) =>
      guarded(async () => {
        await shell.globalApi.post(LIBRARY_ROUTES.delete, { id });
        shell.reportNotice(strings.notices.deleted(name));
        return { ok: true, value: null };
      }),

    importShared: async (kind, shared) => {
      try {
        const record = await shell.api.run({
          operation: KIND_OPERATIONS[kind].importShared,
          params: { shared_id: shared.id },
          intent: strings.intents.import(KIND_LABELS[kind], shared.name),
        });
        shell.reportNotice(strings.notices.imported(shared.name));
        return record.id;
      } catch (error) {
        shell.reportFailure(error);
        return null;
      }
    },

    syncShared: async (kind, item, shared) => {
      const operations = KIND_OPERATIONS[kind];
      try {
        await shell.api.run({
          operation: operations.syncShared,
          params: { [operations.syncParam]: item.id },
          intent: strings.intents.sync(KIND_LABELS[kind], shared.name),
        });
        shell.reportNotice(strings.notices.synced(item.name));
        return true;
      } catch (error) {
        shell.reportFailure(error);
        return false;
      }
    },
  };
}
