// Browser half: the history view in the shell's frame. Exports `inject` and `apply` only; `ctx`
// stays in this file. The project state, the view API and the failure toast come from the shell's
// service (`ctx.csShell`). Design: docs/archive/PLAN_3-6.md "기록 — `@cs/ui-history`".

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";
import type {} from "@cs/ui-shell/service";
import { createHistoryActions } from "./actions.ts";
import type { HistoryInjected } from "./contract.ts";
import { HistoryView } from "./HistoryView.tsx";
import { VIEW_ID, VIEW_ORDER } from "./ids.ts";
import { createHistoryStore } from "./store.ts";
import { strings } from "./strings.ts";

export const inject = ["slots", "csShell"];

export function apply(ctx: Context): void {
  const shell = ctx.csShell;
  const store = createHistoryStore(shell);
  const injected: HistoryInjected = {
    actions: createHistoryActions(shell),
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
}
