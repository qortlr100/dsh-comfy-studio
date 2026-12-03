// Browser half: one project view in the shell's frame. Exports `inject` and `apply` only;
// `ctx` stays in this file. The project state, the catalog, the view API and the failure toast
// come from the shell's service (`ctx.csShell`). Design: docs/archive/PLAN_3-3.md.

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";
import type {} from "@cs/ui-shell/service";
import { createLibraryActions } from "@cs/ui-library";
import { createWorkflowActions } from "./actions.ts";
import type { WorkflowInjected } from "./contract.ts";
import { VIEW_ID, VIEW_ORDER } from "./ids.ts";
import { strings } from "./strings.ts";
import { WorkflowView } from "./WorkflowView.tsx";

export const inject = ["slots", "csShell"];

export function apply(ctx: Context): void {
  const shell = ctx.csShell;
  const injected: WorkflowInjected = {
    actions: createWorkflowActions(shell),
    library: createLibraryActions(shell),
    hooks: { project: shell.project, catalog: shell.catalog },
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
      WorkflowView,
    ),
  );
}
