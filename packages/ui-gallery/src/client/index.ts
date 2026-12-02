// Browser half of the gallery: the center gallery view (`cs-gallery`) and the right-sidebar
// compact asset pool tab (`cs-right-assets`). Exports `inject` and `apply` only; `ctx` stays
// in this file.

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type { SidebarRightTabDefinition } from "@deepseek-ai/dsh-client-ui-sidebar-right/client";
import { CENTER_VIEW_SLOT } from "@cs/ui-shell/center-view";
import type {} from "@cs/ui-shell/service";
import { createGalleryActions } from "./actions.ts";
import type { GalleryInjected } from "./contract.ts";
import { Gallery } from "./Gallery.tsx";
import {
  GALLERY_VIEW_ID,
  GALLERY_VIEW_ORDER,
  RIGHT_ASSETS_TAB_ID,
  RIGHT_ASSETS_TAB_KIND,
} from "./ids.ts";
import { RightAssetsTab, type RightAssetsInjected } from "./RightAssetsTab.tsx";
import { strings } from "./strings.ts";

export const inject = ["slots", "sidebarRightTabs", "csShell"];

const rightAssetsTab: SidebarRightTabDefinition = {
  id: RIGHT_ASSETS_TAB_ID,
  kind: RIGHT_ASSETS_TAB_KIND,
  priority: "builtin",
  title: () => strings.rightTab.title,
  guide: [
    {
      id: RIGHT_ASSETS_TAB_KIND,
      order: 40,
      title: () => strings.rightTab.title,
      description: () => strings.rightTab.description,
    },
  ],
};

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

  const rightInjected: RightAssetsInjected = {
    openDetail: (assetId) => {
      shell.openView(GALLERY_VIEW_ID, { assetId });
    },
    hooks: {
      project: shell.project,
    },
  };
  ctx.effect(() => ctx.sidebarRightTabs.register(rightAssetsTab));
  ctx.slots.inject("sidebar.right.pane.tab", () =>
    ctx.slots.register(
      {
        name: "sidebar.right.pane.tab",
        key: RIGHT_ASSETS_TAB_ID,
        inject: () => rightInjected,
      },
      RightAssetsTab,
    ),
  );
}
