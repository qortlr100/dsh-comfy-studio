// What the preset view and the chat cards do: the preset routes, called through the shell's
// view API as the user. Presets are not project records, so no stream event follows a write:
// every write reads the list and the proposals again (the store) before it resolves. This module
// sees the service's face only, so its tests run on a hand-made one.
// Spec: docs/archive/PLAN_3-6.md "프리셋 — `@cs/ui-preset`".

import { PRESET_ROUTES } from "@cs/preset/types";
import type { ShellService } from "@cs/ui-shell/service";
import type { PresetActions, PresetStore, PresetWrite } from "./contract.ts";
import {
  failureCode,
  isPreset,
  isPresetInfo,
  isProposal,
  isVersion,
  isVersionInfo,
  listOf,
} from "./guards.ts";
import { strings } from "./strings.ts";

/** The part of the shell's service the actions use. */
export type PresetShell = Pick<ShellService, "api" | "reportFailure">;

/** The part of the store the actions use. */
export type PresetRefresher = Pick<PresetStore, "refresh">;

/**
 * @param route - the route that answered.
 * @returns the failure of an answer that does not have the expected shape.
 */
function malformed(route: string): Error {
  return new Error(strings.failures.malformed(route));
}

/**
 * Make the actions.
 * @param shell - the shell's service, or a fake of the part used.
 * @param store - the store the writes read again.
 * @returns the actions.
 */
export function createPresetActions(shell: PresetShell, store: PresetRefresher): PresetActions {
  /** The proposals whose decision is on its way. */
  const deciding = new Set<string>();

  /**
   * Run a read; a failure goes to the toast.
   * @returns the value, or null.
   */
  const reading = async <T>(work: () => Promise<T>): Promise<T | null> => {
    try {
      return await work();
    } catch (failure) {
      shell.reportFailure(failure);
      return null;
    }
  };

  /**
   * Run a write, then read the lists again whatever happened.
   * @returns the value, or null after a failure that went to the toast.
   */
  const writing = async <T>(
    work: () => Promise<T>,
    quiet: (code: string | null) => boolean = () => false,
  ): Promise<{ value: T } | { failure: unknown; code: string | null }> => {
    try {
      return { value: await work() };
    } catch (failure) {
      const code = failureCode(failure);
      if (!quiet(code)) shell.reportFailure(failure);
      return { failure, code };
    } finally {
      await store.refresh();
    }
  };

  /** A write that answers a preset; `name_taken` is the editor's to show. */
  const presetWrite = async (route: string, body: unknown): Promise<PresetWrite> => {
    const result = await writing(
      async () => {
        const answer = await shell.api.post(route, body);
        if (!isPreset(answer)) throw malformed(route);
        return answer;
      },
      (code) => code === "name_taken",
    );
    if ("value" in result) return { ok: true, preset: result.value };
    return { ok: false, nameTaken: result.code === "name_taken" };
  };

  return {
    refresh: () => store.refresh(),

    loadPreset: (id) =>
      reading(async () => {
        const answer = await shell.api.get(PRESET_ROUTES.one, { id });
        if (!isPreset(answer)) throw malformed(PRESET_ROUTES.one);
        return answer;
      }),

    loadVersions: (id) =>
      reading(async () => {
        const list = listOf(await shell.api.get(PRESET_ROUTES.versions, { id }), isVersionInfo);
        if (list === null) throw malformed(PRESET_ROUTES.versions);
        return list;
      }),

    loadVersion: (id, seq) =>
      reading(async () => {
        const answer = await shell.api.get(PRESET_ROUTES.versions, { id, seq: String(seq) });
        if (!isVersion(answer)) throw malformed(PRESET_ROUTES.versions);
        return answer;
      }),

    create: (body) => presetWrite(PRESET_ROUTES.one, body),

    update: (body) => presetWrite(PRESET_ROUTES.update, body),

    remove: async (id) => {
      const result = await writing(() => shell.api.post(PRESET_ROUTES.delete, { id }));
      return "value" in result;
    },

    restore: async (id, seq) => {
      const result = await writing(async () => {
        const answer = await shell.api.post(PRESET_ROUTES.restore, { id, seq });
        if (!isPreset(answer)) throw malformed(PRESET_ROUTES.restore);
        return answer;
      });
      return "value" in result ? result.value : null;
    },

    addTemplates: async () => {
      const result = await writing(async () => {
        const made = listOf(await shell.api.post(PRESET_ROUTES.templates, {}), isPresetInfo);
        if (made === null) throw malformed(PRESET_ROUTES.templates);
        return made.length;
      });
      return "value" in result ? result.value : null;
    },

    decide: async (proposal, decision) => {
      if (deciding.has(proposal)) return false;
      deciding.add(proposal);
      try {
        // `busy` (another decision of it is under way) and `unknown_proposal` (gone) go to the
        // toast too; the read afterwards shows what the proposal is now.
        const result = await writing(async () => {
          const answer: unknown = await shell.api.post(PRESET_ROUTES.decide, {
            id: proposal,
            decision,
          });
          const decided: unknown =
            typeof answer === "object" && answer !== null
              ? Reflect.get(answer, "proposal")
              : undefined;
          if (!isProposal(decided)) throw malformed(PRESET_ROUTES.decide);
          return decided;
        });
        return "value" in result;
      } finally {
        deciding.delete(proposal);
      }
    },
  };
}
