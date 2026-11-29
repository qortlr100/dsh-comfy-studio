// The display parts (Card, Table, Tree, ProgressBar, Spinner) operated in a real dsh through the
// showcase: sorting, selecting, expanding, keyboard use, and the same in the dark theme.
// Spec: docs/archive/PLAN_3-1.md "시험".

import type { Locator } from "playwright-core";
import { expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import {
  KIT_STEP_TIMEOUT_MS,
  SHOWCASE_PATCH,
  kitSection,
  openShowcase,
  setScheme,
} from "./kit-rig.ts";

function value(section: Locator, name: string): Locator {
  return section.locator(`[data-cs-kit-value="${name}"]`);
}

async function firstCells(table: Locator): Promise<string[]> {
  return table.locator("tbody tr > td:first-child").allInnerTexts();
}

test("the display parts respond to mouse and keyboard in both themes", async () => {
  const dsh = await launchDsh({ patches: [SHOWCASE_PATCH] });
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const root = await openShowcase(page);

      // Table: sort by clicking a header, twice; select a row by click and another by Enter.
      const tableSection = await kitSection(root, "table");
      const table = tableSection.locator('[data-cs-kit-sample="table"]');
      const nameHeader = table.locator('th[data-cs-table-column="name"]');
      const initial = await firstCells(table);
      expect(initial).toHaveLength(6);
      expect(await nameHeader.getAttribute("aria-sort")).toBe("none");
      await nameHeader.getByRole("button").click();
      await expect.poll(() => nameHeader.getAttribute("aria-sort")).toBe("ascending");
      await expect.poll(() => value(tableSection, "table-sort").innerText()).toBe("name:asc");
      const ascending = await firstCells(table);
      // Korean order with numeric-aware digits: "파일 2" comes before "파일 10".
      expect(ascending.indexOf("파일 2")).toBeLessThan(ascending.indexOf("파일 10"));
      expect(ascending[0]).toBe("가을 거리, 아주 긴 이름의 에셋이어서 칸 끝에서 줄임표로 잘립니다");
      await nameHeader.getByRole("button").click();
      await expect.poll(() => nameHeader.getAttribute("aria-sort")).toBe("descending");
      await expect.poll(() => value(tableSection, "table-sort").innerText()).toBe("name:desc");
      expect(await firstCells(table)).toEqual(ascending.toReversed());

      // A numeric column with a missing value: it stays last in both directions.
      const sizeHeader = table.locator('th[data-cs-table-column="size"]');
      await sizeHeader.getByRole("button").click();
      await expect.poll(() => value(tableSection, "table-sort").innerText()).toBe("size:asc");
      expect(await sizeHeader.getAttribute("aria-sort")).toBe("ascending");
      expect(await nameHeader.getAttribute("aria-sort")).toBe("none");
      expect((await firstCells(table)).at(-1)).toBe("나무 위의 새");
      await sizeHeader.getByRole("button").click();
      expect((await firstCells(table)).at(-1)).toBe("나무 위의 새");

      await table.locator('[data-cs-table-row="r1"]').click();
      await expect.poll(() => value(tableSection, "table-selected").innerText()).toBe("r1");
      expect(await table.locator('[data-cs-table-row="r1"]').getAttribute("aria-selected")).toBe(
        "true",
      );
      await table.locator('[data-cs-table-row="r6"]').focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => value(tableSection, "table-selected").innerText()).toBe("r6");
      expect(await table.locator('[data-cs-table-row="r1"]').getAttribute("aria-selected")).toBe(
        "false",
      );

      // The empty table says so.
      const emptyTable = tableSection.locator('[data-cs-kit-sample="table-empty"]');
      expect(await emptyTable.locator("tbody tr").count()).toBe(0);
      expect((await emptyTable.innerText()).trim().length).toBeGreaterThan(0);

      // Tree: the chevron toggles without selecting; the keyboard moves, opens and closes.
      const treeSection = await kitSection(root, "tree");
      const tree = treeSection.locator('[data-cs-kit-sample="tree"]');
      const activeTreeId = (): Promise<string | null> =>
        page.evaluate<string | null>(
          `document.activeElement?.getAttribute("data-cs-tree-id") ?? null`,
        );
      const item = (id: string): Locator => tree.locator(`[data-cs-tree-id="${id}"]`);
      await expect.poll(() => value(treeSection, "tree-expanded").innerText()).toBe("root");
      expect(await item("root").getAttribute("aria-expanded")).toBe("true");
      expect(await item("images").getAttribute("aria-expanded")).toBe("false");
      expect(await item("images").getAttribute("aria-level")).toBe("2");
      expect(await item("portraits").count()).toBe(0);

      await tree.locator('[data-cs-tree-toggle="images"]').click();
      await expect.poll(() => value(treeSection, "tree-expanded").innerText()).toBe("root,images");
      await expect.poll(() => value(treeSection, "tree-selected").innerText()).toBe("-");
      expect(await item("portraits").getAttribute("aria-level")).toBe("3");
      await tree.locator('[data-cs-tree-toggle="images"]').click();
      await expect.poll(() => value(treeSection, "tree-expanded").innerText()).toBe("root");

      await item("videos").click();
      await expect.poll(() => value(treeSection, "tree-selected").innerText()).toBe("videos");
      expect(await item("videos").getAttribute("aria-selected")).toBe("true");
      // Clicking a row does not open it.
      expect(await item("videos").getAttribute("aria-expanded")).toBe("false");

      await item("root").focus();
      await page.keyboard.press("ArrowDown");
      await expect.poll(activeTreeId).toBe("images");
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => value(treeSection, "tree-expanded").innerText()).toBe("root,images");
      await page.keyboard.press("ArrowRight");
      await expect.poll(activeTreeId).toBe("portraits");
      await page.keyboard.press("ArrowLeft");
      await expect.poll(activeTreeId).toBe("images");
      await page.keyboard.press("ArrowLeft");
      await expect.poll(() => value(treeSection, "tree-expanded").innerText()).toBe("root");
      await page.keyboard.press("End");
      // The last row is disabled, so End stops at the last enabled one.
      await expect.poll(activeTreeId).toBe("videos");
      await page.keyboard.press("Home");
      await expect.poll(activeTreeId).toBe("root");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect.poll(() => value(treeSection, "tree-selected").innerText()).toBe("images");
      // The disabled row cannot be selected.
      await item("sounds").click({ force: true });
      await expect.poll(() => value(treeSection, "tree-selected").innerText()).toBe("images");
      // The row action is in the row but is not a selection.
      await item("images").hover();
      await tree.locator('[data-cs-tree-action="images"]').click();
      await expect.poll(() => value(treeSection, "tree-selected").innerText()).toBe("images");

      // Interactive card: Enter and Space toggle it.
      const cardSection = await kitSection(root, "card");
      const card = cardSection.locator('[data-cs-kit-sample="card"]');
      expect(await card.getAttribute("role")).toBe("button");
      await card.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => value(cardSection, "card-selected").innerText()).toBe("고른 상태");
      await page.keyboard.press("Space");
      await expect
        .poll(() => value(cardSection, "card-selected").innerText())
        .toBe("고르지 않은 상태");

      // Progress: the value grows and the bar says so; the indeterminate one has no value.
      const progressSection = await kitSection(root, "progress-bar");
      const bar = progressSection.locator('[data-cs-kit-sample="progress"]');
      expect(await bar.getAttribute("role")).toBe("progressbar");
      expect(await bar.getAttribute("aria-valuenow")).toBe("20");
      await progressSection.locator('[data-cs-kit-sample="progress-raise"]').click();
      await expect.poll(() => value(progressSection, "progress-value").innerText()).toBe("30");
      expect(await bar.getAttribute("aria-valuenow")).toBe("30");
      const loose = progressSection.locator('[data-cs-kit-sample="progress-indeterminate"]');
      expect(await loose.getAttribute("aria-valuenow")).toBeNull();

      // Spinner: a status with a name.
      const spinnerSection = await kitSection(root, "spinner");
      const spinners = spinnerSection.getByRole("status");
      expect(await spinners.count()).toBe(3);
      expect(await spinners.first().getAttribute("aria-label")).toBeTruthy();

      // Dark theme: the same interactions still work.
      await setScheme(page, "dark");
      await kitSection(root, "table");
      await nameHeader.getByRole("button").click();
      await expect.poll(() => nameHeader.getAttribute("aria-sort")).toBe("ascending");
      await tree.locator('[data-cs-tree-toggle="images"]').click();
      await expect.poll(() => value(treeSection, "tree-expanded").innerText()).toBe("root,images");
      await progressSection.locator('[data-cs-kit-sample="progress-raise"]').click();
      await expect.poll(() => value(progressSection, "progress-value").innerText()).toBe("40");

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});

test("MediaPickerDialog searches, picks one or several up to the limit, and cancels", async () => {
  const dsh = await launchDsh({ patches: [SHOWCASE_PATCH] });
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const root = await openShowcase(page);
      const section = await kitSection(root, "media-picker");
      const picked = section.locator('[data-cs-kit-value="media-picker-picked"]');
      const item = (id: string): Locator => page.locator(`[data-cs-media-picker-item="${id}"]`);
      const confirm = page.locator("[data-cs-media-picker-confirm]");
      const step = { timeout: KIT_STEP_TIMEOUT_MS };

      // Single: a click picks one, a second click moves the pick; confirm is off until then.
      await section.locator('[data-cs-picker-open="single"]').click();
      await item("p1").waitFor(step);
      expect(await confirm.isDisabled()).toBe(true);
      await item("p1").locator("[role=button]").click();
      await item("p2").locator("[role=button]").click();
      expect(await item("p1").locator("[role=button]").getAttribute("aria-pressed")).toBe("false");
      await confirm.click();
      await expect.poll(() => picked.innerText()).toBe("p2");
      await item("p1").waitFor({ state: "detached", ...step });

      // Multiple with a limit of two: the third tile cannot be added; the search narrows.
      await section.locator('[data-cs-picker-open="multiple"]').click();
      await item("p1").waitFor(step);
      await item("p3").locator("[role=button]").click();
      await item("p1").locator("[role=button]").click();
      await item("p2").locator("[role=button]").click();
      expect(await item("p2").locator("[role=button]").getAttribute("aria-pressed")).toBe("false");
      expect(await page.locator("[data-cs-media-picker-count]").innerText()).toBe("2개 선택");
      await page.locator("[data-cs-media-picker-search]").fill("바다");
      await item("p1").waitFor({ state: "detached", ...step });
      expect(await item("p3").count()).toBe(1);
      await page.locator("[data-cs-media-picker-search]").fill("없는 이름");
      await page.locator("[data-cs-media-picker-empty]").waitFor(step);
      await page.locator("[data-cs-media-picker-search]").fill("");
      await confirm.click();
      await expect.poll(() => picked.innerText()).toBe("p3,p1");

      // Cancel leaves the value alone and a reopened dialog starts empty.
      await section.locator('[data-cs-picker-open="multiple"]').click();
      await item("p2").locator("[role=button]").click();
      await page.locator("[data-cs-media-picker-cancel]").click();
      await item("p2").waitFor({ state: "detached", ...step });
      expect(await picked.innerText()).toBe("p3,p1");
      await section.locator('[data-cs-picker-open="multiple"]').click();
      await item("p2").waitFor(step);
      expect(await confirm.isDisabled()).toBe(true);
      await page.keyboard.press("Escape");
      await item("p2").waitFor({ state: "detached", ...step });

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});

test("MediaThumb loads, falls back, selects, and the format helpers print fixed text", async () => {
  const dsh = await launchDsh({ patches: [SHOWCASE_PATCH] });
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const root = await openShowcase(page);
      const section = await kitSection(root, "media-thumb");
      const sample = (name: string): Locator => section.locator(`[data-cs-kit-sample="${name}"]`);

      // A good image loads; a broken one is replaced by the placeholder (no <img> left).
      const naturalWidth = (): Promise<number> =>
        page.evaluate<number>(
          `document.querySelector('[data-cs-kit-sample="thumb-image"] img')?.naturalWidth ?? 0`,
        );
      await expect
        .poll(() => naturalWidth(), {
          timeout: KIT_STEP_TIMEOUT_MS,
        })
        .toBeGreaterThan(0);
      const broken = sample("thumb-broken");
      await expect
        .poll(() => broken.locator('[data-cs-media-placeholder="image"]').count(), {
          timeout: KIT_STEP_TIMEOUT_MS,
        })
        .toBe(1);
      expect(await broken.locator("img").count()).toBe(0);

      // Video without a preview shows the placeholder and an m:ss badge; with a preview, the
      // image and an h:mm:ss badge.
      const video = sample("thumb-video");
      expect(await video.locator('[data-cs-media-placeholder="video"]').count()).toBe(1);
      expect(await video.locator("[data-cs-media-duration]").innerText()).toBe("1:05");
      const preview = sample("thumb-video-preview");
      expect(await preview.locator("img").count()).toBe(1);
      expect(await preview.locator("[data-cs-media-duration]").innerText()).toBe("1:02:03");

      // The clickable tile: click, Enter and Space toggle it; the corner checkbox does not.
      const tile = sample("thumb-clickable");
      const selected = section.locator('[data-cs-kit-value="media-thumb-selected"]');
      const checked = section.locator('[data-cs-kit-value="media-thumb-checked"]');
      expect(await tile.getAttribute("role")).toBe("button");
      expect(await tile.getAttribute("aria-pressed")).toBe("false");
      await tile.click({ position: { x: 60, y: 90 } });
      await expect.poll(() => selected.innerText()).toBe("고른 상태");
      expect(await tile.getAttribute("aria-pressed")).toBe("true");
      await tile.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => selected.innerText()).toBe("고르지 않은 상태");
      await page.keyboard.press("Space");
      await expect.poll(() => selected.innerText()).toBe("고른 상태");
      expect(await tile.getAttribute("aria-pressed")).toBe("true");

      await tile.locator('input[type="checkbox"]').click();
      await expect.poll(() => checked.innerText()).toBe("체크됨");
      expect(await selected.innerText()).toBe("고른 상태");
      expect(await tile.getAttribute("aria-pressed")).toBe("true");
      // Space on the focused checkbox does not reach the tile either.
      await page.keyboard.press("Space");
      await expect.poll(() => checked.innerText()).toBe("체크 안 됨");
      expect(await selected.innerText()).toBe("고른 상태");

      // The format helpers.
      const formatSection = await kitSection(root, "format");
      const printed = (name: string): Promise<string> =>
        formatSection.locator(`[data-cs-kit-value="${name}"]`).innerText();
      expect(await printed("format-bytes")).toBe("512 B | 1.5 KB | 2.0 MB |");
      expect(await printed("format-duration")).toBe("0:07 | 1:05 | 1:02:03 |");
      expect(await printed("format-datetime")).toBe("2026-11-29 14:05");
      expect(await printed("format-dimensions")).toBe("1024 × 768");

      // The dark theme keeps the tiles drawn.
      await setScheme(page, "dark");
      await kitSection(root, "media-thumb");
      expect(await naturalWidth()).toBeGreaterThan(0);

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
