// What the showcase tests share: the patch that adds @cs/ui-kit-showcase to a dsh, and the way
// to its page. The showcase is not a row of the bundle (docs/DESIGN.md "견본").

import { fileURLToPath } from "node:url";
import type { Locator, Page } from "playwright-core";

/**
 * The patch that loads the showcase plugin: pass it to `launchDsh({ patches })`. It is the file
 * a developer passes to `pnpm dsh:start --patch`, so the tests cover what they run.
 */
export const SHOWCASE_PATCH = fileURLToPath(
  new URL("../../packages/ui-kit-showcase/showcase.patch.yml", import.meta.url),
);

/** How long one step of a showcase test may take. */
export const KIT_STEP_TIMEOUT_MS = 10_000;

/**
 * Make a project and bring the showcase view to the screen.
 * @param page - a logged-in page on the home screen.
 * @returns the showcase root.
 */
export async function openShowcase(page: Page): Promise<Locator> {
  await page.locator("[data-cs-new-project]").click();
  await page.locator("[data-cs-project-frame]").waitFor({ timeout: KIT_STEP_TIMEOUT_MS });
  // With one registered view the frame draws no tabs; with more, the showcase has its own tab.
  const tab = page.locator('[data-cs-view-tab="cs-kit-showcase"]');
  if ((await tab.count()) > 0) await tab.click();
  const root = page.locator("[data-cs-kit-showcase]");
  await root.waitFor({ timeout: KIT_STEP_TIMEOUT_MS });
  return root;
}

/**
 * One section of the showcase.
 * @param root - the showcase root, from `openShowcase`.
 * @param name - the section's `data-cs-kit-section` value, such as `select`.
 * @returns the section, scrolled into view.
 */
export async function kitSection(root: Locator, name: string): Promise<Locator> {
  const section = root.locator(`[data-cs-kit-section="${name}"]`);
  await section.scrollIntoViewIfNeeded({ timeout: KIT_STEP_TIMEOUT_MS });
  return section;
}

/**
 * Put dsh on its light or dark theme, the way the user's setting does, and wait for it.
 * @param page - the page.
 * @param scheme - the scheme to end on.
 */
export async function setScheme(page: Page, scheme: "light" | "dark"): Promise<void> {
  await page.locator(`[data-cs-kit-showcase] [data-cs-kit-scheme="${scheme}"]`).click();
  await page.waitForFunction(
    `document.body.hasAttribute("data-ds-dark-theme") === ${String(scheme === "dark")}`,
    undefined,
    { timeout: KIT_STEP_TIMEOUT_MS },
  );
}
