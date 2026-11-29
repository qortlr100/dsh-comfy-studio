// The choice and action parts (Select, IconButton, ConfirmDialog) operated in a real dsh:
// mouse and keyboard picks, search, the tooltip, both dialogs, a Select inside a modal, and the
// dark theme. Spec: docs/archive/PLAN_3-1.md "시험".

import { expect, test } from "vitest";
import type { Locator, Page } from "playwright-core";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import {
  KIT_STEP_TIMEOUT_MS,
  SHOWCASE_PATCH,
  kitSection,
  openShowcase,
  setScheme,
} from "./kit-rig.ts";

// dsh internals the parts stand on: the menu card and its rows, the modal, the tooltip. Re-check
// these roles on a dsh upgrade (docs/DSH.md "버전 올리기").
const DSH = {
  menu: '[role="menu"]',
  row: '[role="menuitem"]',
  dialog: '[role="dialog"]',
  tooltip: '[role="tooltip"]',
};

const step = { timeout: KIT_STEP_TIMEOUT_MS };

function valueOf(root: Locator, name: string): Locator {
  return root.locator(`[data-cs-kit-value="${name}"]`);
}

/** The value of an attribute on the focused element, or null when it has none. */
function focused(page: Page, attribute: string): Promise<string | null> {
  return page.evaluate<string | null>(
    `document.activeElement ? document.activeElement.getAttribute(${JSON.stringify(attribute)}) : null`,
  );
}

async function menuOf(page: Page): Promise<Locator> {
  const menu = page.locator(DSH.menu);
  await menu.waitFor(step);
  return menu;
}

test("Select, IconButton and ConfirmDialog work with mouse and keyboard", async () => {
  const dsh = await launchDsh({ patches: [SHOWCASE_PATCH] });
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const root = await openShowcase(page);

      // --- Select, short list: open by click, pick with the mouse.
      const selectSection = await kitSection(root, "select");
      const short = selectSection.locator('[data-cs-select="short"]');
      expect(await short.getAttribute("aria-haspopup")).toBe("listbox");
      expect(await short.getAttribute("aria-expanded")).toBe("false");
      await short.click();
      expect(await short.getAttribute("aria-expanded")).toBe("true");
      const shortMenu = await menuOf(page);
      // A short list has no search box.
      expect(await shortMenu.locator("[data-cs-select-search]").count()).toBe(0);
      await shortMenu.locator(DSH.row, { hasText: "DPM++ 2M" }).click();
      await expect.poll(() => valueOf(root, "select-short").textContent(), step).toBe("dpmpp_2m");
      expect(await short.textContent()).toContain("DPM++ 2M");
      await page.locator(DSH.menu).waitFor({ state: "detached", ...step });
      // Closing returns the focus to the trigger.
      await expect.poll(() => focused(page, "data-cs-select"), step).toBe("short");

      // --- Select, long list: search, no match, keyboard pick.
      const long = selectSection.locator('[data-cs-select="long"]');
      await long.click();
      const longMenu = await menuOf(page);
      const search = longMenu.locator("[data-cs-select-search]");
      await search.waitFor(step);
      await expect.poll(() => focused(page, "data-cs-select-search"), step).toBe("");
      // Group heads are drawn.
      expect(await longMenu.getByText("Flux", { exact: false }).count()).toBeGreaterThan(0);
      await search.fill("zzzz");
      await longMenu.locator("[data-cs-select-empty]").waitFor(step);
      expect(await longMenu.locator(DSH.row).count()).toBe(0);
      // Escape closes it and the focus returns to the trigger.
      await page.keyboard.press("Escape");
      await page.locator(DSH.menu).waitFor({ state: "detached", ...step });
      await expect.poll(() => focused(page, "data-cs-select"), step).toBe("long");
      expect(await valueOf(root, "select-long").textContent()).toBe("none");

      // Search is by label and value, ignoring case; arrows walk the rows and Enter picks.
      await long.click();
      const reopened = await menuOf(page);
      // The query starts empty again.
      expect(await reopened.locator("[data-cs-select-search]").inputValue()).toBe("");
      await reopened.locator("[data-cs-select-search]").fill("FLUX");
      await expect.poll(() => reopened.locator(DSH.row).count(), step).toBe(4);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect
        .poll(() => valueOf(root, "select-long").textContent(), step)
        .toBe("flux_schnell");
      await page.locator(DSH.menu).waitFor({ state: "detached", ...step });

      // Enter in the search box picks the first match.
      await long.click();
      const third = await menuOf(page);
      await third.locator("[data-cs-select-search]").fill("chroma");
      await page.keyboard.press("Enter");
      await expect.poll(() => valueOf(root, "select-long").textContent(), step).toBe("chroma");

      // The disabled select does not open, and a disabled option is not picked.
      const disabled = selectSection.locator('[data-cs-select="disabled"]');
      expect(await disabled.isDisabled()).toBe(true);
      await selectSection.locator('[data-cs-select="short"]').click();
      const again = await menuOf(page);
      const heun = again.locator(DSH.row, { hasText: "Heun" });
      expect(await heun.isDisabled()).toBe(true);
      await page.keyboard.press("Escape");
      await page.locator(DSH.menu).waitFor({ state: "detached", ...step });
      expect(await valueOf(root, "select-short").textContent()).toBe("dpmpp_2m");

      // --- IconButton: a toggle, and a tooltip with its name.
      const iconSection = await kitSection(root, "icon-button");
      const pressed = iconSection.locator('[data-cs-icon-button="pressed"]');
      expect(await pressed.getAttribute("aria-pressed")).toBe("false");
      expect(await pressed.getAttribute("aria-label")).toBe("고정하기");
      await pressed.click();
      await expect.poll(() => pressed.getAttribute("aria-pressed"), step).toBe("true");
      expect(await valueOf(root, "icon-button-pressed").textContent()).toBe("true");
      await pressed.click();
      await expect.poll(() => pressed.getAttribute("aria-pressed"), step).toBe("false");
      expect(await valueOf(root, "icon-button-pressed").textContent()).toBe("false");
      await page.mouse.move(0, 0);
      await iconSection.locator('[data-cs-icon-button="ghost"]').hover();
      await page.locator(DSH.tooltip, { hasText: "기본" }).waitFor(step);
      expect(await iconSection.locator('[data-cs-icon-button="disabled"]').isDisabled()).toBe(true);

      // --- ConfirmDialog: cancel one, confirm the other.
      const confirmSection = await kitSection(root, "confirm-dialog");
      expect(await valueOf(root, "confirm-outcome").textContent()).toBe("none");
      await confirmSection.locator('[data-cs-confirm-open="normal"]').click();
      const dialog = page.locator(DSH.dialog);
      await dialog.waitFor(step);
      // A normal dialog puts the first focus on the confirm button.
      await expect.poll(() => focused(page, "data-cs-confirm-accept"), step).toBe("");

      // A Select inside the modal opens above it and picks.
      const inModal = dialog.locator('[data-cs-select="in-modal"]');
      await inModal.click();
      const modalMenu = await menuOf(page);
      await modalMenu.locator(DSH.row, { hasText: "Flux" }).click();
      await expect.poll(() => valueOf(root, "select-in-modal").textContent(), step).toBe("flux");
      await page.locator(DSH.menu).waitFor({ state: "detached", ...step });
      // The dialog is still open after the menu closes.
      expect(await dialog.count()).toBe(1);

      // Cancel with the button.
      await dialog.locator("[data-cs-confirm-cancel]").click();
      await expect
        .poll(() => valueOf(root, "confirm-outcome").textContent(), step)
        .toBe("cancelled");
      await dialog.waitFor({ state: "detached", ...step });

      // The dark theme: the same pick works.
      await setScheme(page, "dark");
      const darkSection = await kitSection(root, "select");
      await darkSection.locator('[data-cs-select="short"]').click();
      const darkMenu = await menuOf(page);
      await darkMenu.locator(DSH.row, { hasText: "Euler" }).click();
      await expect.poll(() => valueOf(root, "select-short").textContent(), step).toBe("euler");
      await setScheme(page, "light");

      // The dangerous dialog: the cancel button has the first focus; confirming reports it.
      const confirmAgain = await kitSection(root, "confirm-dialog");
      await confirmAgain.locator('[data-cs-confirm-open="danger"]').click();
      await dialog.waitFor(step);
      await expect.poll(() => focused(page, "data-cs-confirm-cancel"), step).toBe("");
      // Escape cancels it.
      await page.keyboard.press("Escape");
      await expect
        .poll(() => valueOf(root, "confirm-outcome").textContent(), step)
        .toBe("cancelled");
      await dialog.waitFor({ state: "detached", ...step });
      await confirmAgain.locator('[data-cs-confirm-open="danger"]').click();
      await dialog.waitFor(step);
      await dialog.locator("[data-cs-confirm-accept]").click();
      await expect
        .poll(() => valueOf(root, "confirm-outcome").textContent(), step)
        .toBe("confirmed");
      await dialog.waitFor({ state: "detached", ...step });

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
