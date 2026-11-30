// A running record's progress as the views draw it (docs/PLAN_4-2.md "5. 화면"): the gallery's running
// strip and the generation view's list row and detail pane show the node, the step and the run of the
// batch while a slow run goes on, drop it when the record ends, and draw it again after a reload.
// A real dsh with our bundle and the fake ComfyUI server (comfy-fake.ts) with slow steps.

import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { removeTempFiles } from "./chat-rig.ts";
import { startFakeComfy } from "./comfy-fake.ts";
import {
  SAMPLER_GRAPH,
  catalogOf,
  importWorkflow,
  registerServer,
  startRun,
  timingPatch,
  waitEnded,
} from "./comfy-provider-rig.ts";
import { GALLERY_STEP_TIMEOUT_MS, openGallery } from "./gallery-rig.ts";

afterEach(removeTempFiles);

const STEP = { timeout: GALLERY_STEP_TIMEOUT_MS };

/** Poll `read` until it has given two different non-empty values; returns every value seen. */
async function seeAdvance(read: () => Promise<string | null>): Promise<string[]> {
  const seen: string[] = [];
  await expect
    .poll(
      async () => {
        const value = await read().catch(() => null);
        if (value !== null && value !== "" && !seen.includes(value)) seen.push(value);
        return seen.length;
      },
      { timeout: GALLERY_STEP_TIMEOUT_MS, interval: 40 },
    )
    .toBeGreaterThanOrEqual(2);
  return seen;
}

/** Bring the project's gallery back after a reload. */
async function reopenGallery(page: Page, projectId: string): Promise<Locator> {
  const root = page.locator(`[data-cs-gallery="${projectId}"]`);
  if ((await root.count()) === 0) {
    const open = page.locator(`[data-cs-project="${projectId}"] [data-cs-project-open]`);
    await open.waitFor(STEP);
    await open.click();
    const tab = page.locator('[data-cs-view-tab="cs-gallery"]');
    if ((await tab.count()) > 0 && (await tab.getAttribute("aria-selected")) !== "true") {
      await tab.click();
    }
  }
  await root.waitFor(STEP);
  return root;
}

test("the gallery strip and the generation view draw a running record's progress", async () => {
  const comfy = await startFakeComfy({ steps: 8, stepDelayMs: 150 });
  try {
    const dsh = await launchDsh({ patches: [timingPatch()] });
    try {
      const session = await openPage(dsh.url);
      try {
        const { page } = session;
        const { projectId, root } = await openGallery(page, "Progress");
        await registerServer(page, comfy.url);
        await expect.poll(async () => (await catalogOf(page)).length, STEP).toBe(1);
        const workflow = await importWorkflow(page, projectId, SAMPLER_GRAPH, "fox");

        // The gallery's strip, over a batch of two runs.
        const first = await startRun(page, projectId, { workflow, count: 2, label: "strip" });
        expect(first.status).toBe(200);
        const strip = root.locator(`[data-cs-gallery-running="${first.body.id}"]`);
        const progress = strip.locator("[data-cs-gallery-running-progress]");
        await progress.waitFor(STEP);
        const part = strip.locator("[data-cs-gallery-running-part]");
        const seen = await seeAdvance(() =>
          progress.getAttribute("data-cs-gallery-running-progress"),
        );
        expect(seen.every((value) => /^\d+\/8$/.test(value))).toBe(true);
        expect(await strip.locator("[data-cs-gallery-running-label]").innerText()).toBe("KSampler");
        expect(await strip.locator("[data-cs-gallery-running-step]").innerText()).toMatch(
          /^\d+\/8$/,
        );
        // The run of the batch: 1 of 2, then 2 of 2.
        const parts: string[] = [];
        await expect
          .poll(
            async () => {
              const text = await part.innerText().catch(() => "");
              if (text !== "" && !parts.includes(text)) parts.push(text);
              return parts.join(",");
            },
            { timeout: 20_000, interval: 50 },
          )
          .toBe("실행 1/2,실행 2/2");
        await waitEnded(page, projectId, first.body.id);
        await strip.waitFor({ state: "detached", ...STEP });
        expect(await root.locator("[data-cs-gallery-running]").count()).toBe(0);

        // The generation view: the list row and the detail pane of a second batch.
        await page.locator('[data-cs-view-tab="cs-generation"]').click();
        const view = page.locator(`[data-cs-generation="${projectId}"]`);
        await view.waitFor(STEP);
        const second = await startRun(page, projectId, { workflow, label: "view" });
        expect(second.status).toBe(200);
        const row = view.locator(`[data-cs-gen-item="${second.body.id}"]`);
        await row.waitFor(STEP);
        const itemProgress = row.locator("[data-cs-gen-item-progress]");
        await itemProgress.waitFor(STEP);
        const itemSeen = await seeAdvance(() =>
          itemProgress.getAttribute("data-cs-gen-item-progress"),
        );
        expect(itemSeen.every((value) => /^\d+\/8$/.test(value))).toBe(true);
        expect(await itemProgress.locator("[data-cs-gen-progress-label]").innerText()).toBe(
          "KSampler",
        );
        const detail = view.locator(`[data-cs-gen-detail="${second.body.id}"]`);
        if ((await detail.count()) === 0) await row.click();
        const detailProgress = detail.locator("[data-cs-gen-detail-progress]");
        await detailProgress.waitFor(STEP);
        expect(await detailProgress.getAttribute("data-cs-gen-detail-progress")).toMatch(
          /^\d+\/8$/,
        );
        expect(await detailProgress.locator('[role="progressbar"]').count()).toBe(1);
        await waitEnded(page, projectId, second.body.id);
        await expect.poll(() => view.locator("[data-cs-gen-item-progress]").count(), STEP).toBe(0);
        await expect
          .poll(() => view.locator("[data-cs-gen-detail-progress]").count(), STEP)
          .toBe(0);

        // A reload in the middle of a run: the strip draws a step again once the state is read.
        await page.locator('[data-cs-view-tab="cs-gallery"]').click();
        // This run must outlast the reload and the reopening of the gallery, on a loaded machine too.
        comfy.script({ steps: 8, stepDelayMs: 1500 });
        const third = await startRun(page, projectId, { workflow, label: "reload" });
        const marker = `[data-cs-gallery-running="${third.body.id}"] [data-cs-gallery-running-progress]`;
        await root.locator(marker).waitFor(STEP);
        await page.reload({ waitUntil: "networkidle" });
        const reopened = await reopenGallery(page, projectId);
        const after = reopened.locator(marker);
        await after.waitFor(STEP);
        await expect
          .poll(
            async () => (await after.getAttribute("data-cs-gallery-running-progress")) ?? "",
            STEP,
          )
          .toMatch(/^\d+\/8$/);
        await waitEnded(page, projectId, third.body.id);

        // The dark scheme draws the strip too.
        await page.emulateMedia({ colorScheme: "dark" });
        await page.waitForFunction(
          `document.body.hasAttribute("data-ds-dark-theme")`,
          undefined,
          STEP,
        );
        comfy.script({ steps: 8, stepDelayMs: 400 });
        const fourth = await startRun(page, projectId, { workflow, label: "dark" });
        await reopened
          .locator(
            `[data-cs-gallery-running="${fourth.body.id}"] [data-cs-gallery-running-progress]`,
          )
          .waitFor(STEP);
        await waitEnded(page, projectId, fourth.body.id);

        expect(session.issues).toEqual([]);
      } finally {
        await session.close();
      }
    } finally {
      await dsh.stop();
    }
  } finally {
    await comfy.close();
  }
}, 120_000);
