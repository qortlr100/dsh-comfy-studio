// Browser half of the parts showcase: one project view that draws every part of @cs/ui-kit.
// Not a row of the bundle. A patch adds it for development and for the integration tests
// (docs/DESIGN.md "견본"). Exports `inject` and `apply` only; `ctx` stays in this file.

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-ui-theme/client";
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";
import type { ShowcaseInjected } from "./contract.ts";
import { SETTINGS_SECTION_ID, SHOWCASE_VIEW_ID } from "./ids.ts";
import { SettingsProbe } from "./SettingsProbe.tsx";
import type { SettingsProbeProps } from "./SettingsProbe.tsx";
import { Showcase } from "./Showcase.tsx";
import { strings } from "./strings.ts";

// The settings package is not a dependency of ours, so its slot types are declared here: the
// shapes are the ones in its `contract/slots.ts` (dsh 0.2.2-rc.5).
declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "settings.section": { kind: "list"; scope: "root"; owner: SettingsProbeProps };
  }
}

export const inject = ["slots", "theme"];

export function apply(ctx: Context): void {
  const injected: ShowcaseInjected = {
    setScheme(scheme) {
      ctx.theme.setTheme(scheme);
    },
  };
  ctx.slots.inject(CENTER_VIEW_SLOT, () =>
    ctx.slots.register(
      {
        name: CENTER_VIEW_SLOT,
        id: SHOWCASE_VIEW_ID,
        order: 900,
        label: () => strings.viewLabel,
        inject: () => injected,
      },
      Showcase,
    ),
  );
  ctx.slots.inject("settings.section", () =>
    ctx.slots.register(
      {
        name: "settings.section",
        id: SETTINGS_SECTION_ID,
        order: 900,
        label: () => strings.settingsNav,
      },
      SettingsProbe,
    ),
  );
}
