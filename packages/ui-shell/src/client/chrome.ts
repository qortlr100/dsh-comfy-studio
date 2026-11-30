// THE ONE PLACE FOR DEVICES THAT LEAN ON DSH INTERNALS (docs/DSH.md "dsh 내부에 기대는 장치").
// None of these is a public dsh contract; each can break on a dsh upgrade. Re-check every one
// when following docs/DSH.md "버전 올리기", step 4. Devices 1 and 2 were decided by the user on
// 2026-11-28 (the minimum: only these two dsh behaviours are blocked; everything else of dsh
// stays), device 3 on 2026-11-30 (the browser tab shows our title and mark).
//
// 1. No default workspace (service function override; this file).
//    dsh's first-use start (`restoreSelection` in upstream
//    packages/client/ui-workspace/src/client/navigation.ts) calls
//    `ctx.workspaces.initializeDefault(signal)` when there is no workspace and no session. That
//    creates `<Documents>/deepseek-harness/default-workspace`, a session outside every project, or
//    toasts "Unable to create default workspace" where there is no documents folder. For the
//    plugin's lifetime an own property on the service object shadows the prototype method and
//    resolves `undefined`, which `restoreSelection` handles as "nothing to open" (no target, no
//    session, no toast); deleting the own property restores the method.
//    Timing: nothing orders this plugin's `apply` before ui-workspace's (`dsh.client.inject`
//    edges do not order `apply`). It works because the first-use start waits for both host
//    lists to arrive, long after every `apply` ran; the integration test would show a change.
//    Re-check: `initializeDefault` is still a prototype method of the workspace controller's
//    client service (upstream packages/api/workspace-controller/src/client/service.ts), still
//    the only first-use call (grep `initializeDefault` in packages/client/ui-workspace), and an
//    `undefined` result still opens nothing. Live: start dsh with an empty home, no toast and no
//    default-workspace folder appear.
//
// 2. The sidebar brand does not start a session (CSS on dsh's class names; chrome.module.css).
//    The wide sidebar's brand is `<button class="<hash>_brand <hash>_wide" aria-label="New
//    session">` in `div.<hash>_logoRow` under `[data-slot="sidebar"]` (upstream
//    packages/client/ui-sidebar/src/client/SidebarRoot.tsx); its click calls `startSession()`,
//    which would leave the home page for the latest project's chat. A rule turns pointer events
//    off on it. Keyboard activation (Tab, Enter) still reaches the button.
//    Re-check: the brand is still a button with the `brand` local class in `SidebarRoot.tsx` and
//    `SidebarRoot.module.css`, the class pattern is still `[hash]_[local]`, and the collapsed rail
//    still draws no brand button. Live: clicking the brand name opens no session.
//
// 3. The browser tab shows our title and mark (DOM writes to <head>; this file).
//    Title: dsh's `DocumentTitle` (upstream packages/client/ui-layout/src/client/DocumentTitle.tsx,
//    rendered by AppFrame.tsx) writes `document.title` in a React effect whenever its projection
//    changes: `<main session title> — DeepSeek Harness` while no main panel is selected, else
//    `DeepSeek Harness` (a literal in the 0.2.2-rc.5 build; no unread or activity marker), and
//    `DeepSeek Harness` again when it unmounts. The shell's title (tab-title.ts) is computed from
//    the shell store and `ctx.layout.panelInfo`; a MutationObserver on <head> writes it back
//    whenever anything else changed the title. Our own write is seen as "already ours" and
//    writes nothing, so the two never loop. The last title dsh wrote is kept and put back when
//    the plugin goes down.
//    Icon: the served index.html (@deepseek-ai/dsh-web-frontend dist/index.html) carries two
//    `<link rel="icon" type="image/svg+xml">`, ./favicon.svg for a light and ./favicon-dark.svg
//    for a dark `prefers-color-scheme`; no dsh code touches icon links at runtime. The device
//    takes every `link[rel~="icon"]` that is not ours out of <head> (keeping each with its place)
//    and appends one link of ours whose href is the mark as an SVG data URL (mark.ts: square
//    #0f1115, letter #f9fafb, one pair for light and dark browser chrome). The same observer
//    takes out an icon link that appears later and puts ours back if it is removed or its href
//    changes. On dispose ours is removed and dsh's links go back where they were. The
//    apple-touch-icon link, the web manifest and `apple-mobile-web-app-title` (home-screen
//    installs, PNG files and the name "DSH"/"DeepSeek Harness") are left as dsh's.
//    Re-check: `DocumentTitle` is still the only writer of `document.title` (grep
//    `document.title` in the client packages), still writes only on a change of its projection,
//    and dsh still sets no icon at runtime (grep `rel="icon"`, `favicon` in the client packages
//    and the web frontend bundle); index.html still declares its icons as `link[rel~="icon"]`.
//    Live: the tab reads `ComfyStudio` on the home page and `<project> — ComfyStudio` in a
//    project, and the only icon link in <head> is ours.

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-api-workspace-controller/client";
import type {} from "@deepseek-ai/dsh-client-ui-layout/client";
// Injects the rules of device 2 when the bundle's factory runs; there is no class to assign.
// oxlint-disable-next-line import/no-unassigned-import
import "./chrome.module.css";
import type { Observable, ShellState } from "./contract.ts";
import { FAVICON_HREF } from "./mark.ts";
import { tabTitle } from "./tab-title.ts";

/** Marks the icon link of device 3, so a test (and a reader of the DOM) can tell it is ours. */
export const FAVICON_ATTRIBUTE = "data-cs-favicon";

/**
 * Device 3, title: keep `document.title` at `wanted()` while it lives.
 * @param doc - the document.
 * @param wanted - the title the shell wants now.
 * @param sources - subscriptions whose changes may change `wanted()`.
 * @returns the disposer: stops holding and puts back the last title someone else wrote.
 */
export function holdTitle(
  doc: Document,
  wanted: () => string,
  sources: readonly ((listener: () => void) => () => void)[],
): () => void {
  let foreign = doc.title;
  let written: string | undefined;
  const hold = (): void => {
    const current = doc.title;
    const next = wanted();
    if (current === next) return;
    // A title other than our last write is dsh's: keep it to put back on dispose.
    if (current !== written) foreign = current;
    written = next;
    doc.title = next;
  };
  const observer = new MutationObserver(hold);
  observer.observe(doc.head, { childList: true, subtree: true, characterData: true });
  const stops = sources.map((subscribe) => subscribe(hold));
  hold();
  return () => {
    for (const stop of stops) stop();
    observer.disconnect();
    if (doc.title === written) doc.title = foreign;
  };
}

/**
 * Device 3, icon: keep one icon link of ours as the page's only icon while it lives.
 * @param doc - the document.
 * @param href - the icon's URL.
 * @returns the disposer: removes ours and puts every icon link it took back in its place.
 */
export function holdIcon(doc: Document, href: string): () => void {
  const ours = doc.createElement("link");
  ours.rel = "icon";
  ours.type = "image/svg+xml";
  ours.href = href;
  ours.setAttribute(FAVICON_ATTRIBUTE, "");
  const taken: { link: Element; parent: Node; next: Node | null }[] = [];
  const hold = (): void => {
    for (const link of Array.from(doc.querySelectorAll('link[rel~="icon" i]'))) {
      if (link === ours || link.parentNode === null) continue;
      // A link put back by someone else and taken again keeps only its latest place.
      const again = taken.findIndex((entry) => entry.link === link);
      if (again !== -1) taken.splice(again, 1);
      taken.push({ link, parent: link.parentNode, next: link.nextSibling });
      link.remove();
    }
    if (ours.getAttribute("href") !== href) ours.setAttribute("href", href);
    if (ours.getAttribute("rel") !== "icon") ours.setAttribute("rel", "icon");
    if (ours.parentNode !== doc.head) doc.head.append(ours);
  };
  const observer = new MutationObserver(hold);
  observer.observe(doc.head, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["rel", "href"],
  });
  hold();
  return () => {
    observer.disconnect();
    ours.remove();
    // Last taken first, so a link whose next sibling was also taken finds it back in place.
    for (const { link, parent, next } of taken.toReversed()) {
      parent.insertBefore(link, next !== null && next.parentNode === parent ? next : null);
    }
  };
}

/**
 * Install the devices above for the plugin's lifetime.
 * @param ctx - the client context with `workspaces` and `layout`.
 * @param shell - the shell state the tab title follows.
 */
export function applyChrome(ctx: Context, shell: Observable<ShellState>): void {
  ctx.effect(() => {
    const workspaces = ctx.workspaces;
    Object.defineProperty(workspaces, "initializeDefault", {
      configurable: true,
      writable: true,
      value: (): Promise<undefined> => Promise.resolve(undefined),
    });
    return () => {
      Reflect.deleteProperty(workspaces, "initializeDefault");
    };
  });

  ctx.effect(() => {
    const panels = ctx.layout.panelInfo;
    return holdTitle(
      document,
      () => tabTitle(shell.getSnapshot(), panels.getSnapshot().activePanelId !== null),
      [shell.subscribe, (listener) => panels.subscribe(listener)],
    );
  });
  ctx.effect(() => holdIcon(document, FAVICON_HREF));
}
