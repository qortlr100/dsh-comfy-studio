// The speech and image request dialogs and their switches on a real dsh (stage 7-4, docs/archive/PLAN_7-4.md
// 계약 ④): with fake OpenAI-compatible TTS and image servers configured, the generation tab shows
// "음성 합성" and "이미지 생성", a synthesized line becomes a speech batch with a player that can be
// adopted, a prompt becomes an image batch with an image tile, and the manage tab offers the two
// agent switches. Without the servers neither button nor switch exists.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { makeImagePng, makeSpeechWav } from "../../packages/catalog/src/testing/fake-provider.ts";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { GALLERY_STEP_TIMEOUT_MS, openGallery } from "./gallery-rig.ts";

const step = { timeout: GALLERY_STEP_TIMEOUT_MS };

interface FakeApi {
  baseURL: string;
  paths: string[];
  close(): Promise<void>;
}

/** An OpenAI-compatible server that answers every request with the bytes `reply` makes. */
async function startFake(
  reply: (path: string) => { type: string; body: Uint8Array | string },
): Promise<FakeApi> {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const path = req.url ?? "";
      paths.push(path);
      const answer = reply(path);
      res.writeHead(200, { "content-type": answer.type });
      res.end(typeof answer.body === "string" ? answer.body : Buffer.from(answer.body));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("Fake server has no port.");
  const { port }: AddressInfo = addr;
  return {
    baseURL: `http://127.0.0.1:${String(port)}/v1`,
    paths,
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

/** The setting the server's state holds for a component; undefined while its slice is absent. */
function agentRun(page: Page, projectId: string, slice: string): Promise<boolean | undefined> {
  return page.evaluate<boolean | undefined>(
    `fetch("/api/cs/state?project=${encodeURIComponent(projectId)}")
      .then((response) => response.json())
      .then((state) => state.components[${JSON.stringify(slice)}]?.settings.agent_run)`,
  );
}

test("the two requests, their batches, and the agent switches", async () => {
  const tts = await startFake(() => ({ type: "audio/wav", body: makeSpeechWav(250) }));
  const images = await startFake(() => ({
    type: "application/json",
    body: JSON.stringify({
      data: [{ b64_json: Buffer.from(makeImagePng([200, 80, 40])).toString("base64") }],
    }),
  }));
  try {
    const dsh = await launchDsh({
      env: {
        CS_TTS_BASE_URL: tts.baseURL,
        CS_TTS_MODEL: "tts-1",
        CS_TTS_KEY_REF: "CS_TTS_API_KEY",
        CS_TTS_API_KEY: "view-test-tts-key",
        CS_TTS_VOICES: "alloy:Alloy,nova:Nova",
        CS_IMAGE_BASE_URL: images.baseURL,
        CS_IMAGE_MODEL: "gpt-image-1",
        CS_IMAGE_KEY_REF: "CS_IMAGE_API_KEY",
        CS_IMAGE_API_KEY: "view-test-image-key",
      },
    });
    try {
      const session = await openPage(dsh.url);
      try {
        const { page } = session;
        const { projectId } = await openGallery(page, "Speech and image");
        await page.locator('[data-cs-view-tab="cs-generation"]').click();
        const root = page.locator(`[data-cs-generation="${projectId}"]`);
        await root.waitFor(step);

        const speechButton = root.locator('[data-cs-gen-open="speech"]');
        const imageButton = root.locator('[data-cs-gen-open="image"]');
        await speechButton.waitFor(step);
        await imageButton.waitFor(step);

        // Speech: the line and a voice picked from the list; "시작" is shut until both are there.
        await speechButton.click();
        const speechBody = page.locator("[data-cs-gen-speech-dialog]");
        await speechBody.waitFor(step);
        const speechSubmit = page.locator("[data-cs-gen-speech-submit]");
        expect(await speechSubmit.isDisabled()).toBe(true);
        await page.locator("[data-cs-gen-speech-text]").fill("Good morning, everyone.");
        await page.locator("[data-cs-gen-speech-voice]").click();
        await page.getByRole("menuitem", { name: "Nova" }).click(step);
        await expect.poll(() => speechSubmit.isDisabled(), step).toBe(false);
        await speechSubmit.click();
        await speechBody.waitFor({ state: "detached", ...step });

        const speechItem = root.locator('[data-cs-gen-batch-kind="speech"]').first();
        await speechItem.waitFor(step);
        const speechRow = root
          .locator('[data-cs-gen-item][data-cs-gen-item-status="done"]')
          .first();
        await speechRow.waitFor(step);
        // The new batch is open: a kind badge, a player for the audio, and the review buttons.
        const detail = root.locator("[data-cs-gen-detail]");
        await detail.waitFor(step);
        expect(await detail.getAttribute("data-cs-gen-detail-batch-kind")).toBe("speech");
        const audio = detail.locator("audio[data-cs-gen-output-audio]");
        await audio.waitFor(step);
        expect(await audio.getAttribute("preload")).toBe("none");
        expect(await detail.locator("[data-cs-gen-detail-values]").innerText()).toContain("nova");
        expect(await detail.locator("[data-cs-gen-detail-rerun]").count()).toBe(0);
        await detail.locator("[data-cs-gen-detail-adopt-all]").click();
        await detail.locator('[data-cs-gen-output-review="adopted"]').waitFor(step);

        // Image: a prompt is enough.
        await imageButton.click();
        const imageBody = page.locator("[data-cs-gen-image-dialog]");
        await imageBody.waitFor(step);
        const imageSubmit = page.locator("[data-cs-gen-image-submit]");
        expect(await imageSubmit.isDisabled()).toBe(true);
        await page.locator("[data-cs-gen-image-prompt]").fill("a lighthouse at dusk");
        await expect.poll(() => imageSubmit.isDisabled(), step).toBe(false);
        await imageSubmit.click();
        await imageBody.waitFor({ state: "detached", ...step });
        await expect
          .poll(
            () => images.paths.filter((path) => path.endsWith("/images/generations")).length,
            step,
          )
          .toBe(1);

        const imageDetail = root.locator('[data-cs-gen-detail-batch-kind="image"]');
        await imageDetail.waitFor(step);
        await imageDetail.locator("[data-cs-gen-output] img").first().waitFor(step);
        expect(await root.locator('[data-cs-gen-batch-kind="image"]').count()).toBeGreaterThan(0);
        expect(await imageDetail.locator("audio").count()).toBe(0);

        // Both kinds stay in the list.
        expect(await root.locator("[data-cs-gen-item]").count()).toBe(2);

        // The manage tab offers the two switches; turning speech on writes its setting.
        await page.locator('[data-cs-view-tab="cs-manage"]').click();
        const manage = page.locator(`[data-cs-manage="${projectId}"]`);
        await manage.waitFor(step);
        const speechToggle = manage.locator('[data-cs-manage-setting="speech"] [role="switch"]');
        const imageToggle = manage.locator('[data-cs-manage-setting="image"] [role="switch"]');
        await speechToggle.waitFor(step);
        await imageToggle.waitFor(step);
        expect(await speechToggle.getAttribute("aria-checked")).toBe("false");
        await speechToggle.click();
        await expect.poll(() => agentRun(page, projectId, "speech"), step).toBe(true);
        await expect.poll(() => speechToggle.getAttribute("aria-checked"), step).toBe("true");
        expect(await imageToggle.getAttribute("aria-checked")).toBe("false");

        expect(session.issues).toEqual([]);
      } finally {
        await session.close();
      }
    } finally {
      await dsh.stop();
    }
  } finally {
    await tts.close();
    await images.close();
  }
}, 180_000);

test("without the servers there is no request button and no switch", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId } = await openGallery(page, "No providers");
      await page.locator('[data-cs-view-tab="cs-generation"]').click();
      const root = page.locator(`[data-cs-generation="${projectId}"]`);
      await root.waitFor(step);
      await root.locator("[data-cs-gen-filter]").first().waitFor(step);
      expect(await root.locator("[data-cs-gen-open]").count()).toBe(0);

      await page.locator('[data-cs-view-tab="cs-manage"]').click();
      const manage = page.locator(`[data-cs-manage="${projectId}"]`);
      await manage.waitFor(step);
      await manage.locator('[data-cs-manage-setting="gen"]').waitFor(step);
      expect(await manage.locator('[data-cs-manage-setting="speech"]').count()).toBe(0);
      expect(await manage.locator('[data-cs-manage-setting="image"]').count()).toBe(0);

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
}, 120_000);
