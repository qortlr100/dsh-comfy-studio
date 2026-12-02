// Integration coverage for Stage 7-0: URL hash sync/reload/Back/Forward/deep-link, global
// Ctrl+Z / Ctrl+Shift+Z undo/redo with input/modal/collapsed-drawer guards, Home 16:9 covers &
// opening existing disk folders, and right-sidebar 에셋 / 기록 tabs alongside 채팅.
// Spec: docs/PLAN_7-0.md.

import { afterEach, expect, test } from "vitest";
import type { Locator, Page } from "playwright-core";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { startFakeLlm } from "../harness/llm.ts";
import { createProject } from "./chat-rig.ts";
import { GALLERY_WIDE_VIEWPORT, PNG_RED_BASE64, runOperation, uploadAsset } from "./gallery-rig.ts";

const STEP_TIMEOUT_MS = 10_000;
const step = { timeout: STEP_TIMEOUT_MS };

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

async function projectLine(
  page: Page,
  projectId: string,
): Promise<{ head: string; tip: string; assets: string[] }> {
  return page.evaluate<{ head: string; tip: string; assets: string[] }>(
    `fetch("/api/cs/state?project=${encodeURIComponent(projectId)}")
      .then((response) => response.json())
      .then((state) => ({
        head: state.head,
        tip: state.tip,
        assets: state.assets.map((asset) => asset.id),
      }))`,
  );
}

async function listProjects(
  page: Page,
): Promise<Array<{ id: string; title: string; path: string }>> {
  return page.evaluate<Array<{ id: string; title: string; path: string }>>(
    `fetch("/api/cs/projects").then((response) => response.json())`,
  );
}

async function hashOf(page: Page): Promise<string> {
  return page.evaluate<string>("window.location.hash");
}

function rightTabButton(page: Page, title: string): Locator {
  return page
    .locator('[data-sidebar-right-open] [role="tab"], [data-dockkit-pane] [role="tab"]')
    .filter({ hasText: title })
    .locator("visible=true")
    .first();
}

test("hash navigation, Back/Forward, Ctrl+Z guards, home covers/open-folder, and right asset/history tabs", async () => {
  const llm = await startFakeLlm(() => ({ text: "ok" }));
  closers.push(() => llm.close());
  const dsh = await launchDsh({ patches: [llm.patch] });
  closers.push(() => dsh.stop());

  const session = await openPage(dsh.url, {
    modelConfigured: true,
    viewport: GALLERY_WIDE_VIEWPORT,
  });
  closers.push(() => session.close());
  const { page } = session;

  // 1. Create a project and confirm all 3 seeded right tabs appear alongside chat.
  const project = await createProject(page);
  await page.locator("[data-cs-chat]").locator("visible=true").waitFor(step);
  await rightTabButton(page, "채팅").waitFor(step);
  await rightTabButton(page, "에셋").waitFor(step);
  await rightTabButton(page, "기록").waitFor(step);
  await expect.poll(() => hashOf(page), step).toMatch(new RegExp(`^#project=${project.id}(&|$)`));

  // 2. Upload a real PNG (becomes home cover) and create a folder (extra history step).
  const assetId = await uploadAsset(page, project.id, "cover.png", PNG_RED_BASE64);
  await runOperation(page, project.id, "asset.folder_create", { name: "shots" });
  const baseline = await projectLine(page, project.id);
  expect(baseline.assets).toContain(assetId);

  // 3. Switch tabs -> hash updates -> Home clears hash and shows 16:9 cover & relative edit time.
  await page.locator('[data-cs-view-tab="cs-history"]').click(step);
  await page.locator(`[data-cs-history="${project.id}"]`).waitFor(step);
  await expect.poll(() => hashOf(page), step).toContain("view=cs-history");

  await page.locator('[data-cs-view-tab="cs-gallery"]').click(step);
  await page.locator(`[data-cs-gallery="${project.id}"]`).waitFor(step);
  await expect.poll(() => hashOf(page), step).toContain("view=cs-gallery");

  await page.locator("[data-cs-nav-home]").click(step);
  await page.locator("[data-cs-home]").waitFor(step);
  await expect.poll(() => hashOf(page), step).toBe("");

  const card = page.locator(`[data-cs-home] [data-cs-project-card="${project.id}"]`);
  await card.waitFor(step);
  await expect.poll(() => card.getAttribute("data-cs-project-cover"), step).toBe(assetId);
  expect(
    await card.locator("[data-cs-project-edited]").getAttribute("data-cs-project-edited"),
  ).not.toBe("");
  await expect
    .poll(
      () =>
        page.evaluate<boolean>(
          `(() => {
            const img = document.querySelector('[data-cs-project-card="${project.id}"] img');
            return img !== null && img.complete && img.naturalWidth > 0;
          })()`,
        ),
      step,
    )
    .toBe(true);
  const coverRatio = await page.evaluate<number>(
    `(() => {
      const box = document.querySelector('[data-cs-project-card="${project.id}"] img').getBoundingClientRect();
      return box.width / box.height;
    })()`,
  );
  expect(Math.abs(coverRatio - 16 / 9)).toBeLessThan(0.15);

  // 4. Browser Back / Forward across Home <-> cs-gallery <-> cs-history.
  await page.goBack({ waitUntil: "domcontentloaded" });
  await page.locator(`[data-cs-gallery="${project.id}"]`).waitFor(step);
  await expect.poll(() => hashOf(page), step).toContain("view=cs-gallery");

  await page.goBack({ waitUntil: "domcontentloaded" });
  await page.locator(`[data-cs-history="${project.id}"]`).waitFor(step);
  await expect.poll(() => hashOf(page), step).toContain("view=cs-history");

  await page.goForward({ waitUntil: "domcontentloaded" });
  await page.locator(`[data-cs-gallery="${project.id}"]`).waitFor(step);

  // 5. Reload preserves view; direct #project=...&view=cs-history opens directly even in a fresh browser.
  await page.locator('[data-cs-view-tab="cs-history"]').click(step);
  await page.locator(`[data-cs-history="${project.id}"]`).waitFor(step);
  await expect.poll(() => hashOf(page), step).toContain("view=cs-history");
  await page.reload({ waitUntil: "networkidle" });
  await page.locator(`[data-cs-history="${project.id}"]`).waitFor(step);

  const deepUrl = page.url();
  const second = await openPage(dsh.url, {
    dismissFirstRun: false,
    modelConfigured: true,
    viewport: GALLERY_WIDE_VIEWPORT,
  });
  closers.push(() => second.close());
  await second.page.evaluate("localStorage.clear()");
  await second.page.goto(deepUrl, { waitUntil: "networkidle" });
  await second.page.locator(`[data-cs-history="${project.id}"]`).waitFor(step);
  await second.page.waitForTimeout(1000);
  expect(await second.page.locator(`[data-cs-history="${project.id}"]`).count()).toBe(1);
  expect(second.issues).toEqual([]);
  await second.close();

  // 6. Right-sidebar `에셋`: drag MIME & click-to-open detail in center gallery.
  await rightTabButton(page, "에셋").click(step);
  const rightAssets = page.locator(`[data-cs-right-assets="${project.id}"]`);
  await rightAssets.waitFor(step);
  const rightTile = rightAssets.locator(`[data-cs-right-asset="${assetId}"]`);
  await rightTile.waitFor(step);

  const dragData = await page.evaluate<{ asset: string; kind: string }>(
    `(() => {
      const tile = document.querySelector('[data-cs-right-asset="${assetId}"]');
      const dt = new DataTransfer();
      const event = new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt });
      tile.dispatchEvent(event);
      return {
        asset: dt.getData("application/x-cs-asset-id"),
        kind: dt.getData("application/x-cs-asset-kind"),
      };
    })()`,
  );
  expect(dragData).toEqual({ asset: assetId, kind: "image" });

  await rightTile.click(step);
  await page.locator(`[data-cs-gallery="${project.id}"]`).waitFor(step);
  await page.locator(`[data-cs-gallery-detail="${assetId}"]`).waitFor(step);

  // 7. Right-sidebar `기록`: DOM isolation + sidebar undo/redo while center stays on gallery.
  await rightTabButton(page, "기록").click(step);
  const rightHistory = page.locator(`[data-cs-right-history="${project.id}"]`);
  await rightHistory.waitFor(step);
  await rightHistory.locator("[data-cs-right-history-row]").first().waitFor(step);
  expect(await page.locator("[data-cs-history-row]").count()).toBe(0);

  await rightHistory.locator("[data-cs-right-history-undo]").click(step);
  await expect
    .poll(async () => (await projectLine(page, project.id)).head, step)
    .not.toBe(baseline.tip);
  await rightHistory.locator("[data-cs-right-history-redo]").click(step);
  await expect
    .poll(async () => (await projectLine(page, project.id)).head, step)
    .toBe(baseline.tip);

  // 8. Global Ctrl+Z / Ctrl+Shift+Z + input & modal guards.
  await page.locator("[data-cs-project-title]").click(step);
  await page.keyboard.press("Control+z");
  await expect
    .poll(async () => (await projectLine(page, project.id)).head, step)
    .not.toBe(baseline.tip);
  const undoneHead = (await projectLine(page, project.id)).head;

  // Input focus guard (right asset search input).
  await rightTabButton(page, "에셋").click(step);
  const searchInput = rightAssets.locator("[data-cs-right-assets-search]");
  await searchInput.click(step);
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(250);
  expect((await projectLine(page, project.id)).head).toBe(undoneHead);

  // Open modal guard (`ConfirmDialog` from right history "여기로 이동").
  await rightTabButton(page, "기록").click(step);
  await rightHistory.waitFor(step);
  await rightHistory
    .locator('[data-cs-right-history-place="after"] [data-cs-right-history-move]')
    .first()
    .click(step);
  await page.locator('[role="dialog"][aria-modal="true"]').waitFor(step);
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(250);
  expect((await projectLine(page, project.id)).head).toBe(undoneHead);
  await page.keyboard.press("Escape");
  await page.locator('[role="dialog"][aria-modal="true"]').waitFor({ state: "hidden", ...step });

  // Ctrl+Shift+Z redo back to tip.
  await page.locator("[data-cs-project-title]").click(step);
  await page.keyboard.press("Control+Shift+z");
  await expect
    .poll(async () => (await projectLine(page, project.id)).head, step)
    .toBe(baseline.tip);

  // 9. Remove project, reject invalid folder inline, and reopen valid `.comfy-studio/` folder.
  const projectMeta = (await listProjects(page)).find((item) => item.id === project.id);
  if (projectMeta === undefined) throw new Error("Expected created project in list.");
  const navRow = page.locator(`[data-cs-navigator] [data-cs-project="${project.id}"]`);
  await navRow.locator("[data-cs-project-menu]").click(step);
  await page.locator('[data-cs-action="remove"]').click(step);
  await page.locator("[data-cs-confirm-remove]").click(step);
  await page.locator("[data-cs-home]").waitFor(step);

  await page.locator("[data-cs-home-open-project]").click(step);
  await page.locator("[data-cs-open-project-input]").fill("/no/such/comfy-studio-folder");
  await page.locator("[data-cs-open-project-confirm]").click(step);
  await page.locator("[data-cs-open-project-error]").waitFor(step);

  await page.locator("[data-cs-open-project-input]").fill(projectMeta.path);
  await page.locator("[data-cs-open-project-confirm]").click(step);
  await page.locator("[data-cs-open-project-input]").waitFor({ state: "detached", ...step });
  const reopenedFrame = page.locator("[data-cs-project-frame]");
  await reopenedFrame.waitFor(step);
  const reopenedId = await reopenedFrame.getAttribute("data-cs-project-frame");
  if (reopenedId === null) throw new Error("Adopted frame lacks project id.");
  const restored = await projectLine(page, reopenedId);
  expect(restored.assets).toContain(assetId);

  expect(session.issues).toHaveLength(1);
  expect(session.issues[0]).toContain("status of 400");
  expect(session.issues[0]).toContain("(/api/cs/projects/open)");
});

test("dark theme and <768px collapsed mobile drawer still keep chat collapsed and allow Ctrl+Z", async () => {
  const dsh = await launchDsh();
  closers.push(() => dsh.stop());

  const session = await openPage(dsh.url, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    colorScheme: "dark",
  });
  closers.push(() => session.close());
  const { page } = session;

  await page.locator("[data-cs-home]").waitFor(step);
  await page.locator("[data-cs-home-open-project]").waitFor(step);
  expect(await page.locator("body").getAttribute("data-ds-dark-theme")).not.toBeNull();
  expect(
    await page.evaluate<boolean>(
      "document.documentElement.scrollWidth <= document.documentElement.clientWidth",
    ),
  ).toBe(true);

  await page.locator('[data-sidebar-opener="true"]').click(step);
  await page.locator("[data-cs-new-project]").click(step);
  const frame = page.locator("[data-cs-project-frame]");
  await frame.waitFor(step);
  const projectId = await frame.getAttribute("data-cs-project-frame");
  if (projectId === null) throw new Error("Mobile frame lacks project id.");

  await page.waitForTimeout(300);
  expect(await page.locator("[data-cs-chat]").locator("visible=true").count()).toBe(0);
  await page.locator("[data-sidebar-drawer][data-sidebar-collapsed]").waitFor({
    state: "attached",
    ...step,
  });

  await runOperation(page, projectId, "asset.folder_create", { name: "mobile-shot" });
  const before = await projectLine(page, projectId);
  await page.locator("[data-cs-project-title]").click(step);
  await page.keyboard.press("Control+z");
  await expect
    .poll(async () => (await projectLine(page, projectId)).head, step)
    .not.toBe(before.tip);

  expect(session.issues).toEqual([]);
});
