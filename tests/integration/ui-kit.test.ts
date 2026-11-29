// The parts showcase (@cs/ui-kit-showcase) in a real dsh: the plugin loads from a patch, its
// view is drawn in the project frame in both themes, and the page raises no console error.
// The parts themselves are exercised by ui-kit-forms, ui-kit-choice and ui-kit-data.
// Spec: docs/archive/PLAN_3-1.md "시험".

import { expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { SHOWCASE_PATCH, kitSection, openShowcase, setScheme } from "./kit-rig.ts";

test("the showcase view loads from a patch and draws in both themes", async () => {
  const dsh = await launchDsh({ patches: [SHOWCASE_PATCH] });
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const root = await openShowcase(page);

      // The kit's styles arrive with the showcase bundle, tagged with the bundle's package.
      const tagged = await page.evaluate<number>(
        `document.querySelectorAll('style[data-plugin="@cs/ui-kit-showcase"]').length`,
      );
      expect(tagged).toBeGreaterThan(0);

      // A part drawn with tokens only follows the theme: the text colour changes with it.
      await kitSection(root, "empty-state");
      const colourOf = (): Promise<string> =>
        page.evaluate<string>(
          `getComputedStyle(document.querySelector('[data-cs-kit-section="empty-state"] p')).color`,
        );
      await setScheme(page, "light");
      const light = await colourOf();
      await setScheme(page, "dark");
      await expect.poll(colourOf).not.toBe(light);

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});

test("without the patch a dsh has no showcase view", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      await page.locator("[data-cs-new-project]").click();
      await page.locator("[data-cs-project-frame]").waitFor({ timeout: 10_000 });
      expect(await page.locator("[data-cs-kit-showcase]").count()).toBe(0);
      expect(await page.locator('[data-cs-view-tab="cs-kit-showcase"]').count()).toBe(0);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
