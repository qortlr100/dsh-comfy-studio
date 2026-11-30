// Browser half of the gallery: one project view in the shell's frame. Exports `inject` and
// `apply` only; `ctx` stays in this file. The project state, the view API and the failure toast
// come from the shell's service (`ctx.csShell`). Design: docs/archive/PLAN_3-2.md.

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";
import type {} from "@cs/ui-shell/service";
import { createGalleryActions } from "./actions.ts";
import type { GalleryInjected } from "./contract.ts";
import { Gallery } from "./Gallery.tsx";
import { GALLERY_VIEW_ID, GALLERY_VIEW_ORDER } from "./ids.ts";
import { strings } from "./strings.ts";

export const inject = ["slots", "csShell"];

export function apply(ctx: Context): void {
  const shell = ctx.csShell;
  const { actions, uploads } = createGalleryActions(shell);
  const injected: GalleryInjected = {
    actions,
    hooks: {
      project: shell.project,
      progress: shell.progress,
      labels: shell.operationLabels,
      uploads,
    },
  };
  ctx.slots.inject(CENTER_VIEW_SLOT, () =>
    ctx.slots.register(
      {
        name: CENTER_VIEW_SLOT,
        id: GALLERY_VIEW_ID,
        order: GALLERY_VIEW_ORDER,
        label: () => strings.viewLabel,
        inject: () => injected,
      },
      Gallery,
    ),
  );
}
