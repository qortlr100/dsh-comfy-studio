// The settings section's store: the registered servers (they belong to no project, so the shell's
// project state and event stream do not carry them), the connection tests made in this session,
// and the model view of one server. Read when the section mounts and after each save or delete;
// there is no polling and nothing is kept in the browser's storage.
//
// Rules: a read that lands after a newer read started is dropped (sequence numbers); a failed
// read keeps the last good list and says why; a test result belongs to its server and goes when
// that server is saved or deleted; an answer for a model view that was closed or moved on is
// dropped. A typed secret is never here: a draft goes through to the actions and no further.
// This module sees the actions' face only, so its tests run on hand-made ones.

import type { ServerDraft, ServerView } from "@cs/comfy-servers/types";
import type { Observable } from "@cs/ui-shell/service";
import type {
  ModelsState,
  Outcome,
  ServerActions,
  ServersControl,
  ServersState,
  TestEntry,
} from "./contract.ts";
import { defaultFolder } from "./model.ts";
import { errorSentence } from "./strings.ts";

/** The part of the actions the store uses. */
export type StoreActions = Pick<
  ServerActions,
  "list" | "save" | "remove" | "testDraft" | "testStored" | "folders" | "models" | "declareFamily"
>;

/** The store: its observable states and the controls the components call. */
export interface ServersStore {
  readonly servers: Observable<ServersState>;
  readonly models: Observable<ModelsState>;
  readonly control: ServersControl;
}

const INITIAL: ServersState = { phase: "loading", servers: [], error: null, tests: {} };

export const CLOSED_MODELS: ModelsState = {
  id: null,
  folders: null,
  folder: null,
  phase: "idle",
  result: null,
  error: null,
  declaring: null,
  declareError: null,
};

/**
 * Make an observable value.
 * @param initial - the first value.
 * @returns the observable and the function that sets it.
 */
function cell<T>(initial: T): { observable: Observable<T>; get: () => T; set: (next: T) => void } {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      value = next;
      for (const listener of Array.from(listeners)) listener();
    },
    observable: {
      getSnapshot: () => value,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
  };
}

/**
 * Make the store.
 * @param actions - the registry's actions, or a fake of the part used.
 * @returns the store.
 */
export function createServersStore(actions: StoreActions): ServersStore {
  const list = cell<ServersState>(INITIAL);
  const models = cell<ModelsState>(CLOSED_MODELS);
  /** The number of the last list read started. */
  let started = 0;
  /** The number of the last model read (or of the view's opening or closing). */
  let modelSeq = 0;
  /** Per server id: the number of its current test, bumped when its result is dropped. */
  const testTokens = new Map<string, number>();

  const dropTest = (id: string): void => {
    testTokens.set(id, (testTokens.get(id) ?? 0) + 1);
    const tests = Object.fromEntries(
      Object.entries(list.get().tests).filter(([key]) => key !== id),
    );
    list.set({ ...list.get(), tests });
  };

  const readList = async (mine: number): Promise<void> => {
    const outcome = await actions.list();
    if (mine !== started) return;
    const state = list.get();
    if (outcome.status === "ok") {
      const ids = new Set(outcome.value.map((server) => server.id));
      const tests = Object.fromEntries(Object.entries(state.tests).filter(([id]) => ids.has(id)));
      list.set({ phase: "ready", servers: outcome.value, error: null, tests });
    } else if (outcome.status === "failed") {
      list.set({
        ...state,
        phase: state.servers.length === 0 && state.phase !== "ready" ? "failed" : state.phase,
        error: outcome.failure.message,
      });
    }
  };

  const load = (): void => {
    started += 1;
    const mine = started;
    const before = list.get();
    if (before.phase === "failed") list.set({ ...before, phase: "loading", error: null });
    void readList(mine);
  };

  const upsert = (server: ServerView): void => {
    const state = list.get();
    const exists = state.servers.some((item) => item.id === server.id);
    list.set({
      ...state,
      phase: "ready",
      servers: exists
        ? state.servers.map((item) => (item.id === server.id ? server : item))
        : [...state.servers, server],
    });
  };

  const testStored = async (id: string): Promise<void> => {
    // The one lock of a stored test is this entry: a save or a delete of the server drops it
    // (and bumps the token), so a new test can start while the old one is still out.
    const before = list.get().tests[id];
    if (before?.phase === "running") return;
    const token = testTokens.get(id) ?? 0;
    const running: TestEntry = { phase: "running" };
    list.set({ ...list.get(), tests: { ...list.get().tests, [id]: running } });
    const outcome = await actions.testStored(id);
    if ((testTokens.get(id) ?? 0) !== token) return;
    const state = list.get();
    if (outcome.status === "busy") {
      // Not sent: the row is as it was before the click.
      const rest = Object.fromEntries(Object.entries(state.tests).filter(([key]) => key !== id));
      list.set({ ...state, tests: before === undefined ? rest : { ...rest, [id]: before } });
      return;
    }
    const entry: TestEntry =
      outcome.status === "ok"
        ? { phase: "done", result: outcome.value }
        : { phase: "failed", failure: outcome.failure };
    list.set({ ...state, tests: { ...state.tests, [id]: entry } });
    // The server was deleted elsewhere: read the list again so the sentence is true.
    if (outcome.status === "failed" && outcome.failure.code === "unknown_server") load();
  };

  const save = async (id: string | null, draft: ServerDraft): Promise<Outcome<ServerView>> => {
    const outcome = await actions.save(id, draft);
    if (outcome.status === "ok") {
      dropTest(outcome.value.id);
      upsert(outcome.value);
      load();
    } else if (outcome.status === "failed") {
      // Whatever the refusal, the registry may hold something the list does not (a create whose
      // answer was lost, a key removed before a failed write): read it again.
      load();
    }
    return outcome;
  };

  const remove = async (id: string): Promise<Outcome<true>> => {
    const outcome = await actions.remove(id);
    if (outcome.status === "ok") {
      dropTest(id);
      const state = list.get();
      list.set({ ...state, servers: state.servers.filter((server) => server.id !== id) });
      load();
    } else if (outcome.status === "failed") {
      if (outcome.failure.code === "unknown_server") dropTest(id);
      load();
    }
    return outcome;
  };

  const readFiles = async (id: string, folder: string, seq: number): Promise<void> => {
    const outcome = await actions.models(id, folder);
    if (seq !== modelSeq) return;
    const state = models.get();
    if (outcome.status === "ok")
      models.set({ ...state, phase: "ready", result: outcome.value, error: null });
    else if (outcome.status === "failed") {
      models.set({ ...state, phase: "failed", result: null, error: outcome.failure.message });
      if (outcome.failure.code === "unknown_server") load();
    }
  };

  const readFolders = async (id: string, seq: number): Promise<void> => {
    const outcome = await actions.folders();
    if (seq !== modelSeq) return;
    const state = models.get();
    if (outcome.status === "ok") {
      const folder = defaultFolder(outcome.value);
      if (folder === null) {
        models.set({ ...state, phase: "failed", error: errorSentence("malformed") });
        return;
      }
      models.set({ ...state, folders: outcome.value, folder });
      await readFiles(id, folder, seq);
    } else if (outcome.status === "failed") {
      models.set({ ...state, phase: "failed", error: outcome.failure.message });
      if (outcome.failure.code === "unknown_server") load();
    }
  };

  const control: ServersControl = {
    load,
    testStored,
    save,
    remove,
    testDraft: (id, draft) => actions.testDraft(id, draft),
    openModels(id) {
      modelSeq += 1;
      const known = models.get().folders;
      models.set({ ...CLOSED_MODELS, id, folders: known, phase: "loading" });
      if (known === null) {
        void readFolders(id, modelSeq);
        return;
      }
      const folder = defaultFolder(known);
      if (folder === null) {
        void readFolders(id, modelSeq);
        return;
      }
      models.set({ ...models.get(), folder });
      void readFiles(id, folder, modelSeq);
    },
    pickFolder(folder) {
      const state = models.get();
      if (state.id === null || state.folder === folder) return;
      modelSeq += 1;
      models.set({
        ...state,
        folder,
        phase: "loading",
        result: null,
        error: null,
        declaring: null,
        declareError: null,
      });
      void readFiles(state.id, folder, modelSeq);
    },
    async declareFamily(file, family) {
      const open = models.get();
      if (open.id === null || open.folder === null || open.declaring !== null) return;
      const { id, folder } = open;
      const seq = modelSeq;
      models.set({ ...open, declaring: file, declareError: null });
      const outcome = await actions.declareFamily(id, folder, file, family);
      // The view was closed or moved to another folder while the request was out: the new
      // state is not ours to touch, and its own read tells the truth.
      if (seq !== modelSeq) return;
      if (outcome.status === "ok") {
        const again = await actions.models(id, folder);
        if (seq !== modelSeq) return;
        const state = models.get();
        models.set(
          again.status === "ok"
            ? { ...state, declaring: null, result: again.value, phase: "ready", error: null }
            : { ...state, declaring: null },
        );
        return;
      }
      const state = models.get();
      models.set({
        ...state,
        declaring: null,
        declareError: outcome.status === "failed" ? outcome.failure.message : null,
      });
      if (outcome.status === "failed" && outcome.failure.code === "unknown_server") load();
    },
    closeModels() {
      modelSeq += 1;
      models.set({ ...CLOSED_MODELS, folders: models.get().folders });
    },
  };

  return { servers: list.observable, models: models.observable, control };
}
