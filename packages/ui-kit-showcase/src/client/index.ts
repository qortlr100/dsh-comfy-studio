// Browser half of the parts showcase: one project view that draws every part of @cs/ui-kit.
// Not a row of the bundle. A patch adds it for development and for the integration tests
// (docs/DESIGN.md "견본"). Exports `inject` and `apply` only; `ctx` stays in this file.

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-ui-theme/client";
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";
import type { ShowcaseInjected } from "./contract.ts";
import { SHOWCASE_VIEW_ID } from "./ids.ts";
import { Showcase } from "./Showcase.tsx";
import { strings } from "./strings.ts";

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
}
