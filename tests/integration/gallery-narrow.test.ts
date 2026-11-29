// The gallery in a narrow center on a real dsh. With the chat panel open the center is narrow
// (dsh keeps the panel's width and lets the center shrink to about 400px), and the folder and
// detail columns do not shrink: the view folds columns by its own width, so the detail is never
// pushed out of the view. The width the center ends up with depends on how the window got its
// size, so the test reads it and checks the rule for that width.
// Spec: docs/archive/PLAN_3-2.md "갤러리 화면의 구성".

import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import {
  GALLERY_STEP_TIMEOUT_MS,
  PNG_RED_BASE64,
  openGallery,
  tile,
  uploadAsset,
} from "./gallery-rig.ts";

const step = { timeout: GALLERY_STEP_TIMEOUT_MS };

// The widths of Gallery.module.css: at or under each, the view folds a column.
const FOLDERS_FOLD_WITH_DETAIL = 880;
const GRID_FOLDS_WITH_DETAIL = 460;
const FOLDERS_FOLD = 420;

interface Edges {
  left: number;
  right: number;
}

/** The left and right edge of the first element a selector finds. */
function edgesOf(page: Page, selector: string): Promise<Edges> {
  return page.evaluate<Edges>(
    `(() => {
      const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { left: box.left, right: box.right };
    })()`,
  );
}

test("the detail column stays inside a narrow gallery", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId, root } = await openGallery(page, "Narrow");
      const asset = await uploadAsset(page, projectId, "red.png", PNG_RED_BASE64);
      await tile(root, asset).waitFor(step);

      // An ordinary window. The right panel takes a moment to settle after the resize: wait
      // until the view is narrow and two readings agree.
      await page.setViewportSize({ width: 1500, height: 900 });
      const widthOf = async (): Promise<number> => {
        const view = await edgesOf(page, "[data-cs-gallery]");
        return Math.round(view.right - view.left);
      };
      let width = 0;
      await expect
        .poll(async () => {
          const before = await widthOf();
          await page.waitForTimeout(200);
          width = await widthOf();
          return width === before && width < FOLDERS_FOLD_WITH_DETAIL;
        }, step)
        .toBe(true);

      const folders = root.locator("[data-cs-gallery-folders]");
      await expect.poll(() => folders.isVisible(), step).toBe(width > FOLDERS_FOLD);

      await tile(root, asset).click();
      const close = root.locator("[data-cs-gallery-detail-close]");
      await close.waitFor(step);
      // The folder column folds, and the whole detail is inside the view.
      await expect.poll(() => folders.isVisible(), step).toBe(false);
      const view = await edgesOf(page, "[data-cs-gallery]");
      const detail = await edgesOf(page, "[data-cs-gallery-detail]");
      expect(detail.left).toBeGreaterThanOrEqual(view.left);
      expect(detail.right).toBeLessThanOrEqual(view.right);
      const button = await edgesOf(page, "[data-cs-gallery-detail-close]");
      expect(button.right).toBeLessThanOrEqual(view.right);
      // The grid keeps a column beside the detail unless the view is too narrow for both.
      expect(await tile(root, asset).isVisible()).toBe(width > GRID_FOLDS_WITH_DETAIL);

      // Closing the detail brings the grid and, when there is room, the folder column back.
      await close.click();
      await expect.poll(() => tile(root, asset).isVisible(), step).toBe(true);
      await expect.poll(() => folders.isVisible(), step).toBe(width > FOLDERS_FOLD);
      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
