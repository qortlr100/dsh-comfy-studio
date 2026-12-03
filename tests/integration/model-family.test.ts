// The user-declared model families (stage 7-4, docs/archive/PLAN_7-4.md "⑤ 계열 지정의 화면") on a real dsh with the fake
// ComfyUI server registered. A checkpoint whose name tells no family reads "미확인" in the settings model list; a
// family picked there reads "직접 지정", and the readiness line of a workflow that loads the checkpoint shows the same
// declaration. A change made from the readiness picker shows in the settings list, and "자동" clears it again.
//
// What it assumes: the fake lists `checkpoints/cs-test-base.safetensors` (comfy-fake.ts) and the family library does
// not tell a family from that name; the library has the families "SDXL" and "FLUX.1". It checks the screens through
// their markers (`data-cs-model-family*` in the settings list, `data-cs-readiness-family*` in the readiness line).

import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { removeTempFiles } from "./chat-rig.ts";
import { FAKE_MODELS, startFakeComfy } from "./comfy-fake.ts";
import {
  SAMPLER_GRAPH,
  catalogOf,
  importWorkflow,
  registerServer,
  SERVER_NAME,
  timingPatch,
} from "./comfy-provider-rig.ts";
import { GALLERY_STEP_TIMEOUT_MS, openGallery } from "./gallery-rig.ts";

afterEach(removeTempFiles);

const step = { timeout: GALLERY_STEP_TIMEOUT_MS };
const FILE = FAKE_MODELS["checkpoints"]?.[0] ?? "cs-test-base.safetensors";

/** Open dsh's settings and the model list of the one registered server (checkpoints is the first folder). */
async function openModels(page: Page): Promise<{ panel: Locator; section: Locator }> {
  await page.locator('button[aria-label="Account menu"]').click(step);
  await page.getByRole("menuitem", { name: "Settings" }).click(step);
  const panel = page.locator('[role="dialog"][data-shortcut-modal="settings"]');
  await panel.waitFor(step);
  await panel.locator("nav button", { hasText: "ComfyUI 서버" }).click(step);
  const section = panel.locator("[data-cs-servers-section]");
  await section.waitFor(step);
  await section
    .locator(
      `[data-cs-server][data-cs-server-name="${SERVER_NAME}"] [data-cs-server-action="models"]`,
    )
    .click(step);
  await section.locator('[data-cs-models-state="ready"]').waitFor(step);
  return { panel, section };
}

/** Pick an option of a `Select` trigger by its label. */
async function pick(page: Page, trigger: Locator, label: string | RegExp): Promise<void> {
  await trigger.click(step);
  await page.getByRole("menuitem", { name: label }).first().click(step);
}

test("a family declared in the settings reaches the readiness line, and back", async () => {
  const comfy = await startFakeComfy();
  try {
    const dsh = await launchDsh({ patches: [timingPatch()] });
    try {
      const session = await openPage(dsh.url);
      try {
        const { page } = session;
        const { projectId } = await openGallery(page, "Families");
        await registerServer(page, comfy.url);
        await expect.poll(async () => (await catalogOf(page)).length, step).toBe(1);

        // 1. The settings list: the checkpoint's family is not known.
        const { panel, section } = await openModels(page);
        const row = section.locator(`[data-cs-model-family="${FILE}"]`);
        await row.waitFor(step);
        const evidence = row.locator("[data-cs-model-family-evidence]");
        expect(await evidence.getAttribute("data-cs-model-family-evidence")).toBe("unknown");
        expect(await evidence.innerText()).toBe("미확인");
        // The picker is mounted on demand, not for every row.
        expect(await section.locator("[data-cs-model-family-select]").count()).toBe(0);

        // 2. Pick a family: the row reads "직접 지정" once the list is read again.
        await row.locator("[data-cs-model-family-edit]").click(step);
        await pick(page, row.locator("[data-cs-model-family-select]"), /^SDXL$/);
        await expect
          .poll(() => evidence.getAttribute("data-cs-model-family-evidence"), step)
          .toBe("declared");
        expect(await row.innerText()).toContain("SDXL");
        expect(await evidence.innerText()).toBe("직접 지정");
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached", ...step });

        // 3. A workflow that loads the checkpoint: the readiness line shows the declaration.
        const workflow = await importWorkflow(page, projectId, SAMPLER_GRAPH, "sampler");
        await page.locator('[data-cs-view-tab="cs-workflow"]').click(step);
        const root = page.locator(`[data-cs-workflow="${projectId}"]`);
        await root.locator(`[data-cs-wf-item="${workflow}"]`).click(step);
        await root.locator(`[data-cs-wf-detail="${workflow}"]`).waitFor(step);
        await page.locator('[id="cs-wf-tab-run"]').click(step);
        const line = root.locator("[data-cs-wf-readiness]");
        await expect
          .poll(() => line.getAttribute("data-cs-wf-readiness-state"), step)
          .toBe("ready");
        await line.locator("[data-cs-wf-readiness-toggle]").click(step);
        const family = line.locator(`[data-cs-readiness-family="${FILE}"]`);
        await family.waitFor(step);
        const lineEvidence = family.locator("[data-cs-readiness-family-evidence]");
        expect(await lineEvidence.getAttribute("data-cs-readiness-family-evidence")).toBe(
          "declared",
        );
        expect(await family.innerText()).toContain("SDXL");

        // 4. Change it from the readiness picker: the line is read again with the new family.
        await pick(page, family.locator("[data-cs-readiness-family-select]"), /^FLUX\.1$/);
        await expect.poll(() => family.innerText(), step).toContain("FLUX.1");
        expect(await lineEvidence.getAttribute("data-cs-readiness-family-evidence")).toBe(
          "declared",
        );

        // 5. The settings list shows the same family.
        const again = await openModels(page);
        const sameRow = again.section.locator(`[data-cs-model-family="${FILE}"]`);
        await sameRow.waitFor(step);
        expect(await sameRow.innerText()).toContain("FLUX.1");
        expect(
          await sameRow
            .locator("[data-cs-model-family-evidence]")
            .getAttribute("data-cs-model-family-evidence"),
        ).toBe("declared");
        await page.keyboard.press("Escape");
        await again.panel.waitFor({ state: "detached", ...step });

        // 6. "자동" clears the declaration: the readiness line and the list read "미확인" again.
        await pick(page, family.locator("[data-cs-readiness-family-select]"), /^자동/);
        await expect
          .poll(() => lineEvidence.getAttribute("data-cs-readiness-family-evidence"), step)
          .toBe("unknown");
        const last = await openModels(page);
        const lastRow = last.section.locator(`[data-cs-model-family="${FILE}"]`);
        await lastRow.waitFor(step);
        expect(
          await lastRow
            .locator("[data-cs-model-family-evidence]")
            .getAttribute("data-cs-model-family-evidence"),
        ).toBe("unknown");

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
});
