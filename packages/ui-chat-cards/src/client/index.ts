// Browser half of the chat cards: the cards of our operation tools in the conversation, the
// proposals that follow a finished turn, and after a chat's last turn the pending proposals and
// latest reviews of the sessions it delegated to. Exports `inject` and `apply` only; `ctx` stays in this
// file. The project state and the decision call come from the shell's service (`ctx.csShell`).
// Design: docs/archive/PLAN_3-4.md.
//
// `tool.call.toolview` is keyed by the exact tool name, so there is one entry per agent tool of
// the operation list. That list arrives after the first paint and is read again on the stream's
// `catalog` event: the entries follow it (a tool that appears gets its entry, one that goes
// away loses it), and all of them end with the plugin.

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-chat/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-ui-tool/client";
import type {} from "@cs/ui-shell/service";
import { createChatCardActions } from "./actions.ts";
import type { ChatCardsInjected } from "./contract.ts";
import { agentTools } from "./model.ts";
import { ToolView } from "./ToolView.tsx";
import { TurnTail } from "./TurnTail.tsx";
import { createTurnTails } from "./turn-tails.ts";

export const inject = ["slots", "csShell"];

/** The id of the turn-tail entry. */
const TURN_TAIL_ID = "cs-chat-cards";

export function apply(ctx: Context): void {
  const shell = ctx.csShell;
  // One face for every registration: the tool views and the tail read one feed and one actions.
  const turnTails = createTurnTails();
  const injected: ChatCardsInjected = {
    actions: createChatCardActions(shell),
    turnTails,
    hooks: { project: shell.project, operations: shell.operations, lastTurns: turnTails },
  };
  const face = (): ChatCardsInjected => injected;

  ctx.slots.inject("conversation.chat.turnTail", () =>
    ctx.slots.register(
      { name: "conversation.chat.turnTail", id: TURN_TAIL_ID, inject: face },
      TurnTail,
    ),
  );

  ctx.effect(() => {
    /** The registration of each tool view, by tool name. */
    const views = new Map<string, () => void>();
    const sync = (): void => {
      const tools = new Set(agentTools(shell.operations.getSnapshot()).map(({ tool }) => tool));
      for (const [tool, dispose] of Array.from(views)) {
        if (tools.has(tool)) continue;
        views.delete(tool);
        dispose();
      }
      for (const tool of tools) {
        if (views.has(tool)) continue;
        views.set(
          tool,
          ctx.slots.inject("tool.call.toolview", () =>
            ctx.slots.register({ name: "tool.call.toolview", key: tool, inject: face }, ToolView),
          ),
        );
      }
    };
    sync();
    const unsubscribe = shell.operations.subscribe(sync);
    return () => {
      unsubscribe();
      for (const dispose of views.values()) dispose();
      views.clear();
    };
  }, "cs-chat-cards: tool views");
}
