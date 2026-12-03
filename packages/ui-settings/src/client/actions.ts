// What the settings section asks of the registry's routes: one call each, through the shell's view
// API. It keeps the in-flight locks (one save or delete at a time; one draft test at a time) so a
// second click cannot send a second request, and turns a failure into a sentence for the user. The
// test of a stored server is locked by its entry in the store instead, which a save or a delete of
// that server drops. Nothing here rejects, logs, or puts a request body into a sentence: a
// typed secret travels in the request body only. This module sees the service's face only, so its
// tests run on a hand-made one. Spec: docs/archive/PLAN_3-5.md "화면".

import { SERVER_ROUTES } from "@cs/comfy-servers/types";
import type { ServerDraft } from "@cs/comfy-servers/types";
import type { ShellService } from "@cs/ui-shell/service";
import type { ActionBusy, Failure, FormOp, Outcome, ServerActions } from "./contract.ts";
import {
  foldersOf,
  isDeclared,
  isDeleted,
  isModelsResult,
  isTestResult,
  serverOf,
  serversOf,
} from "./guards.ts";
import { errorSentence } from "./strings.ts";

/** The part of the shell's service the actions use. */
export interface ServerShell {
  globalApi: ShellService["globalApi"];
}

/** The longest server sentence kept as secondary text. */
const DETAIL_CHARS = 300;

/** An answer that does not have the shape the route promises. */
class MalformedAnswer extends Error {
  readonly code = "malformed";
}

/**
 * @param failure - what a request rejected with.
 * @returns the failure as the screen shows it. The server's own sentence is kept for
 *   `invalid_request` only (it names the field and never repeats a secret).
 */
export function failureOf(failure: unknown): Failure {
  if (failure instanceof Error && "code" in failure && typeof failure.code === "string") {
    const code = failure.code;
    return {
      code,
      message: errorSentence(code),
      detail:
        code === "invalid_request" && failure.message.trim() !== ""
          ? failure.message.trim().slice(0, DETAIL_CHARS)
          : null,
    };
  }
  return { code: "network", message: errorSentence("network"), detail: null };
}

/**
 * @param run - a call of a route.
 * @returns its value, or the failure as the screen shows it. Never rejects.
 */
async function attempt<T>(run: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { status: "ok", value: await run() };
  } catch (failure) {
    return { status: "failed", failure: failureOf(failure) };
  }
}

/**
 * Make the actions.
 * @param shell - the shell's service, or a fake of the part used.
 * @returns the actions and their busy flag.
 */
export function createServerActions(shell: ServerShell): ServerActions {
  let busy: ActionBusy = { op: null, draftTest: false };
  const listeners = new Set<() => void>();
  const publish = (next: ActionBusy): void => {
    busy = next;
    for (const listener of Array.from(listeners)) listener();
  };

  /** Run a save or a delete under the write lock: only one at a time. */
  const exclusive = async <T>(op: FormOp, run: () => Promise<T>): Promise<Outcome<T>> => {
    if (busy.op !== null) return { status: "busy" };
    publish({ ...busy, op });
    try {
      return await attempt(run);
    } finally {
      publish({ ...busy, op: null });
    }
  };

  return {
    list: () =>
      attempt(async () => {
        const servers = serversOf(await shell.globalApi.get(SERVER_ROUTES.list));
        if (servers === null) throw new MalformedAnswer();
        return servers;
      }),

    save: (id: string | null, draft: ServerDraft) =>
      exclusive("save", async () => {
        const server = serverOf(
          await shell.globalApi.post(SERVER_ROUTES.save, id === null ? { draft } : { id, draft }),
        );
        if (server === null) throw new MalformedAnswer();
        return server;
      }),

    remove: (id: string) =>
      exclusive("delete", async () => {
        if (!isDeleted(await shell.globalApi.post(SERVER_ROUTES.delete, { id })))
          throw new MalformedAnswer();
        return true as const;
      }),

    testDraft: async (id: string | null, draft: ServerDraft) => {
      if (busy.draftTest) return { status: "busy" };
      publish({ ...busy, draftTest: true });
      try {
        return await attempt(async () => {
          const result = await shell.globalApi.post(
            SERVER_ROUTES.test,
            id === null ? { draft } : { id, draft },
          );
          if (!isTestResult(result)) throw new MalformedAnswer();
          return result;
        });
      } finally {
        publish({ ...busy, draftTest: false });
      }
    },

    testStored: (id: string) =>
      attempt(async () => {
        const result = await shell.globalApi.post(SERVER_ROUTES.test, { id });
        if (!isTestResult(result)) throw new MalformedAnswer();
        return result;
      }),

    folders: () =>
      attempt(async () => {
        const folders = foldersOf(await shell.globalApi.get(SERVER_ROUTES.folders));
        if (folders === null) throw new MalformedAnswer();
        return folders;
      }),

    models: (id: string, folder: string) =>
      attempt(async () => {
        const result = await shell.globalApi.get(SERVER_ROUTES.models, { id, folder });
        if (!isModelsResult(result)) throw new MalformedAnswer();
        return result;
      }),

    declareFamily: (id: string, folder: string, file: string, family: string | null) =>
      attempt(async () => {
        const answer = await shell.globalApi.post(SERVER_ROUTES.family, {
          id,
          folder,
          file,
          family,
        });
        if (!isDeclared(answer)) throw new MalformedAnswer();
        return true as const;
      }),

    busy: {
      getSnapshot: () => busy,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
  };
}
