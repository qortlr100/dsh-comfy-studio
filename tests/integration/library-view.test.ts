// The shared library dialog (@cs/ui-library, stage 7-4) opened from the workflow view on a real
// dsh. In EP01: import a graph file and publish it to the library. In EP02: import it from the
// library. Back in EP01: rename the workflow and update the shared copy; in EP02 the dialog then
// offers "동기화" and the sync brings the new name and revision. Then rename and delete the shared
// item from the dialog. No console error or warning on the way.
// Spec: docs/archive/PLAN_7-4.md "계약 ② @cs/ui-library".

import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { removeTempFiles } from "./chat-rig.ts";
import { GALLERY_STEP_TIMEOUT_MS, openGallery, runOperation } from "./gallery-rig.ts";

afterEach(removeTempFiles);

const step = { timeout: GALLERY_STEP_TIMEOUT_MS };

const GRAPH = {
  "1": { class_type: "CLIPTextEncode", inputs: { text: "a red fox" } },
  "2": { class_type: "KSampler", inputs: { seed: 7, steps: 20, positive: ["1", 0] } },
  "3": { class_type: "SaveImage", inputs: { filename_prefix: "fox", images: ["2", 0] } },
};

interface WorkflowFacts {
  id: string;
  name: string;
  shared_id?: string;
  shared_rev?: number;
}

interface SharedFacts {
  id: string;
  name: string;
  rev: number;
}

/** The project's workflows. */
async function workflowsOf(page: Page, projectId: string): Promise<WorkflowFacts[]> {
  const state = await page.evaluate<{
    components: { workflow: { items: Record<string, WorkflowFacts> } };
  }>(`fetch("/api/cs/state?project=${projectId}").then((response) => response.json())`);
  return Object.values(state.components.workflow.items);
}

/** The workflow-kind items of the shared library, as the route lists them. */
async function sharedOf(page: Page): Promise<SharedFacts[]> {
  const answer = await page.evaluate<{ items: SharedFacts[] }>(
    `fetch("/api/cs/library?kind=workflow").then((response) => response.json())`,
  );
  return answer.items;
}

/** Open a project from the sidebar and bring its workflow view to the screen. */
async function openWorkflowView(page: Page, projectId: string): Promise<Locator> {
  const frame = page.locator(`[data-cs-project-frame="${projectId}"]`);
  if ((await frame.count()) === 0) {
    await page.locator(`[data-cs-project="${projectId}"] [data-cs-project-open]`).click();
    await frame.waitFor(step);
  }
  await page.locator('[data-cs-view-tab="cs-workflow"]').click();
  const root = page.locator(`[data-cs-workflow="${projectId}"]`);
  await root.waitFor(step);
  return root;
}

/** Open the library dialog from the list pane. */
async function openLibrary(page: Page, root: Locator): Promise<Locator> {
  await root.locator("[data-cs-wf-library]").click();
  const dialog = page.locator('[data-cs-library-dialog="workflow"]');
  await dialog.waitFor(step);
  return dialog;
}

async function closeLibrary(page: Page): Promise<void> {
  await page.locator("[data-cs-library-close]").click();
  await page.locator("[data-cs-library-dialog]").waitFor({ state: "detached", ...step });
}

test("the library dialog: publish, import, update, sync, rename, delete", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;

      // EP01: make a workflow from a file.
      const ep01 = await openGallery(page, "EP01");
      const root01 = await openWorkflowView(page, ep01.projectId);
      await root01.locator("[data-cs-wf-file-input]").setInputFiles({
        name: "fox.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(GRAPH), "utf8"),
      });
      await expect.poll(async () => (await workflowsOf(page, ep01.projectId)).length, step).toBe(1);
      const made = (await workflowsOf(page, ep01.projectId))[0];
      if (made === undefined) throw new Error("The workflow was not made.");

      // An empty library says so; the project's workflow offers "등록".
      let dialog = await openLibrary(page, root01);
      expect(await dialog.locator("[data-cs-library-shared]").count()).toBe(0);
      await dialog
        .locator(`[data-cs-library-local="${made.id}"] [data-cs-library-action="publish"]`)
        .click();
      await expect.poll(() => dialog.locator("[data-cs-library-shared]").count(), step).toBe(1);
      expect(await sharedOf(page)).toMatchObject([{ name: "fox", rev: 1 }]);
      const shared = (await sharedOf(page))[0];
      if (shared === undefined) throw new Error("The shared item was not made.");
      await closeLibrary(page);

      // EP02: import it from the library; the new workflow is selected.
      const ep02 = await openGallery(page, "EP02");
      const root02 = await openWorkflowView(page, ep02.projectId);
      dialog = await openLibrary(page, root02);
      await dialog
        .locator(`[data-cs-library-shared="${shared.id}"] [data-cs-library-action="import"]`)
        .click();
      await expect.poll(async () => (await workflowsOf(page, ep02.projectId)).length, step).toBe(1);
      const imported = (await workflowsOf(page, ep02.projectId))[0];
      expect(imported).toMatchObject({ name: "fox", shared_id: shared.id, shared_rev: 1 });
      if (imported === undefined) throw new Error("The workflow was not imported.");
      // The import is done for this shared item: its button is off and no "동기화" is offered.
      await expect
        .poll(
          () =>
            dialog
              .locator(`[data-cs-library-shared="${shared.id}"] [data-cs-library-action="import"]`)
              .isDisabled(),
          step,
        )
        .toBe(true);
      expect(await dialog.locator('[data-cs-library-action="sync"]').count()).toBe(0);
      await closeLibrary(page);
      await root02.locator(`[data-cs-wf-item="${imported.id}"]`).waitFor(step);

      // EP01: rename the workflow and update the shared copy.
      const back01 = await openWorkflowView(page, ep01.projectId);
      await runOperation(page, ep01.projectId, "workflow.update", {
        workflow: made.id,
        name: "Fox v2",
      });
      await expect
        .poll(async () => (await workflowsOf(page, ep01.projectId))[0]?.name, step)
        .toBe("Fox v2");
      dialog = await openLibrary(page, back01);
      await dialog
        .locator(`[data-cs-library-local="${made.id}"] [data-cs-library-action="publish"]`)
        .click();
      await expect
        .poll(async () => (await sharedOf(page))[0], step)
        .toMatchObject({ id: shared.id, name: "Fox v2", rev: 2 });
      await closeLibrary(page);

      // EP02: the dialog offers "동기화"; the sync brings the new name and revision.
      const again02 = await openWorkflowView(page, ep02.projectId);
      dialog = await openLibrary(page, again02);
      const sync = dialog.locator(
        `[data-cs-library-local="${imported.id}"] [data-cs-library-action="sync"]`,
      );
      await sync.waitFor(step);
      await sync.click();
      await expect
        .poll(async () => (await workflowsOf(page, ep02.projectId))[0], step)
        .toMatchObject({ name: "Fox v2", shared_rev: 2 });
      await sync.waitFor({ state: "detached", ...step });

      // Rename the shared item inline, then delete it after the confirmation.
      const row = dialog.locator(`[data-cs-library-shared="${shared.id}"]`);
      await row.locator('[data-cs-library-action="rename"]').click();
      await row.locator("[data-cs-library-rename-input]").fill("Fox final");
      await row.locator("[data-cs-library-rename-save]").click();
      await expect.poll(async () => (await sharedOf(page))[0]?.name, step).toBe("Fox final");
      await row.locator('[data-cs-library-action="delete"]').click();
      await page.locator("[data-cs-confirm-accept]").click();
      await row.waitFor({ state: "detached", ...step });
      expect(await sharedOf(page)).toEqual([]);
      // The project's workflow stays, now unlinked from a missing shared item: "등록" again.
      expect(await dialog.locator(`[data-cs-library-local="${imported.id}"]`).count()).toBe(1);
      await closeLibrary(page);

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
