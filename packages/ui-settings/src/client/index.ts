// Browser half: one section of dsh's settings screen for the registered ComfyUI servers. Exports
// `inject` and `apply` only; `ctx` stays in this file. The routes come through the shell's
// service (`ctx.csShell`). Design: docs/archive/PLAN_3-5.md "화면".

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@cs/ui-shell/service";
import { createServerActions } from "./actions.ts";
import type { SettingsInjected } from "./contract.ts";
import { SECTION_ID, SECTION_ORDER } from "./ids.ts";
import { SettingsView } from "./SettingsView.tsx";
import { createServersStore } from "./store.ts";
import { strings } from "./strings.ts";

export const inject = ["slots", "csShell"];

export function apply(ctx: Context): void {
  const actions = createServerActions(ctx.csShell);
  const store = createServersStore(actions);
  const injected: SettingsInjected = {
    control: store.control,
    hooks: { servers: store.servers, models: store.models, busy: actions.busy },
  };
  ctx.slots.inject("settings.section", () =>
    ctx.slots.register(
      {
        name: "settings.section",
        id: SECTION_ID,
        order: SECTION_ORDER,
        label: () => strings.nav,
        inject: () => injected,
      },
      SettingsView,
    ),
  );
}
