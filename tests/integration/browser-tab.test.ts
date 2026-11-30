// The browser tab on a real dsh: its title and icon are ours, not dsh's (chrome.ts device 3,
// decided by the user on 2026-11-30). dsh writes `document.title` itself (`<chat title> — DeepSeek
// Harness` in a titled chat, `DeepSeek Harness` on its own pages) and its index.html declares
// its own icons; the tab must show `ComfyStudio`, or `<project> — ComfyStudio` in a project, and
// our mark through all of that. The fake model gives the chat a title, so dsh has one to write.
// The two other devices are seen by shell.test.ts.

import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { FAVICON_HREF } from "../../packages/ui-shell/src/client/mark.ts";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import type { FakeScript } from "../harness/llm.ts";
import {
  STEP_TIMEOUT_MS,
  createProject,
  isTitleRequest,
  removeTempFiles,
  seeText,
  send,
  visibleChat,
  withChat,
} from "./chat-rig.ts";

afterEach(removeTempFiles);

const step = { timeout: STEP_TIMEOUT_MS };

/** The chat title the fake model gives; dsh then writes `Lighting notes — DeepSeek Harness`. */
const CHAT_TITLE = "Lighting notes";

const script: FakeScript = (request) =>
  isTitleRequest(request) ? { text: CHAT_TITLE } : { text: "noted the lighting" };

/** The icon link chrome.ts device 3 puts in <head>. */
const OUR_ICON = { href: FAVICON_HREF, ours: true };

/** Every icon link in the page, in document order. */
async function iconLinks(page: Page): Promise<{ href: string | null; ours: boolean }[]> {
  return page.evaluate(
    `Array.from(document.querySelectorAll('link[rel~="icon" i]'), (link) => ({
      href: link.getAttribute("href"),
      ours: link.hasAttribute("data-cs-favicon"),
    }))`,
  );
}

/** Starts recording every text the <title> element takes (read back with `titleWrites`). */
const RECORD_TITLE_WRITES = `(() => {
  const seen = [];
  window.csTitleWrites = seen;
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.target.nodeName !== "TITLE") continue;
      for (const node of record.addedNodes) seen.push(node.textContent);
    }
  }).observe(document.head, { childList: true, subtree: true });
})()`;

/** The titles recorded since `RECORD_TITLE_WRITES`, dsh's and ours, from `from` on. */
async function titleWrites(page: Page, from = 0): Promise<string[]> {
  return page.evaluate<string[]>(`window.csTitleWrites.slice(${String(from)})`);
}

test("the tab shows our title and mark through dsh's own writes", async () => {
  await withChat(script, async ({ session, page }) => {
    await page.locator("[data-cs-home]").waitFor(step);
    await page.evaluate(RECORD_TITLE_WRITES);

    // dsh's index.html declares its own icons (light and dark); the page shows only ours.
    const served = await page.evaluate<string>(
      `fetch(location.origin + location.pathname).then((response) => response.text())`,
    );
    expect(served).toContain('rel="icon"');
    await expect.poll(() => iconLinks(page), step).toEqual([OUR_ICON]);
    await expect.poll(() => page.title(), step).toBe("ComfyStudio");

    // A project, then a turn: the chat gets a title and dsh writes it into the tab.
    const project = await createProject(page);
    await expect.poll(() => page.title(), step).toBe("새 프로젝트 — ComfyStudio");
    await send(page, "hello tab");
    await seeText(visibleChat(page), "noted the lighting");
    await expect.poll(() => titleWrites(page), step).toContain(`${CHAT_TITLE} — DeepSeek Harness`);
    await expect.poll(() => page.title(), step).toBe("새 프로젝트 — ComfyStudio");

    // The tab follows a rename of the project.
    const row = page.locator(`[data-cs-navigator] [data-cs-project="${project.id}"]`);
    await row.locator("[data-cs-project-menu]").click();
    await page.locator('[data-cs-action="rename"]').click();
    const rename = row.locator("[data-cs-rename]");
    await rename.fill("Portraits");
    await rename.press("Enter");
    await expect.poll(() => page.title(), step).toBe("Portraits — ComfyStudio");

    // A dsh page (Plugins): dsh writes its product name; the tab reads ours.
    const beforePage = (await titleWrites(page)).length;
    await page.getByRole("button", { name: "Plugins", exact: true }).click();
    await expect.poll(() => page.locator("[data-cs-project-frame]").count(), step).toBe(0);
    await expect.poll(() => titleWrites(page, beforePage), step).toContain("DeepSeek Harness");
    await expect.poll(() => page.title(), step).toBe("ComfyStudio");

    // Back in the project, dsh writes the chat title again; the tab reads the project's.
    const beforeBack = (await titleWrites(page)).length;
    await row.locator("[data-cs-project-open]").click();
    await page.locator(`[data-cs-project-frame="${project.id}"]`).waitFor(step);
    await expect
      .poll(() => titleWrites(page, beforeBack), step)
      .toContain(`${CHAT_TITLE} — DeepSeek Harness`);
    await expect.poll(() => page.title(), step).toBe("Portraits — ComfyStudio");

    // Home: the main session is still the titled chat, so dsh keeps its title; ours is the name.
    await page.locator("[data-cs-nav-home]").click();
    await page.locator("[data-cs-home]").waitFor(step);
    await expect.poll(() => page.title(), step).toBe("ComfyStudio");

    // Anything else that writes the title or the icons is undone at once.
    await page.evaluate(`document.title = "DeepSeek Harness"`);
    await expect.poll(() => page.title(), step).toBe("ComfyStudio");
    await page.evaluate(`(() => {
      const link = document.createElement("link");
      link.rel = "icon";
      link.href = "./favicon.svg";
      document.head.append(link);
      document.querySelector("link[data-cs-favicon]").setAttribute("href", "./favicon.svg");
    })()`);
    await expect.poll(() => iconLinks(page), step).toEqual([OUR_ICON]);
    await page.evaluate(`document.querySelector("link[data-cs-favicon]").remove()`);
    await expect.poll(() => iconLinks(page), step).toEqual([OUR_ICON]);

    // A reload comes back to the project, and the tab with it.
    await page.locator(`[data-cs-home] [data-cs-project-card="${project.id}"]`).click();
    await expect.poll(() => page.title(), step).toBe("Portraits — ComfyStudio");
    await expect
      .poll(() => page.locator("[data-cs-navigator] [data-cs-session][data-active]").count(), step)
      .toBe(1);
    await page.reload({ waitUntil: "networkidle" });
    await page
      .locator(`[data-cs-project-frame="${project.id}"]`)
      .waitFor({ state: "attached", timeout: STEP_TIMEOUT_MS });
    await expect.poll(() => page.title(), step).toBe("Portraits — ComfyStudio");
    expect(await iconLinks(page)).toEqual([OUR_ICON]);

    expect(session.issues).toEqual([]);
  });
});

test("the tab shows our title and mark in the dark theme", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url, { colorScheme: "dark" });
    try {
      const { page } = session;
      await page.locator("[data-cs-home]").waitFor(step);
      // dsh's index.html has an icon for the dark scheme; ours replaces it too.
      await expect.poll(() => iconLinks(page), step).toEqual([OUR_ICON]);
      await expect.poll(() => page.title(), step).toBe("ComfyStudio");
      await page.locator("[data-cs-new-project]").click();
      await expect.poll(() => page.title(), step).toBe("새 프로젝트 — ComfyStudio");
      expect(await iconLinks(page)).toEqual([OUR_ICON]);
      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
