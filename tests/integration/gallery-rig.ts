// What the gallery's tests share: opening a project's gallery, putting assets in the library from
// outside the view, running operations through the view API, and a tiny pair of PNG files with
// different bytes.

import type { Locator, Page } from "playwright-core";

/** How long one step of a gallery test may take. */
export const GALLERY_STEP_TIMEOUT_MS = 10_000;

/** A window wide enough for the gallery's three columns while the chat panel is open. */
export const GALLERY_WIDE_VIEWPORT = { width: 2400, height: 1000 };

/** A 1x1 red PNG, base64. */
export const PNG_RED_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

/** A 1x1 blue PNG, base64; the bytes differ from the red one, so the content hash does too. */
export const PNG_BLUE_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/4wD5mwAAAABJRU5ErkJggg==";

/**
 * Make a project through the view API, open it from the sidebar, and bring its gallery to the screen.
 * @param page - a logged-in page.
 * @param projectName - the project's title.
 * @returns the project id and the gallery root.
 */
export async function openGallery(
  page: Page,
  projectName: string,
): Promise<{ projectId: string; root: Locator }> {
  // With the chat panel open the center is less than half of what the sidebar leaves, and the
  // gallery folds its columns by its own width. A window this wide shows all three columns; a
  // test of the folded layout sets its own size afterwards (gallery-narrow.test.ts).
  await page.setViewportSize(GALLERY_WIDE_VIEWPORT);
  const projectId = await page.evaluate<string>(
    `fetch("/api/cs/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: ${JSON.stringify(JSON.stringify({ title: projectName }))},
    }).then((response) => response.json()).then((project) => project.id)`,
  );
  const row = page.locator(`[data-cs-project="${projectId}"]`);
  await row.waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
  await row.locator("[data-cs-project-open]").click();
  await page
    .locator(`[data-cs-project-frame="${projectId}"]`)
    .waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
  // With one registered view the frame draws no tabs.
  const tab = page.locator('[data-cs-view-tab="cs-gallery"]');
  if ((await tab.count()) > 0 && (await tab.getAttribute("aria-selected")) !== "true") {
    await tab.click();
  }
  const root = page.locator(`[data-cs-gallery="${projectId}"]`);
  await root.waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
  await page.locator("[data-cs-chat]:visible").waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
  return { projectId, root };
}

/**
 * Upload a file the way a page does, from outside the gallery view.
 * @param page - a logged-in page.
 * @param projectId - the project.
 * @param name - the file name.
 * @param base64 - the bytes.
 * @param mime - the media type; default `image/png`.
 * @returns the asset id.
 */
export async function uploadAsset(
  page: Page,
  projectId: string,
  name: string,
  base64: string,
  mime = "image/png",
): Promise<string> {
  const query = `project=${encodeURIComponent(projectId)}&name=${encodeURIComponent(name)}&mime=${encodeURIComponent(mime)}`;
  const answer = await page.evaluate<{ status: number; asset: string }>(
    `fetch("/api/cs/asset/upload?${query}", {
      method: "POST",
      body: Uint8Array.from(atob(${JSON.stringify(base64)}), (c) => c.charCodeAt(0)),
    }).then(async (response) => ({ status: response.status, asset: (await response.json()).asset }))`,
  );
  if (answer.status !== 200) throw new Error(`Uploading ${name} answered ${answer.status}.`);
  return answer.asset;
}

/**
 * Run an operation as the user, the way the view API does.
 * @param page - a logged-in page.
 * @param projectId - the project.
 * @param operation - the operation's name, such as `asset.review`.
 * @param params - its params.
 * @param inputs - its inputs, each a role and a reference.
 * @returns the record's id.
 */
export async function runOperation(
  page: Page,
  projectId: string,
  operation: string,
  params: Record<string, unknown>,
  inputs: { role: string; ref: unknown }[] = [],
): Promise<{ id: string }> {
  const body = JSON.stringify({ project: projectId, operation, params, inputs, surface: "view" });
  const answer = await page.evaluate<{ status: number; body: { id: string } }>(
    `fetch("/api/cs/operation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: ${JSON.stringify(body)},
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
  if (answer.status !== 200) {
    throw new Error(
      `Running ${operation} answered ${answer.status}: ${JSON.stringify(answer.body)}`,
    );
  }
  return answer.body;
}

/**
 * @param root - the gallery root.
 * @param assetId - an asset id.
 * @returns the asset's tile cell.
 */
export function tile(root: Locator, assetId: string): Locator {
  return root.locator(`[data-cs-asset="${assetId}"]`);
}
