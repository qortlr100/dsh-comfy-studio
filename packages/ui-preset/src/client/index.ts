// Browser half of the preset view: one project view in the shell's frame, and the chat cards of
// the two preset tools (`tool.call.toolview`, one entry per tool name, and one entry in
// `conversation.chat.turnTail`). Exports `inject` and `apply` only; `ctx` stays in this file.
// The view API and the failure toast come from the shell's service (`ctx.csShell`).
//
// Presets are global (the dsh home's store), not project records: the project state does not
// hold them and the event stream does not report them. The view keeps its own small store
// (store.ts), shared by the view and the cards, and reads the preset routes again when the view
// mounts, after every write, when a card appears or a turn ends, and — while anything listens —
// when the shell's feed moves (a turn did something). Design: docs/archive/PLAN_3-6.md.

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-chat/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-ui-tool/client";
import { PRESET_TOOLS } from "@cs/preset/types";
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";
import type {} from "@cs/ui-shell/service";
import { createPresetActions } from "./actions.ts";
import type { PresetInjected } from "./contract.ts";
import { TURN_TAIL_ID, VIEW_ID, VIEW_ORDER } from "./ids.ts";
import { PresetView } from "./PresetView.tsx";
import { createPresetStore } from "./store.ts";
import { strings } from "./strings.ts";
import { ToolView } from "./ToolView.tsx";
import { TurnTail } from "./TurnTail.tsx";

export const inject = ["slots", "csShell"];

export function apply(ctx: Context): void {
  const shell = ctx.csShell;
  const store = createPresetStore(shell.api);
  // One face for every registration: the view and the cards read one store and one actions.
  const injected: PresetInjected = {
    actions: createPresetActions(shell, store),
    hooks: { presets: store },
  };
  const face = (): PresetInjected => injected;

  ctx.slots.inject(CENTER_VIEW_SLOT, () =>
    ctx.slots.register(
      {
        name: CENTER_VIEW_SLOT,
        id: VIEW_ID,
        order: VIEW_ORDER,
        label: () => strings.viewLabel,
        inject: face,
      },
      PresetView,
    ),
  );

  ctx.slots.inject("conversation.chat.turnTail", () =>
    ctx.slots.register(
      { name: "conversation.chat.turnTail", id: TURN_TAIL_ID, inject: face },
      TurnTail,
    ),
  );

  for (const tool of [PRESET_TOOLS.create, PRESET_TOOLS.update]) {
    ctx.slots.inject("tool.call.toolview", () =>
      ctx.slots.register({ name: "tool.call.toolview", key: tool, inject: face }, ToolView),
    );
  }

  ctx.effect(() => {
    let revision = shell.project.getSnapshot().revision;
    return shell.project.subscribe(() => {
      const next = shell.project.getSnapshot().revision;
      if (next === revision) return;
      revision = next;
      if (store.watched()) void store.refresh();
    });
  }, "cs-ui-preset: read again when the project moves");
}
