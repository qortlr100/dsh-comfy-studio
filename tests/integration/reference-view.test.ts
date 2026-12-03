// The reference view (@cs/ui-character, stage 7-4) in a real dsh: the 레퍼런스 tab with its
// sub-tabs 캐릭터 | 장소 | 화풍. In the location sub-tab: make a location, edit profile fields
// and tags (only the changed fields are sent), add reference images under a role, set the
// portrait, rename the role, delete behind the confirm dialog. A shorter pass for styles. The
// chosen sub-tab is in the URL hash (`ref`) and survives a reload; each sub-tab keeps its own
// search; a history row of a location lands on the location sub-tab with the location open.
// Spec: docs/archive/PLAN_7-4.md "③ 레퍼런스 화면". The character sub-tab: character-view.test.ts.

import type { Locator, Page } from "playwright-core";
import { expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import {
  GALLERY_STEP_TIMEOUT_MS,
  PNG_BLUE_BASE64,
  PNG_RED_BASE64,
  openGallery,
  runOperation,
  uploadAsset,
} from "./gallery-rig.ts";

const step = { timeout: GALLERY_STEP_TIMEOUT_MS };

interface Item {
  id: string;
  name: string;
  summary: string;
  portrait: string | null;
  prompt_tags: string[];
  references: { asset: string; role: string; note: string }[];
  [field: string]: unknown;
}

interface Slice {
  items: Record<string, Item>;
  roles: { key: string; label: string }[];
}

interface RefState {
  components: {
    loc: Slice;
    style: Slice;
    proj: { records: { operation: string; params: Record<string, unknown> }[] };
  };
}

/** The project's state as the server holds it. */
function stateOf(page: Page, projectId: string): Promise<RefState> {
  return page.evaluate<RefState>(
    `fetch("/api/cs/state?project=${projectId}").then((response) => response.json())`,
  );
}

/** Wait for the server's state to satisfy a check. */
async function untilState(
  page: Page,
  projectId: string,
  check: (state: RefState) => boolean,
): Promise<void> {
  await expect.poll(async () => check(await stateOf(page, projectId)), step).toBe(true);
}

/** The keys of the `changes` of the last record, which must be the given operation. */
async function lastChanges(page: Page, projectId: string, operation: string): Promise<string[]> {
  const records = (await stateOf(page, projectId)).components.proj.records;
  const last = records.at(-1);
  expect(last?.operation).toBe(operation);
  const changes = last?.params["changes"];
  return typeof changes === "object" && changes !== null ? Object.keys(changes).toSorted() : [];
}

/** The URL hash of the page. */
function hashOf(page: Page): Promise<string> {
  return page.evaluate<string>("window.location.hash");
}

/** Pick tiles in the open media picker and confirm. */
async function pickMedia(page: Page, ids: string[]): Promise<void> {
  for (const id of ids) {
    await page.locator(`[data-cs-media-picker-item="${id}"] [role=button]`).click();
  }
  await page.locator("[data-cs-media-picker-confirm]").click();
}

/** Open the reference tab of the open project. */
async function openReferenceView(page: Page, projectId: string): Promise<Locator> {
  await page.locator('[data-cs-view-tab="cs-character"]').click();
  const root = page.locator(`[data-cs-char="${projectId}"]`);
  await root.waitFor(step);
  return root;
}

/** Switch to a sub-tab and wait for its pane. */
async function openSubTab(
  root: Locator,
  kind: "character" | "location" | "style",
): Promise<Locator> {
  await root.locator(`[data-cs-ref-tab="${kind}"]`).click();
  await expect
    .poll(() => root.locator(`[data-cs-ref-tab="${kind}"]`).getAttribute("aria-selected"), step)
    .toBe("true");
  const pane = root.locator(`[data-cs-ref-pane="${kind}"]`);
  await pane.waitFor(step);
  return pane;
}

/** Make an item through the create dialog; answers its id once the state has it. */
async function createThroughDialog(
  page: Page,
  projectId: string,
  pane: Locator,
  slice: "loc" | "style",
  name: string,
): Promise<string> {
  await pane.locator("[data-cs-char-new]").click();
  await page.locator("[data-cs-char-create-name]").fill(name);
  await page.locator("[data-cs-char-create-submit]").click();
  await page.locator("[data-cs-char-create-dialog]").waitFor({ state: "detached", ...step });
  await untilState(page, projectId, (state) =>
    Object.values(state.components[slice].items).some((item) => item.name === name),
  );
  const found = Object.values((await stateOf(page, projectId)).components[slice].items).find(
    (item) => item.name === name,
  );
  const id = found?.id ?? "";
  await pane.locator(`[data-cs-char-detail="${id}"]`).waitFor(step);
  return id;
}

test("references: location and style sub-tabs, their CRUD, the hash, and jumps into them", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId } = await openGallery(page, "References");
      const red = await uploadAsset(page, projectId, "red.png", PNG_RED_BASE64);
      const blue = await uploadAsset(page, projectId, "blue.png", PNG_BLUE_BASE64);
      const root = await openReferenceView(page, projectId);

      // The tab is 레퍼런스 and draws one sub-tab per component; characters come first.
      expect(await page.locator('[data-cs-view-tab="cs-character"]').innerText()).toContain(
        "레퍼런스",
      );
      expect(await root.locator("[data-cs-ref-tab]").count()).toBe(3);
      expect(
        await root.locator('[data-cs-ref-tab="character"]').getAttribute("aria-selected"),
      ).toBe("true");
      expect(await hashOf(page)).not.toContain("ref=");

      // --- Locations ---
      const locPane = await openSubTab(root, "location");
      await expect.poll(() => hashOf(page), step).toContain("ref=location");
      await locPane.getByText("아직 장소가 없습니다").waitFor(step);
      const roofId = await createThroughDialog(page, projectId, locPane, "loc", "Roof");
      const field = (name: string): Locator => locPane.locator(`[data-cs-char-field="${name}"]`);

      // Profile: the location's own fields and a tag; only those are sent.
      expect(await field("name").inputValue()).toBe("Roof");
      expect(await field("appearance").count()).toBe(0);
      await field("space").fill("a flat concrete roof");
      await field("atmosphere").fill("windy at night");
      const tagInput = field("prompt_tags").locator("input");
      await tagInput.fill("rooftop");
      await tagInput.press("Enter");
      await locPane.locator("[data-cs-char-save]").click();
      await untilState(
        page,
        projectId,
        (state) => state.components.loc.items[roofId]?.["space"] === "a flat concrete roof",
      );
      expect(await lastChanges(page, projectId, "loc.update")).toEqual([
        "atmosphere",
        "prompt_tags",
        "space",
      ]);
      expect((await stateOf(page, projectId)).components.loc.items[roofId]?.prompt_tags).toEqual([
        "rooftop",
      ]);

      // References under the first role, then the portrait.
      await locPane.locator("[data-cs-char-add-refs]").click();
      await pickMedia(page, [red, blue]);
      await page.locator("[data-cs-char-add-submit]").click();
      await untilState(
        page,
        projectId,
        (state) => state.components.loc.items[roofId]?.references.length === 2,
      );
      const firstRole = (await stateOf(page, projectId)).components.loc.roles[0];
      await locPane.locator(`[data-cs-char-role="${firstRole?.key}"]`).waitFor(step);
      await locPane.locator("[data-cs-char-portrait-change]").click();
      await pickMedia(page, [blue]);
      await untilState(
        page,
        projectId,
        (state) => state.components.loc.items[roofId]?.portrait === blue,
      );
      await locPane.locator(`[data-cs-char-portrait="${blue}"]`).waitFor(step);

      // Rename the first role: its key stays, so the references stay under it.
      await locPane.locator("[data-cs-char-roles-edit]").click();
      await page.locator("[data-cs-char-role-label]").first().fill("옥상 전경");
      await page.locator("[data-cs-char-roles-submit]").click();
      await page.locator("[data-cs-char-roles-dialog]").waitFor({ state: "detached", ...step });
      await untilState(
        page,
        projectId,
        (state) => state.components.loc.roles[0]?.label === "옥상 전경",
      );
      expect((await stateOf(page, projectId)).components.loc.roles[0]?.key).toBe(firstRole?.key);
      await locPane
        .locator(`[data-cs-char-role="${firstRole?.key}"]`)
        .getByRole("heading", { name: "옥상 전경" })
        .waitFor(step);

      // A second location from the server shows in the list; the search narrows to it.
      await runOperation(page, projectId, "loc.create", { name: "Cafe", summary: "corner" });
      await locPane.locator("[data-cs-char-item]").nth(1).waitFor(step);
      await locPane.locator("[data-cs-char-search]").fill("corner");
      expect(await locPane.locator("[data-cs-char-item]").count()).toBe(1);
      await locPane.locator("[data-cs-char-search]").fill("");

      // The library button opens the shared library dialog for locations.
      await locPane.locator("[data-cs-ref-library]").click();
      await page.locator("[data-cs-library-dialog]").waitFor(step);
      await page.keyboard.press("Escape");
      await page.locator("[data-cs-library-dialog]").waitFor({ state: "detached", ...step });

      // Delete behind the confirm dialog.
      await locPane.locator(`[data-cs-char-item="${roofId}"]`).click();
      await locPane.locator("[data-cs-char-delete]").click();
      await page.locator("[data-cs-confirm-accept]").click();
      await untilState(
        page,
        projectId,
        (state) => state.components.loc.items[roofId] === undefined,
      );
      await locPane
        .locator(`[data-cs-char-item="${roofId}"]`)
        .waitFor({ state: "detached", ...step });

      // A search left in the location sub-tab is still there after the styles.
      await locPane.locator("[data-cs-char-search]").fill("corner");

      // --- Styles: a shorter pass ---
      const stylePane = await openSubTab(root, "style");
      await expect.poll(() => hashOf(page), step).toContain("ref=style");
      const noirId = await createThroughDialog(page, projectId, stylePane, "style", "Noir");
      await stylePane.locator('[data-cs-char-field="color_palette"]').fill("teal and grey");
      await stylePane.locator("[data-cs-char-save]").click();
      await untilState(
        page,
        projectId,
        (state) => state.components.style.items[noirId]?.["color_palette"] === "teal and grey",
      );
      expect(await lastChanges(page, projectId, "style.update")).toEqual(["color_palette"]);
      await stylePane.locator("[data-cs-char-add-refs]").click();
      await pickMedia(page, [red]);
      await page.locator("[data-cs-char-add-submit]").click();
      await untilState(
        page,
        projectId,
        (state) => state.components.style.items[noirId]?.references.length === 1,
      );

      // The location sub-tab kept its own search while styles were open; the style pane has none.
      expect(await stylePane.locator("[data-cs-char-search]").inputValue()).toBe("");
      const back = await openSubTab(root, "location");
      expect(await back.locator("[data-cs-char-search]").inputValue()).toBe("corner");
      expect(await back.locator("[data-cs-char-item]").count()).toBe(1);

      // Reload keeps the sub-tab named in the hash.
      await openSubTab(root, "style");
      await expect.poll(() => hashOf(page), step).toContain("ref=style");
      await page.reload({ waitUntil: "networkidle" });
      // This home has no model, so dsh's "Get started" dialog is back after the reload.
      const getStarted = page
        .locator('[role="dialog"]', { hasText: "Get started" })
        .getByRole("button", { name: "Close" });
      await getStarted.waitFor(step);
      await getStarted.click();
      await getStarted.waitFor({ state: "hidden", timeout: step.timeout });
      const reloaded = page.locator(`[data-cs-char="${projectId}"]`);
      await reloaded.locator('[data-cs-ref-pane="style"]').waitFor(step);
      expect(
        await reloaded.locator('[data-cs-ref-tab="style"]').getAttribute("aria-selected"),
      ).toBe("true");

      // Back to characters clears the hash field.
      await openSubTab(reloaded, "character");
      await expect.poll(() => hashOf(page), step).not.toContain("ref=");

      // A history row of a location opens it in the location sub-tab.
      const cafe = Object.values((await stateOf(page, projectId)).components.loc.items).find(
        (item) => item.name === "Cafe",
      );
      await page.locator('[data-cs-view-tab="cs-history"]').click(step);
      const histRoot = page.locator(`[data-cs-history="${projectId}"]`);
      await histRoot
        .locator(`[data-cs-history-row="${cafe?.id}"] [data-cs-history-open="cs-character"]`)
        .click(step);
      const jumped = page.locator(`[data-cs-char="${projectId}"]`);
      await jumped
        .locator(`[data-cs-ref-pane="location"] [data-cs-char-detail="${cafe?.id}"]`)
        .waitFor(step);
      await expect.poll(() => hashOf(page), step).toContain("ref=location");

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
