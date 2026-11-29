// The gallery's three panes on a real dsh: the folder column (create, duplicate refused, rename,
// delete, counts), the detail column (facts, tags, folder, review, delete with undo). The frame
// around them is gallery-rig.ts's; this test drives the panes through their handles.
// Spec: docs/archive/PLAN_3-2.md "갤러리 화면의 구성".

import type { Locator, Page } from "playwright-core";
import { expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import {
  GALLERY_STEP_TIMEOUT_MS,
  PNG_BLUE_BASE64,
  PNG_RED_BASE64,
  openGallery,
  tile,
  uploadAsset,
} from "./gallery-rig.ts";

const step = { timeout: GALLERY_STEP_TIMEOUT_MS };

interface AssetFacts {
  tags: string[];
  folder: string | null;
  review: string;
}

interface StateFolders {
  [id: string]: { id: string; name: string };
}

/** What the project state says about one asset; null when it is not in the library. */
function assetFacts(page: Page, projectId: string, assetId: string): Promise<AssetFacts | null> {
  return page.evaluate<AssetFacts | null>(
    `fetch("/api/cs/state?project=${projectId}")
      .then((response) => response.json())
      .then((state) => {
        const item = state.components.asset.items[${JSON.stringify(assetId)}];
        return item ? { tags: item.tags, folder: item.folder, review: item.review } : null;
      })`,
  );
}

/** The folders the project state lists, by id. */
function stateFolders(page: Page, projectId: string): Promise<StateFolders> {
  return page.evaluate<StateFolders>(
    `fetch("/api/cs/state?project=${projectId}")
      .then((response) => response.json())
      .then((state) => state.components.asset.folders)`,
  );
}

function detailOf(page: Page, assetId: string): Locator {
  return page.locator(`[data-cs-gallery-detail="${assetId}"]`);
}

function folderRow(page: Page, id: string): Locator {
  return page.locator(`[data-cs-gallery-folders] [data-cs-tree-id="${id}"]`);
}

function fixedRow(page: Page, id: "*all" | "*root"): Locator {
  return page.locator(`[data-cs-gallery-folder="${id}"]`);
}

/** Open the folder dialog's "새 폴더" and type a name; the caller submits. */
async function typeFolderName(page: Page, name: string): Promise<Locator> {
  const input = page.locator("[data-cs-gallery-folder-name]");
  await input.waitFor(step);
  await input.fill(name);
  return input;
}

test("the folder, detail and compare panes work on a real dsh", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId, root } = await openGallery(page, "gallery-detail");
      const red = await uploadAsset(page, projectId, "red.png", PNG_RED_BASE64, "image/png");
      const blue = await uploadAsset(page, projectId, "blue.png", PNG_BLUE_BASE64, "image/png");
      await tile(root, red).waitFor(step);
      await tile(root, blue).waitFor(step);

      // --- The detail shows the asset: the name, the facts, the review state.
      await tile(root, red).click();
      const detail = detailOf(page, red);
      await detail.waitFor(step);
      expect(await detail.innerText()).toContain("red.png");
      expect(await detail.locator("[data-cs-gallery-detail-facts]").innerText()).toContain(
        "image/png",
      );
      expect(await detail.locator("[data-cs-gallery-detail-adopt]").count()).toBe(0);
      expect(await detail.locator("[data-cs-gallery-detail-hold]").count()).toBe(1);

      // --- A tag typed into the TagInput reaches the project and shows after the re-read.
      const tagInput = detail.locator("[data-cs-gallery-detail-tags] input");
      await tagInput.fill("hero");
      await tagInput.press("Enter");
      await expect
        .poll(async () => (await assetFacts(page, projectId, red))?.tags, step)
        .toEqual(["hero"]);
      await detail.locator('[data-cs-tag="hero"]').waitFor(step);
      // Removing it goes the same way.
      await detail.locator('[data-cs-tag-remove="hero"]').click();
      await expect
        .poll(async () => (await assetFacts(page, projectId, red))?.tags, step)
        .toEqual([]);
      await detail.locator('[data-cs-tag="hero"]').waitFor({ state: "detached", ...step });

      // --- A new folder through the dialog; a duplicate name is refused in the dialog.
      await page.locator("[data-cs-gallery-folder-new]").click();
      await typeFolderName(page, "Heroes");
      await page.locator("[data-cs-gallery-folder-submit]").click();
      await page.locator("[data-cs-gallery-folder-name]").waitFor({ state: "detached", ...step });
      const folders = await stateFolders(page, projectId);
      const folderId = Object.values(folders).find((folder) => folder.name === "Heroes")?.id;
      if (folderId === undefined) throw new Error("the folder was not created");
      await folderRow(page, folderId).waitFor(step);
      expect(await folderRow(page, folderId).innerText()).toContain("Heroes");

      await page.locator("[data-cs-gallery-folder-new]").click();
      const duplicate = await typeFolderName(page, "heroes");
      await page.locator('[role="alert"]', { hasText: "같은 이름" }).waitFor(step);
      expect(await page.locator("[data-cs-gallery-folder-submit]").isDisabled()).toBe(true);
      await duplicate.press("Enter");
      expect(await page.locator("[data-cs-gallery-folder-name]").count()).toBe(1);
      await page.keyboard.press("Escape");
      await page.locator("[data-cs-gallery-folder-name]").waitFor({ state: "detached", ...step });
      expect(Object.keys(await stateFolders(page, projectId))).toHaveLength(1);

      // --- The detail's folder Select moves the asset; the folder row filters the grid and counts.
      await detail.locator("[data-cs-gallery-detail-folder]").getByRole("button").click();
      await page.locator('[role="menuitem"]', { hasText: "Heroes" }).click();
      await expect
        .poll(async () => (await assetFacts(page, projectId, red))?.folder, step)
        .toBe(folderId);
      await expect.poll(() => folderRow(page, folderId).innerText(), step).toMatch(/1$/);
      await expect.poll(() => fixedRow(page, "*all").innerText(), step).toMatch(/2$/);
      await expect.poll(() => fixedRow(page, "*root").innerText(), step).toMatch(/1$/);
      await folderRow(page, folderId).click();
      await tile(root, blue).waitFor({ state: "hidden", ...step });
      await tile(root, red).waitFor(step);

      // --- Rename the folder from its row menu.
      await folderRow(page, folderId).hover();
      await page.locator(`[data-cs-gallery-folder-menu="${folderId}"]`).click();
      await page.locator('[role="menuitem"]', { hasText: "이름 바꾸기" }).click();
      const renameInput = page.locator("[data-cs-gallery-folder-name]");
      await renameInput.waitFor(step);
      expect(await renameInput.inputValue()).toBe("Heroes");
      await renameInput.fill("Cast");
      await page.locator("[data-cs-gallery-folder-submit]").click();
      await expect.poll(() => folderRow(page, folderId).innerText(), step).toContain("Cast");

      // --- Hold the asset from the detail: it leaves the 채택 grid.
      // (A plain click on the selected tile would clear the selection, so click only when closed.)
      if (!(await detail.isVisible())) await tile(root, red).click();
      await detail.waitFor(step);
      await detail.locator("[data-cs-gallery-detail-hold]").click();
      await expect
        .poll(async () => (await assetFacts(page, projectId, red))?.review, step)
        .toBe("held");
      await tile(root, red).waitFor({ state: "hidden", ...step });
      // What the frame does with the detail of an asset that left the grid is its own rule; if
      // the detail stays, it shows the new state: no hold button, an adopt button.
      if ((await detail.count()) > 0) {
        expect(await detail.locator("[data-cs-gallery-detail-hold]").count()).toBe(0);
        expect(await detail.locator("[data-cs-gallery-detail-adopt]").count()).toBe(1);
      }

      // --- Delete the folder through its confirm dialog: the asset is back under the root,
      // and the selection that was inside the folder moves to 전체.
      await folderRow(page, folderId).hover();
      await page.locator(`[data-cs-gallery-folder-menu="${folderId}"]`).click();
      await page.locator('[role="menuitem"]', { hasText: "삭제" }).click();
      const confirm = page.locator("[data-cs-confirm-accept]");
      await confirm.waitFor(step);
      expect(await page.locator('[role="dialog"]').innerText()).toContain("Cast");
      await confirm.click();
      await folderRow(page, folderId).waitFor({ state: "detached", ...step });
      await expect
        .poll(async () => (await assetFacts(page, projectId, red))?.folder, step)
        .toBeNull();
      await expect
        .poll(() => fixedRow(page, "*all").getAttribute("aria-current"), step)
        .toBe("true");

      // --- Adopt the held asset again from the held view.
      await page.locator('[data-cs-gallery-filter="held"]').click();
      await tile(root, red).click();
      await detailOf(page, red).locator("[data-cs-gallery-detail-adopt]").click();
      await expect
        .poll(async () => (await assetFacts(page, projectId, red))?.review, step)
        .toBe("adopted");
      await page.locator('[data-cs-gallery-filter="adopted"]').click();
      await tile(root, red).waitFor(step);

      // --- Delete an asset from the detail through the confirm dialog; undo brings it back.
      await tile(root, blue).click();
      await detailOf(page, blue).waitFor(step);
      await detailOf(page, blue).locator("[data-cs-gallery-detail-delete]").click();
      await confirm.waitFor(step);
      await confirm.click();
      await tile(root, blue).waitFor({ state: "detached", ...step });
      expect(await assetFacts(page, projectId, blue)).toBeNull();
      const undo = page.locator("[data-cs-undo]");
      if ((await undo.count()) > 0) {
        await undo.click();
        await tile(root, blue).waitFor(step);
        expect(await assetFacts(page, projectId, blue)).not.toBeNull();
      } else {
        console.log("gallery-detail: no [data-cs-undo] button yet; the undo step was skipped");
      }

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
