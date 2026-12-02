// Browser half: the center history view (`cs-history`) and the right-sidebar history tab
// (`cs-right-history`). Exports `inject` and `apply` only; `ctx` stays in this file.

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type { SidebarRightTabDefinition } from "@deepseek-ai/dsh-client-ui-sidebar-right/client";
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";
import type {} from "@cs/ui-shell/service";
import { createHistoryActions } from "./actions.ts";
import type { HistoryInjected } from "./contract.ts";
import { HistoryView } from "./HistoryView.tsx";
import { RIGHT_HISTORY_TAB_ID, RIGHT_HISTORY_TAB_KIND, VIEW_ID, VIEW_ORDER } from "./ids.ts";
import { RightHistoryTab, type RightHistoryInjected } from "./RightHistoryTab.tsx";
import { createHistoryStore } from "./store.ts";
import { strings } from "./strings.ts";

export const inject = ["slots", "sidebarRightTabs", "csShell"];

const QUIET_STEP_REFUSALS: readonly string[] = ["nothing_to_undo", "nothing_to_redo"];

const rightHistoryTab: SidebarRightTabDefinition = {
  id: RIGHT_HISTORY_TAB_ID,
  kind: RIGHT_HISTORY_TAB_KIND,
  priority: "builtin",
  title: () => strings.rightTab.title,
  guide: [
    {
      id: RIGHT_HISTORY_TAB_KIND,
      order: 50,
      title: () => strings.rightTab.title,
      description: () => strings.rightTab.description,
    },
  ],
};

function isQuietStepRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = Reflect.get(error, "code");
  return typeof code === "string" && QUIET_STEP_REFUSALS.includes(code);
}

export function apply(ctx: Context): void {
  const shell = ctx.csShell;
  const actions = createHistoryActions(shell);
  const store = createHistoryStore(shell);
  const injected: HistoryInjected = {
    actions,
    list: store.control,
    hooks: { project: shell.project, labels: shell.operationLabels, history: store.state },
  };
  ctx.slots.inject(CENTER_VIEW_SLOT, () =>
    ctx.slots.register(
      {
        name: CENTER_VIEW_SLOT,
        id: VIEW_ID,
        order: VIEW_ORDER,
        label: () => strings.viewLabel,
        inject: () => injected,
      },
      HistoryView,
    ),
  );

  // Separate store instance for the right tab so filter/watch lifecycle stays independent.
  const rightStore = createHistoryStore(shell);
  const runStep = (step: () => Promise<void>): void => {
    void step().catch((error: unknown) => {
      if (!isQuietStepRefusal(error)) shell.reportFailure(error);
    });
  };
  const rightInjected: RightHistoryInjected = {
    actions,
    moveSteps: {
      undo: () => runStep(() => shell.api.undo()),
      redo: () => runStep(() => shell.api.redo()),
    },
    list: rightStore.control,
    hooks: { project: shell.project, labels: shell.operationLabels, history: rightStore.state },
  };
  ctx.effect(() => ctx.sidebarRightTabs.register(rightHistoryTab));
  ctx.slots.inject("sidebar.right.pane.tab", () =>
    ctx.slots.register(
      {
        name: "sidebar.right.pane.tab",
        key: RIGHT_HISTORY_TAB_ID,
        inject: () => rightInjected,
      },
      RightHistoryTab,
    ),
  );
}
