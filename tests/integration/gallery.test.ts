// The gallery view (@cs/ui-gallery, stage 3-2) in a real dsh: an empty library, uploads from the
// view and from outside it, the counts and the review filter, the search, the selection bar, the
// project switch, and the batch blocks of assets waiting for review. Spec: docs/archive/PLAN_3-2.md.

import { fileURLToPath } from "node:url";
import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { patchFile, removeTempFiles } from "./chat-rig.ts";
import {
  GALLERY_STEP_TIMEOUT_MS,
  PNG_BLUE_BASE64,
  PNG_RED_BASE64,
  openGallery,
  runOperation,
  tile,
  uploadAsset,
} from "./gallery-rig.ts";

afterEach(removeTempFiles);

const PROVIDER_PATH = fileURLToPath(new URL("./fixtures/catalog-provider.ts", import.meta.url));

/** A small graph in ComfyUI's API format; the fake provider runs anything. */
const GRAPH = {
  "1": { class_type: "CLIPTextEncode", inputs: { text: "a red fox" } },
  "2": { class_type: "SaveImage", inputs: { filename_prefix: "fox", images: ["1", 0] } },
};
const GRAPH_BASE64 = Buffer.from(JSON.stringify(GRAPH)).toString("base64");

/** Waits until the element's text contains the given text. */
async function hasText(locator: Locator, text: string): Promise<void> {
  await expect
    .poll(async () => (await locator.textContent()) ?? "", { timeout: GALLERY_STEP_TIMEOUT_MS })
    .toContain(text);
}

/** The asset ids of the tiles on screen. */
async function shownIds(page: Page): Promise<string[]> {
  return page.evaluate<string[]>(
    `Array.from(document.querySelectorAll("[data-cs-gallery] [data-cs-asset]"), (cell) => cell.getAttribute("data-cs-asset"))`,
  );
}

test("the gallery shows the library, takes uploads, filters, and reviews a selection", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId, root } = await openGallery(page, "Gallery test");
      const filterButton = (review: string) => root.locator(`[data-cs-gallery-filter="${review}"]`);

      // An empty library says so and offers the upload.
      await root.getByText("아직 에셋이 없습니다").waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
      expect(await root.locator("[data-cs-gallery-upload]").count()).toBe(1);

      // A file from the view's own input shows up without a reload.
      await root.locator("[data-cs-gallery-file-input]").setInputFiles({
        name: "red.png",
        mimeType: "image/png",
        buffer: Buffer.from(PNG_RED_BASE64, "base64"),
      });
      await expect
        .poll(() => root.locator("[data-cs-asset]").count(), { timeout: GALLERY_STEP_TIMEOUT_MS })
        .toBe(1);
      const [red] = await shownIds(page);
      if (red === undefined) throw new Error("The uploaded asset has no tile.");
      await tile(root, red).getByText("red.png").waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });

      // A file added from outside arrives by the event stream.
      const blue = await uploadAsset(page, projectId, "blue.png", PNG_BLUE_BASE64);
      await tile(root, blue).waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
      expect(await root.locator("[data-cs-asset]").count()).toBe(2);

      // The counts on the filter buttons.
      await hasText(filterButton("adopted"), "2");
      await hasText(filterButton("held"), "0");
      await hasText(filterButton("all"), "2");
      expect(await filterButton("adopted").getAttribute("aria-pressed")).toBe("true");

      // Holding one from outside moves it to the held filter.
      await runOperation(page, projectId, "asset.review", { review: "held" }, [
        { role: "asset", ref: blue },
      ]);
      await tile(root, blue).waitFor({ state: "detached", timeout: GALLERY_STEP_TIMEOUT_MS });
      await hasText(filterButton("adopted"), "1");
      await hasText(filterButton("held"), "1");
      await filterButton("held").click();
      await tile(root, blue).waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
      expect(await tile(root, red).count()).toBe(0);
      expect(await tile(root, blue).getAttribute("data-cs-asset-review")).toBe("held");
      await filterButton("adopted").click();
      await tile(root, red).waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });

      // The search narrows the grid as one types.
      await filterButton("all").click();
      await expect.poll(() => root.locator("[data-cs-asset]").count()).toBe(2);
      const search = root.locator("[data-cs-gallery-search]");
      await search.fill("blue");
      await expect.poll(() => shownIds(page), { timeout: GALLERY_STEP_TIMEOUT_MS }).toEqual([blue]);
      await search.fill("nothing like it");
      await root
        .getByText("조건에 맞는 에셋이 없습니다")
        .waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
      await root.locator("[data-cs-gallery-clear-filter]").click();
      await expect.poll(() => root.locator("[data-cs-asset]").count()).toBe(2);
      expect(await search.inputValue()).toBe("");

      // Two selected tiles bring up the bar; holding on the bar moves both.
      await filterButton("adopted").click();
      await tile(root, red).waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
      const second = await uploadAsset(
        page,
        projectId,
        "green.png",
        PNG_RED_BASE64.slice(0, -4) + "AAA=",
      );
      await tile(root, second).waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
      await tile(root, red).locator('[role="button"]').click();
      await tile(root, second)
        .locator('[role="button"]')
        .click({ modifiers: ["Control"] });
      const bar = root.locator("[data-cs-gallery-selection]");
      await bar.waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
      await hasText(bar, "2개 선택");
      await bar.locator("[data-cs-gallery-selection-hold]").click();
      await tile(root, red).waitFor({ state: "detached", timeout: GALLERY_STEP_TIMEOUT_MS });
      await bar.waitFor({ state: "detached", timeout: GALLERY_STEP_TIMEOUT_MS });
      await hasText(filterButton("held"), "3");

      // Another project shows only its own assets; coming back shows ours.
      const other = await openGallery(page, "Other project");
      await other.root
        .getByText("아직 에셋이 없습니다")
        .waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
      expect(await shownIds(page)).toEqual([]);
      await page.locator(`[data-cs-project="${projectId}"] [data-cs-project-open]`).click();
      await page
        .locator(`[data-cs-project-frame="${projectId}"]`)
        .waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
      const backTab = page.locator('[data-cs-view-tab="cs-gallery"]');
      if ((await backTab.count()) > 0 && (await backTab.getAttribute("aria-selected")) !== "true") {
        await backTab.click();
      }
      const back = page.locator(`[data-cs-gallery="${projectId}"]`);
      await back.waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
      await back.locator('[data-cs-gallery-filter="held"]').click();
      await expect.poll(() => root.locator("[data-cs-asset]").count()).toBe(3);

      // The dark scheme draws it too, with nothing in the console.
      await page.emulateMedia({ colorScheme: "dark" });
      await page.waitForFunction(`document.body.hasAttribute("data-ds-dark-theme")`, undefined, {
        timeout: GALLERY_STEP_TIMEOUT_MS,
      });
      expect(await root.locator("[data-cs-asset]").count()).toBe(3);
      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});

test("assets waiting for review come in batches that are adopted together", async () => {
  // A provider that runs any graph stands in for ComfyUI: a generation makes pending outputs.
  const providerPatch = patchFile(
    [{ insert: [{ id: "cs-test-catalog-provider", name: PROVIDER_PATH }] }],
    "provider.patch.yml",
  );
  const dsh = await launchDsh({ patches: [providerPatch] });
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId, root } = await openGallery(page, "Batch test");

      // A workflow from a staged graph file, then a run of two outputs.
      const staged = await page.evaluate<{ asset: string }>(
        `fetch("/api/cs/asset/stage?project=${projectId}&name=fox.json&mime=${encodeURIComponent("application/json")}", {
          method: "POST",
          body: Uint8Array.from(atob(${JSON.stringify(GRAPH_BASE64)}), (c) => c.charCodeAt(0)),
        }).then((response) => response.json())`,
      );
      const workflow = await runOperation(page, projectId, "workflow.create", {}, [
        { role: "file", ref: staged.asset },
      ]);
      const run = await runOperation(page, projectId, "gen.run", {
        workflow: workflow.id,
        count: 2,
        label: "foxes",
      });

      // Nothing is adopted yet, so the empty state may show for a moment; the pending filter
      // is on the toolbar once the outputs are in the library.
      const pendingFilter = root.locator('[data-cs-gallery-filter="pending"]');
      await pendingFilter.waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
      await hasText(pendingFilter, "2");
      await pendingFilter.click();
      const group = root.locator(`[data-cs-gallery-group="${run.id}"]`);
      await group.waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
      await hasText(group, "foxes");
      expect(await group.locator("[data-cs-asset]").count()).toBe(2);
      expect(await group.locator('[data-cs-asset-review="pending"]').count()).toBe(2);

      // Adopting the batch empties the pending view and fills the adopted one.
      await group.locator("[data-cs-gallery-group-adopt]").click();
      await group.waitFor({ state: "detached", timeout: GALLERY_STEP_TIMEOUT_MS });
      await hasText(root.locator('[data-cs-gallery-filter="adopted"]'), "2");
      await root.locator('[data-cs-gallery-filter="adopted"]').click();
      await expect.poll(() => root.locator("[data-cs-asset]").count()).toBe(2);
      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
