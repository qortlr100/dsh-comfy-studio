/**
 * Browser half of `@cs/ui-canvas`: registers the `cs-canvas` center view at order `5` (before
 * gallery) and hooks the `/cs/events` `canvas_read` bridge up to answer host agent queries.
 * Holds all `ctx` wiring; React components never see `ctx`.
 */
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";
import type {} from "@cs/ui-shell/service";
import { createCanvasActions } from "./actions.ts";
import { createCanvasAgentBridge } from "./agent-bridge.ts";
import { CanvasView, type CanvasInjected } from "./CanvasView.tsx";
import { CANVAS_VIEW_ID, CANVAS_VIEW_ORDER } from "./ids.ts";
import { strings } from "./strings.ts";

export const inject = ["slots", "csShell"];

export function apply(ctx: Context): void {
  const shell = ctx.csShell;
  const actions = createCanvasActions(shell);
  const agentBridge = createCanvasAgentBridge(shell);
  ctx.effect(() => () => agentBridge.dispose(), "cs-ui-canvas: browser bridge");

  const injected: CanvasInjected = {
    actions,
    agentBridge,
    hooks: {
      project: shell.project,
      progress: shell.progress,
      operations: shell.operations,
    },
  };

  ctx.slots.inject(CENTER_VIEW_SLOT, () =>
    ctx.slots.register(
      {
        name: CENTER_VIEW_SLOT,
        id: CANVAS_VIEW_ID,
        order: CANVAS_VIEW_ORDER,
        label: () => strings.viewLabel,
        inject: () => injected,
      },
      CanvasView,
    ),
  );
}
