// Browser half of the shell: our brand, navigator and center in place of dsh's, the chat as a
// right-panel tab, and the service `ctx.csShell` the screen packages read the open project
// through (service.ts, project-feed.ts, view-api.ts; `fetch` and `EventSource` are handed in
// from here). This entry exports `inject` and `apply` only. `ctx` stays in this file, in
// host.ts (the one reader of dsh services for actions.ts, follow.ts and the navigator's search,
// whose `ctx` wrappers are one line each), views.ts and chrome.ts; React components get what they need through the
// registrations' `inject` factory (docs/DSH.md "업스트림의 브라우저 코드 규칙").
// Design: docs/archive/PLAN_3-0.md.

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-api-session-controller/client";
import type {} from "@deepseek-ai/dsh-api-workspace-controller/client";
import type {} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type {} from "@deepseek-ai/dsh-client-ui-layout/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-ui-sidebar/client";
import type {} from "@deepseek-ai/dsh-client-ui-sidebar-right/client";
import type { SidebarRightTabDefinition } from "@deepseek-ai/dsh-client-ui-sidebar-right/client";
import type {} from "@deepseek-ai/dsh-client-ui-workspace/client";
import { createActions, projectReader } from "./actions.ts";
import { createShellClient } from "./api.ts";
import { BrandMark, BrandName } from "./Brand.tsx";
import { Center } from "./Center.tsx";
import { ChatTab } from "./ChatTab.tsx";
import { applyChrome } from "./chrome.ts";
import type { ShellInjected } from "./contract.ts";
import { FailureToast } from "./FailureToast.tsx";
import { followShell } from "./follow.ts";
import { hostOf } from "./host.ts";
import { CHAT_TAB_ID, CHAT_TAB_KIND, FAILURE_TOAST_ID } from "./ids.ts";
import { Navigator } from "./Navigator.tsx";
import { NewProjectButton } from "./NewProjectButton.tsx";
import { openEventSource } from "./event-stream.ts";
import { createProjectFeed } from "./project-feed.ts";
import { createConversationSearch } from "./search.ts";
import type { Observable, ShellService, ViewFields } from "./service.ts";
import { createShellStore } from "./store.ts";
import { strings } from "./strings.ts";
import { installUndoKeys } from "./undo-keys.ts";
import { createFeedReads, createGlobalApi, createViewApi } from "./view-api.ts";
import { followCenterViews } from "./views.ts";

export const inject = [
  "slots",
  "sidebarRightTabs",
  "sidebarRight",
  "workspaces",
  "sessions",
  "uiWorkspace",
  "layout",
];

const chatTab: SidebarRightTabDefinition = {
  id: CHAT_TAB_ID,
  kind: CHAT_TAB_KIND,
  priority: "builtin",
  // The composer keeps its draft and its binding to the session editor while another tab shows.
  keepMounted: true,
  title: () => strings.chat,
  guide: [
    {
      id: CHAT_TAB_KIND,
      order: 30,
      title: () => strings.chat,
      description: () => strings.chatDescription,
    },
  ],
};

/** The browser's `fetch`, called as a plain function: it refuses another `this`. */
const fetchImpl: typeof fetch = (input, init) => fetch(input, init);

export function apply(ctx: Context): void {
  const store = createShellStore();
  const client = createShellClient(fetchImpl);
  // One project-list read for the actions and the subscriptions, so they count reads together.
  const readProjects = projectReader(store, client);

  // The open project's state, read once for every screen; it ends with the plugin.
  const feed = createProjectFeed(
    { shell: store, workspaces: ctx.workspaces.list },
    createFeedReads(fetchImpl),
    openEventSource,
  );
  ctx.effect(() => feed.dispose);
  const api = createViewApi(fetchImpl, feed.project.getSnapshot);
  const actions = createActions(ctx, store, client, readProjects, api);

  const viewFields: Observable<ViewFields> = {
    getSnapshot: () => store.getSnapshot().viewFields,
    subscribe(listener) {
      let current = store.getSnapshot().viewFields;
      return store.subscribe(() => {
        const next = store.getSnapshot().viewFields;
        if (next === current) return;
        current = next;
        listener();
      });
    },
  };

  // The service the screen packages inject (docs/archive/PLAN_3-2.md "계약 ①").
  const service: ShellService = {
    project: feed.project,
    catalog: feed.catalog,
    operationLabels: feed.operationLabels,
    operations: feed.operations,
    progress: feed.progress,
    viewFields,
    api,
    globalApi: createGlobalApi(fetchImpl),
    setViewFields: actions.setViewFields,
    openView: actions.openView,
    showRightTab: actions.showRightTab,
    cite: actions.cite,
    subscribeStream: feed.subscribeStream,
    refresh: feed.refresh,
    reportFailure: actions.reportFailure,
    reportNotice: actions.reportNotice,
    showChat: actions.showChat,
  };
  ctx.provide("csShell", service);

  // Before any registration: dsh must not reach its first-use start with its own behaviour.
  applyChrome(ctx, store);

  // The navigator's conversation search over dsh's content search; it ends with the plugin.
  const host = hostOf(ctx);
  const search = createConversationSearch((query, signal) => host.searchSessions(query, signal), {
    limit: host.searchLimit(),
  });
  ctx.effect(() => search.dispose);

  // One face for every registration, so the navigator, the center and the toast read one state.
  const injected: ShellInjected = {
    actions,
    search,
    hooks: { shell: store, views: followCenterViews(ctx), project: feed.project, search },
  };
  const face = (): ShellInjected => injected;

  // The center, with the slot other packages register their project views in.
  ctx.slots.inject("main.conversation", () =>
    ctx.slots.register(
      {
        name: "main.conversation",
        priority: -1,
        inject: face,
        children: { "cs.center.view": { kind: "list", scope: "root" } },
      },
      Center,
    ),
  );

  ctx.slots.inject("sidebar.workspaces", () =>
    ctx.slots.register({ name: "sidebar.workspaces", priority: -1, inject: face }, Navigator),
  );
  ctx.slots.inject("sidebar.session.action", () =>
    ctx.slots.register(
      { name: "sidebar.session.action", id: "cs-new-project", inject: face },
      NewProjectButton,
    ),
  );
  ctx.slots.inject("sidebar.brand.name", () =>
    ctx.slots.register({ name: "sidebar.brand.name", priority: -1 }, BrandName),
  );
  ctx.slots.inject("sidebar.brand.mark", () =>
    ctx.slots.register({ name: "sidebar.brand.mark", priority: -1 }, BrandMark),
  );
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: FAILURE_TOAST_ID, inject: face }, FailureToast),
  );

  // The chat lives in the right panel only: one conversation body per session.
  ctx.effect(() => ctx.sidebarRightTabs.register(chatTab));
  ctx.slots.inject("sidebar.right.pane.tab", () =>
    ctx.slots.register({ name: "sidebar.right.pane.tab", key: CHAT_TAB_ID }, ChatTab),
  );

  followShell(ctx, store, readProjects, actions.applyHashTarget);
  if (typeof document !== "undefined") {
    ctx.effect(
      () =>
        installUndoKeys(document, {
          hasOpenProject: () => store.getSnapshot().projectId !== null,
          isDshPageActive: () => ctx.layout.panelInfo.getSnapshot().activePanelId !== null,
          undo: actions.undo,
          redo: actions.redo,
        }),
      "cs-shell global undo keys",
    );
  }
}
