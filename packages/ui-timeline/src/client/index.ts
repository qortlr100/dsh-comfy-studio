// Browser half of `@cs/ui-timeline`: registers the `cs-timeline` center view in `cs.center.view`.

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";
import type {} from "@cs/ui-shell/service";
import { createTimelineActions } from "./actions.ts";
import type { TimelineInjected } from "./contract.ts";
import { TIMELINE_VIEW_ID, TIMELINE_VIEW_ORDER } from "./ids.ts";
import { strings } from "./strings.ts";
import { TimelineView } from "./TimelineView.tsx";

export const inject = ["slots", "csShell"];

export function apply(ctx: Context): void {
  const shell = ctx.csShell;
  const actions = createTimelineActions(shell);
  const injected: TimelineInjected = {
    actions,
    hooks: {
      project: shell.project,
      progress: shell.progress,
      viewFields: shell.viewFields,
    },
  };

  ctx.slots.inject(CENTER_VIEW_SLOT, () =>
    ctx.slots.register(
      {
        name: CENTER_VIEW_SLOT,
        id: TIMELINE_VIEW_ID,
        order: TIMELINE_VIEW_ORDER,
        label: () => strings.viewLabel,
        inject: () => injected,
      },
      TimelineView,
    ),
  );
}
