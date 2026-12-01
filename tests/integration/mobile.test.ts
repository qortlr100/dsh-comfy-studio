// Mobile and touch behaviour on a real dsh at 390x844 (`hasTouch: true`, `isMobile: true`):
// drawer clearance on home and project topbars, opening/creating projects without covering the
// project frame in fullscreen chat, explicit chat opening/closing, collapsing desktop-expanded
// sessions on return, touch-visible trailing actions and 16px inputs, narrow gallery folders, and
// full-viewport settings without horizontal overflow. Spec: docs/archive/PLAN_3-8.md.

import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { PNG_RED_BASE64, uploadAsset } from "./gallery-rig.ts";

const MOBILE_VIEWPORT = { width: 390, height: 844 };
const DESKTOP_VIEWPORT = { width: 1400, height: 900 };
const STEP_TIMEOUT_MS = 10_000;
const step = { timeout: STEP_TIMEOUT_MS };

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

/** Visible chat tabs across all retained sessions. */
function visibleChats(page: Page) {
  return page.locator("[data-cs-chat]").locator("visible=true");
}

function boxOf(page: Page, selector: string): Promise<Box> {
  return page.evaluate<Box>(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (el === null) throw new Error("Missing element: " + ${JSON.stringify(selector)});
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
    })()`,
  );
}

function isTopmostAtCentre(page: Page, selector: string): Promise<boolean> {
  return page.evaluate<boolean>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (el === null) return false;
    const b = el.getBoundingClientRect();
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return hit !== null && el.contains(hit);
  })()`);
}

function hasNoHorizontalOverflow(page: Page): Promise<boolean> {
  return page.evaluate<boolean>(`document.documentElement.scrollWidth <= window.innerWidth`);
}

function computedStyle(
  page: Page,
  selector: string,
): Promise<{ opacity: string; fontSize: string; paddingLeft: string }> {
  return page.evaluate<{ opacity: string; fontSize: string; paddingLeft: string }>(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (el === null) throw new Error("Missing element: " + ${JSON.stringify(selector)});
      const s = getComputedStyle(el);
      return { opacity: s.opacity, fontSize: s.fontSize, paddingLeft: s.paddingLeft };
    })()`,
  );
}

function effectiveOpacity(page: Page, selector: string): Promise<number> {
  return page.evaluate<number>(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (el === null) throw new Error("Missing element: " + ${JSON.stringify(selector)});
      let result = 1;
      for (let cur = el; cur !== null; cur = cur.parentElement) {
        result *= Number.parseFloat(getComputedStyle(cur).opacity);
      }
      return result;
    })()`,
  );
}

async function openDrawer(page: Page): Promise<void> {
  const opener = page.locator("[data-sidebar-opener]");
  await opener.waitFor({ state: "visible", ...step });
  await opener.click(step);
  await page.locator("[data-sidebar-drawer]:not([data-sidebar-collapsed])").waitFor(step);
}

async function waitForDrawerClosed(page: Page): Promise<void> {
  await page.locator("[data-sidebar-drawer][data-sidebar-collapsed]").waitFor({
    state: "attached",
    ...step,
  });
}

test("mobile layout, touch controls, narrow gallery folders and settings at 390x844", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url, {
      viewport: MOBILE_VIEWPORT,
      hasTouch: true,
      isMobile: true,
    });
    try {
      const { page } = session;

      // 1. Fresh home at 390x844: drawer mode active, opener clear of the heading, no overflow.
      await page.locator("[data-sidebar-drawer]").waitFor({ state: "attached", ...step });
      await page.locator("[data-cs-home] [data-cs-home-empty]").waitFor(step);
      await page.locator("[data-sidebar-opener]").waitFor({ state: "visible", ...step });

      const openerBoxHome = await boxOf(page, "[data-sidebar-opener]");
      const homeHeadingBox = await boxOf(page, "[data-cs-home] h1");
      expect(homeHeadingBox.top).toBeGreaterThanOrEqual(openerBoxHome.bottom - 1);
      expect(await isTopmostAtCentre(page, "[data-sidebar-opener]")).toBe(true);
      expect(await hasNoHorizontalOverflow(page)).toBe(true);

      // 2. Open drawer and create a project: drawer closes, project frame shows without
      //    fullscreen chat covering it, and topbar clears the opener cleanly on two rows.
      await openDrawer(page);
      await page.locator("[data-cs-new-project]").click(step);
      await waitForDrawerClosed(page);

      const frame = page.locator("[data-cs-project-frame]");
      await frame.waitFor(step);
      const projectId = await frame.getAttribute("data-cs-project-frame");
      if (projectId === null) throw new Error("Project frame has no project id.");

      // Give dsh's session/seat mount a beat to verify fullscreen chat did not auto-open.
      await page.waitForTimeout(400);
      expect(await visibleChats(page).count()).toBe(0);
      expect(await hasNoHorizontalOverflow(page)).toBe(true);

      const openerBox = await boxOf(page, "[data-sidebar-opener]");
      expect(await isTopmostAtCentre(page, "[data-sidebar-opener]")).toBe(true);
      const titleBox = await boxOf(page, "[data-cs-project-title]");
      const titleStyle = await computedStyle(page, "[data-cs-project-title]");
      expect(titleBox.left + Number.parseFloat(titleStyle.paddingLeft)).toBeGreaterThanOrEqual(
        openerBox.right - 1,
      );

      const tabsStrip = page.locator("[data-cs-view-tabs]");
      await tabsStrip.waitFor(step);
      const tabsBox = await boxOf(page, "[data-cs-view-tabs]");
      expect(tabsBox.top).toBeGreaterThanOrEqual(titleBox.bottom - 1);
      expect(tabsBox.left).toBeGreaterThanOrEqual(0);
      expect(tabsBox.right).toBeLessThanOrEqual(MOBILE_VIEWPORT.width + 0.5);

      for (const control of ["[data-cs-undo]", "[data-cs-redo]", "[data-cs-open-chat]"]) {
        const b = await boxOf(page, control);
        expect(b.left).toBeGreaterThanOrEqual(0);
        expect(b.right).toBeLessThanOrEqual(MOBILE_VIEWPORT.width + 0.5);
      }

      // Switch tabs on mobile.
      await page.locator('[data-cs-view-tab="cs-workflow"]').click(step);
      await page.locator(`[data-cs-workflow="${projectId}"]`).waitFor(step);
      await page.locator('[data-cs-view-tab="cs-character"]').click(step);
      await page.locator(`[data-cs-char="${projectId}"]`).waitFor(step);
      await page.locator('[data-cs-view-tab="cs-gallery"]').click(step);
      await page.locator(`[data-cs-gallery="${projectId}"]`).waitFor(step);

      // 3. Explicit chat button opens fullscreen chat; collapsing brings the project back.
      await page.locator("[data-cs-open-chat]").click(step);
      const chat = visibleChats(page);
      await chat.waitFor(step);
      const editor = chat.locator('[contenteditable="true"]').first();
      await editor.waitFor(step);
      await editor.click(step);
      await page.keyboard.type("mobile chat");
      await expect.poll(() => editor.textContent(), step).toContain("mobile chat");

      await page.locator("[data-sidebar-right-toggle]").locator("visible=true").click(step);
      await expect.poll(() => visibleChats(page).count(), step).toBe(0);
      await frame.waitFor(step);

      // Reopen chat so `expanded: true` persists in localStorage, then reload on mobile:
      // the startup restore must collapse fullscreen chat so the project frame returns uncovered.
      await page.locator("[data-cs-open-chat]").click(step);
      await expect.poll(() => visibleChats(page).count(), step).toBe(1);

      // 4. Reload on mobile with chat persisted expanded: project frame returns with fullscreen chat collapsed.
      //    This home has no model, so dsh's "Get started" dialog reopens after reload.
      await page.reload({ waitUntil: "networkidle" });
      const getStartedClose = page
        .locator('[role="dialog"]', { hasText: "Get started" })
        .getByRole("button", { name: "Close" });
      await getStartedClose.waitFor({ state: "visible", ...step });
      await getStartedClose.click(step);
      await getStartedClose.waitFor({ state: "hidden", ...step });
      await frame.waitFor(step);
      await page.waitForTimeout(400);
      expect(await visibleChats(page).count()).toBe(0);

      // 5. Touch navigator visibility + 16px search input + newChat opens fullscreen chat.
      await openDrawer(page);
      const projectRow = page.locator(`[data-cs-navigator] [data-cs-project="${projectId}"]`);
      await projectRow.waitFor(step);
      expect(
        await effectiveOpacity(page, `[data-cs-project="${projectId}"] [data-cs-project-menu]`),
      ).toBe(1);
      expect(
        await effectiveOpacity(page, `[data-cs-project="${projectId}"] [data-cs-new-chat]`),
      ).toBe(1);

      const navSearchStyle = await computedStyle(page, "[data-cs-nav-search]");
      expect(Number.parseFloat(navSearchStyle.fontSize)).toBeGreaterThanOrEqual(16);

      await projectRow.locator("[data-cs-new-chat]").click(step);
      await waitForDrawerClosed(page);
      await expect.poll(() => visibleChats(page).count(), step).toBe(1);
      await page.locator("[data-sidebar-right-toggle]").locator("visible=true").click(step);
      await expect.poll(() => visibleChats(page).count(), step).toBe(0);

      // 6. Gallery narrow folders at 390x844 (upload one asset so the library toolbar mounts).
      await uploadAsset(page, projectId, "red.png", PNG_RED_BASE64);
      const gallery = page.locator(`[data-cs-gallery="${projectId}"]`);
      const foldersToggle = gallery.locator("[data-cs-gallery-folders-toggle]");
      const foldersPane = gallery.locator("[data-cs-gallery-folders]");
      await foldersToggle.waitFor({ state: "visible", ...step });
      await expect.poll(() => foldersPane.isVisible(), step).toBe(false);

      const gallerySearchStyle = await computedStyle(page, "[data-cs-gallery-search]");
      expect(Number.parseFloat(gallerySearchStyle.fontSize)).toBeGreaterThanOrEqual(16);

      await foldersToggle.click(step);
      await foldersPane.waitFor({ state: "visible", ...step });
      await gallery
        .locator("[data-cs-gallery-folders-close]")
        .waitFor({ state: "visible", ...step });
      const foldersBox = await boxOf(page, "[data-cs-gallery-folders]");
      expect(foldersBox.left).toBeGreaterThanOrEqual(0);
      expect(foldersBox.right).toBeLessThanOrEqual(MOBILE_VIEWPORT.width + 0.5);

      await gallery.locator("[data-cs-gallery-folder-new]").click(step);
      const folderInput = page.locator("[data-cs-gallery-folder-name]");
      await folderInput.waitFor(step);
      await folderInput.fill("Mobile");
      await folderInput.press("Enter");
      const createdFolder = foldersPane.locator("[data-cs-tree-id]").first();
      await createdFolder.waitFor(step);
      expect(await effectiveOpacity(page, "[data-cs-gallery-folder-menu]")).toBe(1);

      // Selecting the folder applies the filter and returns to the grid.
      await createdFolder.click(step);
      await expect.poll(() => foldersPane.isVisible(), step).toBe(false);

      // 7. Settings screen at 390x844: full-viewport modal, ComfyUI 서버 section without overflow.
      await openDrawer(page);
      await page.locator('button[aria-label="Account menu"]').click(step);
      await page.getByRole("menuitem", { name: "Settings" }).click(step);
      const settingsDialog = page.locator('[role="dialog"][data-shortcut-modal="settings"]');
      await settingsDialog.waitFor(step);
      const settingsBox = await boxOf(page, '[role="dialog"][data-shortcut-modal="settings"]');
      expect(settingsBox.width).toBeGreaterThanOrEqual(MOBILE_VIEWPORT.width - 1);
      await settingsDialog.locator("nav button", { hasText: "ComfyUI 서버" }).click(step);
      await settingsDialog.locator("[data-cs-servers-section]").waitFor(step);
      expect(await hasNoHorizontalOverflow(page)).toBe(true);
      await page.keyboard.press("Escape");
      await settingsDialog.waitFor({ state: "hidden", ...step });

      // 8. Desktop -> mobile transition: a project whose session was left expanded on desktop
      //    collapses when opened on mobile instead of covering the project frame.
      await page.setViewportSize(DESKTOP_VIEWPORT);
      await page.locator("[data-cs-new-project]").click(step);
      const secondFrame = page.locator("[data-cs-project-frame]");
      await expect
        .poll(() => secondFrame.getAttribute("data-cs-project-frame"), step)
        .not.toBe(projectId);
      const secondId = await secondFrame.getAttribute("data-cs-project-frame");
      if (secondId === null) throw new Error("Second project frame has no project id.");
      await expect.poll(() => visibleChats(page).count(), step).toBe(1);

      // Reopen Project 1 on desktop so its session saves `expanded: true`, then switch to Project 2.
      await page
        .locator(`[data-cs-navigator] [data-cs-project="${projectId}"] [data-cs-project-open]`)
        .click(step);
      await expect
        .poll(
          () => page.locator("[data-cs-project-frame]").getAttribute("data-cs-project-frame"),
          step,
        )
        .toBe(projectId);
      await expect.poll(() => visibleChats(page).count(), step).toBe(1);

      await page
        .locator(`[data-cs-navigator] [data-cs-project="${secondId}"] [data-cs-project-open]`)
        .click(step);
      await expect
        .poll(
          () => page.locator("[data-cs-project-frame]").getAttribute("data-cs-project-frame"),
          step,
        )
        .toBe(secondId);
      await expect.poll(() => visibleChats(page).count(), step).toBe(1);

      await page.setViewportSize(MOBILE_VIEWPORT);
      // Project 2 was expanded on desktop, so shrinking to mobile puts its open panel into
      // fullscreen; close it first, then open Project 1 (also saved as `expanded: true` on
      // desktop) to verify Project 1 collapses when entered on mobile.
      await page.locator("[data-sidebar-right-toggle]").locator("visible=true").click(step);
      await expect.poll(() => visibleChats(page).count(), step).toBe(0);
      await openDrawer(page);
      await page
        .locator(`[data-cs-navigator] [data-cs-project="${projectId}"] [data-cs-project-open]`)
        .click(step);
      await waitForDrawerClosed(page);
      await expect
        .poll(
          () => page.locator("[data-cs-project-frame]").getAttribute("data-cs-project-frame"),
          step,
        )
        .toBe(projectId);
      await page.waitForTimeout(400);
      expect(await visibleChats(page).count()).toBe(0);

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});

test("mobile layout renders in dark theme without console issues", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url, {
      viewport: MOBILE_VIEWPORT,
      hasTouch: true,
      isMobile: true,
      colorScheme: "dark",
    });
    try {
      const { page } = session;
      await page.locator("[data-cs-home]").waitFor(step);
      expect(await page.locator("body").getAttribute("data-ds-dark-theme")).not.toBeNull();
      await openDrawer(page);
      await page.locator("[data-cs-new-project]").click(step);
      await waitForDrawerClosed(page);
      await page.locator("[data-cs-project-frame]").waitFor(step);
      await page.waitForTimeout(300);
      expect(await visibleChats(page).count()).toBe(0);
      expect(await hasNoHorizontalOverflow(page)).toBe(true);
      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
