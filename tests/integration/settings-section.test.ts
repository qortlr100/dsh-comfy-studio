// Groundwork for the settings screen (3-5): a plugin of ours can add a section to dsh's settings
// panel. The showcase registers one (`settings.section`, id `cs-kit-showcase-settings`) that draws
// dsh's settings primitives with local state; this opens the panel the way a user does and uses it.

import { afterEach, expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { removeTempFiles } from "./chat-rig.ts";
import { KIT_STEP_TIMEOUT_MS, SHOWCASE_PATCH } from "./kit-rig.ts";

afterEach(removeTempFiles);

test("our section shows in dsh's settings panel and its form reacts to typing", async () => {
  const dsh = await launchDsh({ patches: [SHOWCASE_PATCH] });
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      // The sidebar foot is dsh's account launcher (its own settings trigger is replaced): a menu
      // button whose "Settings" item opens the panel.
      await page
        .locator('button[aria-label="Account menu"]')
        .click({ timeout: KIT_STEP_TIMEOUT_MS });
      await page
        .getByRole("menuitem", { name: "Settings" })
        .click({ timeout: KIT_STEP_TIMEOUT_MS });
      const panel = page.locator('[role="dialog"][data-shortcut-modal="settings"]');
      await panel.waitFor({ timeout: KIT_STEP_TIMEOUT_MS });

      // The navigation lists the section by its label; selecting it draws its body.
      const nav = panel.locator("nav button", { hasText: "부품 견본" });
      await nav.click({ timeout: KIT_STEP_TIMEOUT_MS });
      expect(await nav.getAttribute("aria-current")).toBe("true");
      const body = panel.locator("[data-cs-kit-settings]");
      await body.waitFor({ timeout: KIT_STEP_TIMEOUT_MS });

      const value = body.locator("#cs-kit-settings-value");
      const secret = body.locator("#cs-kit-settings-secret");
      const save = body.getByRole("button", { name: "저장" });
      await value.waitFor({ timeout: KIT_STEP_TIMEOUT_MS });
      await secret.waitFor({ timeout: KIT_STEP_TIMEOUT_MS });
      expect(await secret.getAttribute("type")).toBe("password");
      expect(await save.isDisabled()).toBe(true);
      await body.getByText("설정 안 됨").waitFor({ timeout: KIT_STEP_TIMEOUT_MS });

      // Typing makes the form dirty; the draft discard puts it back.
      await value.fill("서버 하나");
      expect(await save.isDisabled()).toBe(false);
      await body.locator("[data-cs-kit-settings-discard]").click();
      expect(await value.inputValue()).toBe("");
      expect(await save.isDisabled()).toBe(true);

      // A secret draft saves to the local state only: the field reads "configured" and blank.
      await secret.fill("cs-test-secret-0123456789");
      expect(await save.isDisabled()).toBe(false);
      await save.click();
      await body.getByText("설정됨").waitFor({ timeout: KIT_STEP_TIMEOUT_MS });
      expect(await secret.inputValue()).toBe("");
      expect(await save.isDisabled()).toBe(true);

      // `close` closes the whole panel.
      await body.locator("[data-cs-kit-settings-close]").click();
      await panel.waitFor({ state: "detached", timeout: KIT_STEP_TIMEOUT_MS });

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
