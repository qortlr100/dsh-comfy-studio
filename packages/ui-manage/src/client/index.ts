// Browser half: the manage view in the shell's frame. Exports `inject` and `apply` only; `ctx`
// stays in this file. The project state, the view API and the failure toast come from the shell's
// service (`ctx.csShell`). Design: docs/archive/PLAN_3-6.md "관리 — `@cs/ui-manage`".

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";
import type {} from "@cs/ui-shell/service";
import { createManageActions } from "./actions.ts";
import type { ManageInjected } from "./contract.ts";
import { VIEW_ID, VIEW_ORDER } from "./ids.ts";
import { ManageView } from "./ManageView.tsx";
import { createStorageStore } from "./store.ts";
import { strings } from "./strings.ts";

export const inject = ["slots", "csShell"];

export function apply(ctx: Context): void {
  const shell = ctx.csShell;
  const { actions, busy } = createManageActions(shell);
  const store = createStorageStore(shell);
  const injected: ManageInjected = {
    actions,
    storage: store.control,
    hooks: { project: shell.project, operations: shell.operations, busy, storage: store.state },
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
      ManageView,
    ),
  );
}
