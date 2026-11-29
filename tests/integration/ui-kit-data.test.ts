// The display parts (Card, Table, Tree, ProgressBar, Spinner) operated in a real dsh through the
// showcase: sorting, selecting, expanding, keyboard use, and the same in the dark theme.
// Spec: docs/archive/PLAN_3-1.md "시험".

import type { Locator } from "playwright-core";
import { expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { SHOWCASE_PATCH, kitSection, openShowcase, setScheme } from "./kit-rig.ts";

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
