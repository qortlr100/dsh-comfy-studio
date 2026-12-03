// Browser half: one project view in the shell's frame, the references (characters, locations,
// styles). Exports `inject` and `apply` only; `ctx` stays in this file. The project state, the
// view API and the failure toast come from the shell's service (`ctx.csShell`).
// Design: docs/archive/PLAN_3-6.md "캐릭터", docs/archive/PLAN_7-4.md "③ 레퍼런스 화면".

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import { createLibraryActions } from "@cs/ui-library";
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";
import type {} from "@cs/ui-shell/service";
import { createReferenceActions } from "./actions.ts";
import type { ReferenceInjected } from "./contract.ts";
import { VIEW_ID, VIEW_ORDER } from "./ids.ts";
import { KINDS } from "./kinds.ts";
import { ReferenceView } from "./ReferenceView.tsx";
import { strings } from "./strings.ts";

export const inject = ["slots", "csShell"];

export function apply(ctx: Context): void {
  const shell = ctx.csShell;
  const injected: ReferenceInjected = {
    actions: {
      character: createReferenceActions(shell, KINDS.character),
      location: createReferenceActions(shell, KINDS.location),
      style: createReferenceActions(shell, KINDS.style),
    },
    library: createLibraryActions(shell),
    hooks: { project: shell.project },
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
      ReferenceView,
    ),
  );
}
