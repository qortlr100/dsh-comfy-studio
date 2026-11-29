// What the manage view does to the project's settings: one operation call per switch, through the
// shell's service. It also keeps which writes are under way so a switch can be disabled meanwhile.
// This module sees the service's face only, so its tests run on a hand-made one.
// Spec: docs/archive/PLAN_3-6.md "관리 — `@cs/ui-manage`".

import type { Observable, ShellService } from "@cs/ui-shell/service";
import type { AgentSetting, ManageActions, SettingsBusy } from "./contract.ts";
import { SETTING_OPERATIONS } from "./model.ts";
import { strings } from "./strings.ts";

/** The part of the shell's service the manage actions use. */
export type ManageShell = Pick<ShellService, "api" | "reportFailure">;

/** The actions and the busy flags they keep. */
export interface ManageActionKit {
  actions: ManageActions;
  busy: Observable<SettingsBusy>;
}

/**
 * @param setting - which setting.
 * @param on - the new value.
 * @returns the gesture's description for the history list.
 */
function intentOf(setting: AgentSetting, on: boolean): string {
  return setting === "gen" ? strings.agent.genIntent(on) : strings.agent.blenderIntent(on);
}

/**
 * Make the manage view's actions.
 * @param shell - the shell's service, or a fake of the part used.
 * @returns the actions and the observable busy flags. An action never rejects: a failure is
 *   reported to the shell and the promise resolves `false`. A switch that is busy ignores a second
 *   call.
 */
export function createManageActions(shell: ManageShell): ManageActionKit {
  let busy: SettingsBusy = { gen: false, blender: false };
  const listeners = new Set<() => void>();
  const publish = (next: SettingsBusy): void => {
    busy = next;
    for (const listener of listeners) listener();
  };

  const actions: ManageActions = {
    async setAgentRun(setting, on) {
      if (busy[setting]) return false;
      publish({ ...busy, [setting]: true });
      try {
        await shell.api.run({
          operation: SETTING_OPERATIONS[setting],
          params: { agent_run: on },
          intent: intentOf(setting, on),
        });
        return true;
      } catch (failure) {
        shell.reportFailure(failure);
        return false;
      } finally {
        publish({ ...busy, [setting]: false });
      }
    },
  };

  return {
    actions,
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
