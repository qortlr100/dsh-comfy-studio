// Browser half: one project view in the shell's frame. Exports `inject` and `apply` only;
// `ctx` stays in this file. The project state, the view API and the failure toast come from
// the shell's service (`ctx.csShell`). Design: docs/archive/PLAN_3-6.md "캐릭터".

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";
import type {} from "@cs/ui-shell/service";
import { createCharacterActions } from "./actions.ts";
import { CharacterView } from "./CharacterView.tsx";
import type { CharacterInjected } from "./contract.ts";
import { VIEW_ID, VIEW_ORDER } from "./ids.ts";
import { strings } from "./strings.ts";

export const inject = ["slots", "csShell"];

export function apply(ctx: Context): void {
  const shell = ctx.csShell;
  const injected: CharacterInjected = {
    actions: createCharacterActions(shell),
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
      CharacterView,
    ),
  );
}
