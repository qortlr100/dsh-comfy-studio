// The settings screen's section for the ComfyUI servers (@cs/ui-settings, stage 3-5) on a real
// dsh: opened the way a user opens dsh's settings, against a fake ComfyUI server. The list, the
// form (draft test, save, the origin rule for a stored key, the name clash), the connection test
// of a stored server, the model files and the delete confirm; a typed key appears nowhere in the
// page or in what the list route answers. In both color schemes: the form offers only the kinds a
// graph runs on (stage 4-3), and a RunPod server stays listed, marked as no place to run.

import { afterEach, expect, test } from "vitest";
import type { Locator, Page } from "playwright-core";
import { SERVER_ROUTES } from "../../packages/comfy-servers/src/types.ts";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { FAKE_DEVICE, FAKE_MODELS, FAKE_VERSION, startFakeComfy } from "./comfy-fake.ts";
import { removeTempFiles } from "./chat-rig.ts";

afterEach(removeTempFiles);

const STEP_TIMEOUT_MS = 10_000;
const KEY = "cs-test-settings-key-0123456789";

/**
 * Open dsh's settings the way a user does and select our section.
 * @param page - a logged-in page on the home screen.
 * @param withProject - open a project first (the settings must work either way).
 * @returns the section's root.
 */
async function openSection(page: Page, withProject = false): Promise<Locator> {
  if (withProject) {
    await page.locator("[data-cs-new-project]").click({ timeout: STEP_TIMEOUT_MS });
    await page.locator("[data-cs-project-frame]").waitFor({ timeout: STEP_TIMEOUT_MS });
  }
  await page.locator('button[aria-label="Account menu"]').click({ timeout: STEP_TIMEOUT_MS });
  await page.getByRole("menuitem", { name: "Settings" }).click({ timeout: STEP_TIMEOUT_MS });
  const panel = page.locator('[role="dialog"][data-shortcut-modal="settings"]');
  await panel.waitFor({ timeout: STEP_TIMEOUT_MS });
  const nav = panel.locator("nav button", { hasText: "ComfyUI 서버" });
  await nav.click({ timeout: STEP_TIMEOUT_MS });
  expect(await nav.getAttribute("aria-current")).toBe("true");
  const section = panel.locator("[data-cs-servers-section]");
  await section.waitFor({ timeout: STEP_TIMEOUT_MS });
  return section;
}

/** The three screens never show together: only the named one is in the section. */
async function expectScreen(section: Locator, screen: "list" | "form" | "models"): Promise<void> {
  await section.locator(`[data-cs-servers="${screen}"]`).waitFor({ timeout: STEP_TIMEOUT_MS });
  expect(await section.locator("[data-cs-servers]").count()).toBe(1);
}

/** A server row of the list, by name. */
function rowOf(section: Locator, name: string): Locator {
  return section.locator(`[data-cs-server][data-cs-server-name="${name}"]`);
}

test("the section lists, adds, tests, edits and deletes servers", async () => {
  const comfy = await startFakeComfy();
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const section = await openSection(page);
      const url = comfy.url.replace(/\/$/, "");
      const otherOrigin = url.replace("127.0.0.1", "localhost");

      // Nothing registered: the empty state says what a server is for.
      await expectScreen(section, "list");
      await section.locator("[data-cs-servers-empty]").waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await section.locator("[data-cs-servers-empty]").innerText()).toContain("서버는");

      // Add a local server. Typing the name and the address; the draft test answers before saving.
      await section.locator("[data-cs-servers-add]").click();
      await expectScreen(section, "form");
      const form = section.locator("[data-cs-server-form]");
      expect(await form.getAttribute("data-cs-server-form")).toBe("new");
      await form.locator("#cs-server-name").fill("Desk GPU");
      await form.locator("#cs-server-url").fill(comfy.url);
      await form.locator('[data-cs-server-form-action="test"]').click();
      const draftTest = form.locator('[data-cs-server-draft-test="ok"]');
      await draftTest.waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await draftTest.innerText()).toContain(FAKE_VERSION);
      expect(await draftTest.innerText()).toContain(FAKE_DEVICE);
      // The secret field never shows a value and reads like a password input.
      const secretInput = form.locator("#cs-server-secret-key");
      expect(await secretInput.getAttribute("type")).toBe("password");
      expect(await secretInput.getAttribute("autocomplete")).toBe("new-password");
      await form.locator('[data-cs-server-form-action="save"]').click();

      // Back in the list with the new server: its kind, address and "no key".
      await expectScreen(section, "list");
      const desk = rowOf(section, "Desk GPU");
      await desk.waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await desk.getAttribute("data-cs-server-kind")).toBe("local");
      expect(await desk.locator("[data-cs-server-url]").innerText()).toBe(url);
      expect(await desk.locator("[data-cs-server-secrets]").innerText()).toBe("키 없음");
      const id = (await desk.getAttribute("data-cs-server")) ?? "";
      expect(id).toMatch(/^[a-z0-9]{10}$/);

      // Test the stored server from the list.
      await desk.locator('[data-cs-server-action="test"]').click();
      const listTest = desk.locator('[data-cs-server-test-result="ok"]');
      await listTest.waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await listTest.innerText()).toContain(FAKE_VERSION);

      // A slow server: the test of the list is still out when the user fixes the server and
      // saves. The save drops the running test, a new test can start at once, and the old
      // answer (it lands later) does not replace the new one.
      comfy.hold = true;
      await desk.locator('[data-cs-server-action="test"]').click();
      await desk
        .locator('[data-cs-server-test-result="running"]')
        .waitFor({ timeout: STEP_TIMEOUT_MS });
      await desk.locator('[data-cs-server-action="edit"]').click();
      await expectScreen(section, "form");
      await form.locator('[data-cs-server-form-action="save"]').click();
      await expectScreen(section, "list");
      expect(await desk.locator("[data-cs-server-test-result]").count()).toBe(0);
      await desk.locator('[data-cs-server-action="test"]').click();
      await desk
        .locator('[data-cs-server-test-result="running"]')
        .waitFor({ timeout: STEP_TIMEOUT_MS });
      comfy.release();
      await listTest.waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await desk.locator('[data-cs-server-action="test"]').isEnabled()).toBe(true);

      // A draft test of a slow server holds nothing but its own form: cancel works at once, and
      // the list's actions are not locked afterwards.
      comfy.hold = true;
      await desk.locator('[data-cs-server-action="edit"]').click();
      await expectScreen(section, "form");
      await form.locator('[data-cs-server-form-action="test"]').click();
      await form.locator('[data-cs-server-draft-test="running"]').waitFor({
        timeout: STEP_TIMEOUT_MS,
      });
      expect(await form.locator('[data-cs-server-form-action="cancel"]').isEnabled()).toBe(true);
      expect(await form.locator('[data-cs-server-form-action="save"]').isDisabled()).toBe(true);
      await form.locator('[data-cs-server-form-action="cancel"]').click();
      await expectScreen(section, "list");
      expect(await desk.locator('[data-cs-server-action="edit"]').isEnabled()).toBe(true);
      expect(await desk.locator('[data-cs-server-action="remove"]').isEnabled()).toBe(true);
      comfy.release();

      // Its models: checkpoints first, then another folder; the filter narrows the files.
      await desk.locator('[data-cs-server-action="models"]').click();
      await expectScreen(section, "models");
      const files = section.locator("[data-cs-models-file]");
      // A row of a folder with families also shows the family line (7-4): read the name alone.
      const names = section.locator("[data-cs-models-file-name]");
      await files.first().waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await names.allInnerTexts()).toEqual([...(FAKE_MODELS["checkpoints"] ?? [])]);
      await section.locator("[data-cs-models-folder]").click();
      await page.getByRole("menuitem", { name: "loras" }).click({ timeout: STEP_TIMEOUT_MS });
      await expect
        .poll(() => names.allInnerTexts(), { timeout: STEP_TIMEOUT_MS })
        .toEqual([...(FAKE_MODELS["loras"] ?? [])]);
      expect(await section.locator("[data-cs-models-count]").innerText()).toBe("파일 2개");
      await section.locator("[data-cs-models-filter]").fill("cs-test-b");
      await expect.poll(() => files.count(), { timeout: STEP_TIMEOUT_MS }).toBe(1);
      expect(await section.locator("[data-cs-models-count]").innerText()).toBe("파일 1 / 2개");
      await section.locator("[data-cs-models-back]").click();
      await expectScreen(section, "list");

      // Edit: type a key and save; the list says it is set.
      await desk.locator('[data-cs-server-action="edit"]').click();
      await expectScreen(section, "form");
      expect(await form.getAttribute("data-cs-server-form")).toBe(id);
      expect(await form.locator("#cs-server-name").inputValue()).toBe("Desk GPU");
      expect(await secretInput.inputValue()).toBe("");
      await secretInput.fill(KEY);
      await form.locator('[data-cs-server-form-action="save"]').click();
      await expectScreen(section, "list");
      await expect
        .poll(() => desk.locator("[data-cs-server-secrets]").innerText(), {
          timeout: STEP_TIMEOUT_MS,
        })
        .toBe("키 설정됨");
      // The test result of the list went with the save.
      expect(await desk.locator("[data-cs-server-test-result]").count()).toBe(0);

      // The typed key is nowhere in the page, nor in what the list route answers.
      expect(await page.evaluate("document.documentElement.outerHTML")).not.toContain(KEY);
      const answer = await page.evaluate<string>(
        `fetch(${JSON.stringify(SERVER_ROUTES.list)}, { cache: "no-store" }).then((r) => r.text())`,
      );
      expect(answer).not.toContain(KEY);
      expect(JSON.parse(answer)).toMatchObject({ servers: [{ secrets: { key: true } }] });

      // Edit again: the stored key is shown as set; a change of the origin says it will not be used.
      await desk.locator('[data-cs-server-action="edit"]').click();
      await expectScreen(section, "form");
      const note = form.locator('[data-cs-server-secret-note="key"]');
      expect(await note.innerText()).toContain("저장된 키를 그대로 씁니다");
      await form.locator("#cs-server-url").fill(otherOrigin);
      await expect
        .poll(() => note.innerText(), { timeout: STEP_TIMEOUT_MS })
        .toContain("쓰지 않습니다");
      await form.locator('[data-cs-server-form-action="save"]').click();
      await expectScreen(section, "list");
      await expect
        .poll(() => desk.locator("[data-cs-server-secrets]").innerText(), {
          timeout: STEP_TIMEOUT_MS,
        })
        .toBe("키 없음");
      expect(await desk.locator("[data-cs-server-url]").innerText()).toBe(otherOrigin);

      // A second server with the same name (without case): the client check says it at the name field.
      await section.locator("[data-cs-servers-add]").click();
      await expectScreen(section, "form");
      await form.locator("#cs-server-name").fill("desk gpu");
      await form.locator("#cs-server-url").fill(url);
      const nameError = form.locator('[data-cs-server-field-error="name"]');
      await nameError.waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await nameError.innerText()).toBe("같은 이름의 서버가 이미 있습니다.");
      await form.locator('[data-cs-server-form-action="save"]').click();
      expect(await section.locator('[data-cs-servers="form"]').count()).toBe(1);

      // A name the page does not know is taken meanwhile: the registry refuses the save with
      // name_taken, and the form keeps what was typed and says it in Korean at the name field.
      await form.locator("#cs-server-name").fill("Spare");
      await expect.poll(() => nameError.count()).toBe(0);
      const made = await page.evaluate<number>(
        `fetch(${JSON.stringify(SERVER_ROUTES.save)}, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ draft: { name: "Spare", kind: "local", base_url: ${JSON.stringify(url)} } }) }).then((r) => r.status)`,
      );
      expect(made).toBe(200);
      await form.locator('[data-cs-server-form-action="save"]').click();
      await nameError.waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await nameError.innerText()).toBe("같은 이름의 서버가 이미 있습니다.");
      expect(await form.locator("#cs-server-name").inputValue()).toBe("Spare");
      expect(await form.locator("#cs-server-url").inputValue()).toBe(url);
      await form.locator('[data-cs-server-form-action="cancel"]').click();
      await expectScreen(section, "list");
      // The refusal made the list read again: both servers are there.
      await expect.poll(() => section.locator("[data-cs-server]").count()).toBe(2);

      // Delete behind the confirm dialog: it names the server and says the keys go too.
      await desk.locator('[data-cs-server-action="remove"]').click();
      const dialog = page.getByRole("dialog").filter({ hasText: "서버를 지울까요?" });
      await dialog.waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await dialog.innerText()).toContain("Desk GPU");
      expect(await dialog.innerText()).toContain("저장된 키도 함께 지워집니다");
      await dialog.locator("[data-cs-confirm-accept]").click();
      await expect.poll(() => section.locator("[data-cs-server]").count()).toBe(1);
      await rowOf(section, "Spare").locator('[data-cs-server-action="remove"]').click();
      await dialog.waitFor({ timeout: STEP_TIMEOUT_MS });
      await dialog.locator("[data-cs-confirm-accept]").click();
      await section.locator("[data-cs-servers-empty]").waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await section.locator("[data-cs-server]").count()).toBe(0);

      // Only the refusal the test provoked was logged.
      expect(session.issues).toHaveLength(1);
      expect(session.issues[0]).toContain(`(${SERVER_ROUTES.save})`);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
    await comfy.close();
  }
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the section renders in the ${colorScheme} scheme`, async () => {
    const dsh = await launchDsh();
    try {
      const session = await openPage(dsh.url, { colorScheme });
      try {
        const { page } = session;
        // A RunPod server registered before 4-3, next to a local one: RunPod is no place to run.
        for (const draft of [
          { name: "Desk GPU", kind: "local", base_url: "http://127.0.0.1:9" },
          {
            name: "Old RunPod",
            kind: "runpod",
            base_url: "https://api.runpod.ai/v2/cs-test-endpoint",
            volume: {
              endpoint: "https://s3api-eu-ro-1.runpod.io",
              region: "EU-RO-1",
              bucket: "cs-test-volume",
            },
            secrets: {
              key: "cs-test-runpod-key",
              volume_access_key: "cs-test-access",
              volume_secret_key: "cs-test-secret",
            },
          },
        ]) {
          const status = await page.evaluate<number>(
            `fetch(${JSON.stringify(SERVER_ROUTES.save)}, { method: "POST", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify({ draft }))} }).then((r) => r.status)`,
          );
          expect(status).toBe(200);
        }
        const section = await openSection(page, colorScheme === "dark");
        await expectScreen(section, "list");

        const desk = rowOf(section, "Desk GPU");
        const runpod = rowOf(section, "Old RunPod");
        await runpod.waitFor({ timeout: STEP_TIMEOUT_MS });
        expect(await desk.getAttribute("data-cs-server-runnable")).toBe("yes");
        expect(await desk.locator("[data-cs-server-not-runnable]").count()).toBe(0);
        expect(await runpod.getAttribute("data-cs-server-runnable")).toBe("no");
        expect(await runpod.innerText()).toContain("실행 자리 아님");
        expect(await runpod.locator("[data-cs-server-not-runnable]").innerText()).toContain(
          "워크플로를 실행하지 않습니다",
        );

        // A new server can only be of a kind a graph runs on.
        const kindOptions = async (): Promise<string[]> => {
          await section.locator("#cs-server-kind").click();
          const menu = page.locator('[role="menu"]');
          await menu.waitFor({ timeout: STEP_TIMEOUT_MS });
          const texts = await menu.locator('[role="menuitem"]').allInnerTexts();
          await page.keyboard.press("Escape");
          await menu.waitFor({ state: "detached", timeout: STEP_TIMEOUT_MS });
          return texts.map((text) => text.trim());
        };
        await section.locator("[data-cs-servers-add]").click();
        await expectScreen(section, "form");
        expect(await kindOptions()).toEqual(["로컬", "Comfy Cloud", "Modal"]);
        await section.locator('[data-cs-server-form-action="cancel"]').click();
        await expectScreen(section, "list");
        // The RunPod server's own form still shows its kind.
        await runpod.locator('[data-cs-server-action="edit"]').click();
        await expectScreen(section, "form");
        expect(await section.locator("#cs-server-kind").innerText()).toContain("RunPod");
        expect(await kindOptions()).toEqual(["로컬", "Comfy Cloud", "Modal", "RunPod"]);
        await section.locator('[data-cs-server-form-action="cancel"]').click();
        await expectScreen(section, "list");

        const title = section.locator("h3");
        expect(await title.innerText()).toBe("ComfyUI 서버");
        // The heading takes dsh's text colour: opaque, and not the page's own background.
        const colors = String(
          await title.evaluate(
            "(element) => getComputedStyle(element).color + '|' + getComputedStyle(document.body).backgroundColor",
          ),
        );
        const [text, background] = colors.split("|");
        expect(text).not.toBe(background);
        expect(text).not.toMatch(/rgba\(.*, 0\)$/);
        expect(session.issues).toEqual([]);
      } finally {
        await session.close();
      }
    } finally {
      await dsh.stop();
    }
  });
}
