// The manage view on a real dsh: the agent switch writes `gen.settings` and flips when the state
// lands, the two download links point at the right routes, and the storage section says "not
// configured" without a bucket and drives check and copy against a fake S3 service with one.
// Spec: docs/archive/PLAN_3-6.md "관리 — `@cs/ui-manage`".

import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import {
  FakeS3,
  TEST_BUCKET,
  TEST_KEYS,
  TEST_REGION,
} from "../../packages/storage/src/testing/fake-s3.ts";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { GALLERY_STEP_TIMEOUT_MS, openGallery, runOperation } from "./gallery-rig.ts";

const step = { timeout: GALLERY_STEP_TIMEOUT_MS };

/** What the server's state says about the generation setting; undefined while the slice is absent. */
function genSetting(page: Page, projectId: string): Promise<boolean | undefined> {
  return page.evaluate<boolean | undefined>(
    `fetch("/api/cs/state?project=${encodeURIComponent(projectId)}")
      .then((response) => response.json())
      .then((state) => state.components.gen?.settings.agent_run)`,
  );
}

async function openManage(page: Page, name: string) {
  const { projectId } = await openGallery(page, name);
  await page.locator('[data-cs-view-tab="cs-manage"]').click();
  const root = page.locator(`[data-cs-manage="${projectId}"]`);
  await root.waitFor(step);
  return { projectId, root };
}

test("the generation switch, the download links and the storage line without a bucket", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId, root } = await openManage(page, "Manage");

      // The generation switch starts off; Blender is not loaded here, so it has no row.
      const toggle = root.locator('[data-cs-manage-setting="gen"] [role="switch"]');
      await toggle.waitFor(step);
      expect(await toggle.getAttribute("aria-checked")).toBe("false");
      expect(await root.locator('[data-cs-manage-setting="blender"]').count()).toBe(0);
      expect(await genSetting(page, projectId)).not.toBe(true);

      // Turning it on writes the setting and the switch shows the state after the re-read.
      await toggle.click();
      await expect.poll(() => genSetting(page, projectId), step).toBe(true);
      await expect.poll(() => toggle.getAttribute("aria-checked"), step).toBe("true");
      await expect.poll(() => toggle.isDisabled(), step).toBe(false);
      // A change made from outside flips it back without a reload.
      await runOperation(page, projectId, "gen.settings", { agent_run: false });
      await expect.poll(() => toggle.getAttribute("aria-checked"), step).toBe("false");

      // The two downloads are plain links to the routes.
      const encoded = encodeURIComponent(projectId);
      expect(await root.locator("[data-cs-manage-export]").getAttribute("href")).toBe(
        `/api/cs/export?project=${encoded}`,
      );
      expect(await root.locator("[data-cs-manage-backup]").getAttribute("href")).toBe(
        `/api/cs/backup?project=${encoded}`,
      );
      expect(
        await page.evaluate<number>(
          `fetch("/api/cs/backup?project=${encoded}").then((response) => response.status)`,
        ),
      ).toBe(200);

      // No bucket: a line says so and offers neither check nor copy.
      await root.locator("[data-cs-manage-storage-off]").waitFor(step);
      expect(await root.locator("[data-cs-manage-storage-check]").count()).toBe(0);
      expect(await root.locator("[data-cs-manage-storage-mirror]").count()).toBe(0);

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
}, 120_000);

test("storage checks the connection and copies the project to a bucket", async () => {
  const fake = await FakeS3.start();
  try {
    const dsh = await launchDsh({
      env: {
        CS_S3_ENDPOINT: fake.endpoint,
        CS_S3_BUCKET: TEST_BUCKET,
        CS_S3_REGION: TEST_REGION,
        CS_S3_PATH_STYLE: "1",
        CS_S3_ACCESS_KEY_ID: TEST_KEYS.accessKeyId,
        CS_S3_SECRET_ACCESS_KEY: TEST_KEYS.secretAccessKey,
      },
    });
    try {
      const session = await openPage(dsh.url);
      try {
        const { page } = session;
        const { projectId, root } = await openManage(page, "Mirror");
        await root.locator("[data-cs-manage-storage-on]").waitFor(step);
        // The target shows the endpoint's host, the bucket, and no secret.
        const target = await root.locator("[data-cs-manage-storage-target]").innerText();
        expect(target).toContain(new URL(fake.endpoint).host);
        expect(target).toContain(TEST_BUCKET);
        expect(await root.innerText()).not.toContain(TEST_KEYS.secretAccessKey);
        expect(await root.locator("[data-cs-manage-job-none]").count()).toBe(1);

        await root.locator("[data-cs-manage-storage-check]").click();
        await root.locator('[data-cs-manage-storage-check-result="ok"]').waitFor(step);

        // A step so the folder has something to copy besides the logs of project creation.
        await runOperation(page, projectId, "asset.folder_create", { name: "copied" });
        await root.locator("[data-cs-manage-storage-mirror]").click();
        const job = root.locator('[data-cs-manage-job="done"]');
        await job.waitFor(step);
        const facts = await job.locator("[data-cs-manage-job-facts]").innerText();
        const uploaded = Number(/올림\s+(\d+)/.exec(facts)?.[1] ?? "0");
        expect(uploaded).toBeGreaterThan(0);
        expect(fake.of("PUT").length).toBeGreaterThanOrEqual(uploaded);
        expect(await job.locator("[data-cs-manage-job-failures]").count()).toBe(0);

        expect(session.issues).toEqual([]);
      } finally {
        await session.close();
      }
    } finally {
      await dsh.stop();
    }
  } finally {
    await fake.close();
  }
}, 120_000);
