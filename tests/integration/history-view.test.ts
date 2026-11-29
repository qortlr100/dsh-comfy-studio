// The history view on a real dsh: the records newest first, moving the current position back and
// forward (with the confirmation), the filter, a step made outside arriving through the stream,
// paging with "더 보기", a row's detail, and the narrow layout.
// Spec: docs/archive/PLAN_3-6.md "기록 — `@cs/ui-history`".

import type { Locator, Page } from "playwright-core";
import { expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { GALLERY_STEP_TIMEOUT_MS, openGallery, runOperation } from "./gallery-rig.ts";

const step = { timeout: GALLERY_STEP_TIMEOUT_MS };

/** Make a folder as the user; each folder is one history step. */
async function makeStep(page: Page, projectId: string, name: string): Promise<string> {
  const record = await runOperation(page, projectId, "asset.folder_create", { name });
  return record.id;
}

/** The head and tip of the project's state, as the server holds them. */
function lineOf(page: Page, projectId: string): Promise<{ head: string; tip: string }> {
  return page.evaluate<{ head: string; tip: string }>(
    `fetch("/api/cs/state?project=${encodeURIComponent(projectId)}")
      .then((response) => response.json())
      .then((state) => ({ head: state.head, tip: state.tip }))`,
  );
}

function row(root: Locator, id: string): Locator {
  return root.locator(`[data-cs-history-row="${id}"]`);
}

/** Pick an option of one of the view's Selects by its visible text. */
async function pick(page: Page, root: Locator, handle: string, text: string): Promise<void> {
  await root.locator(`[${handle}]`).click();
  await page.locator('[role="menuitem"]', { hasText: text }).first().click();
}

/** Click the row's move button and accept the confirmation. */
async function moveTo(page: Page, root: Locator, id: string): Promise<void> {
  await row(root, id).locator("[data-cs-history-move]").click();
  await page.locator("[data-cs-confirm-accept]").click();
  await page.locator("[data-cs-confirm-accept]").waitFor({ state: "detached", ...step });
}

test("the history view lists, moves, filters, pages and folds", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId } = await openGallery(page, "History");
      await page.locator('[data-cs-view-tab="cs-history"]').click();
      const root = page.locator(`[data-cs-history="${projectId}"]`);
      await root.waitFor(step);

      // Three steps made from outside show up newest first; the newest is the current position.
      const first = await makeStep(page, projectId, "one");
      const second = await makeStep(page, projectId, "two");
      const third = await makeStep(page, projectId, "three");
      await row(root, third).waitFor(step);
      await expect
        .poll(() => row(root, third).getAttribute("data-cs-history-place"), step)
        .toBe("current");
      await row(root, third).locator('[data-cs-history-mark="current"]').waitFor(step);
      expect(await row(root, third).locator("[data-cs-history-move]").count()).toBe(0);
      const order = await page.evaluate<string[]>(
        `Array.from(document.querySelectorAll("[data-cs-history-row]"))
          .map((item) => item.getAttribute("data-cs-history-row"))`,
      );
      expect(order.slice(0, 3)).toEqual([third, second, first]);
      // The operation's Korean label heads the row.
      expect(await row(root, first).locator("[data-cs-history-label]").innerText()).not.toBe(
        "asset.folder_create",
      );

      // A row opens to its detail: the params and the record id.
      await row(root, first).locator("[data-cs-history-toggle]").click();
      const detail = root.locator(`[data-cs-history-detail="${first}"]`);
      await detail.waitFor(step);
      expect(await detail.innerText()).toContain("one");
      await row(root, first).locator("[data-cs-history-toggle]").click();
      await detail.waitFor({ state: "detached", ...step });

      // Move back to the first step: the server's head follows and the later rows are ahead.
      await moveTo(page, root, first);
      await expect.poll(async () => (await lineOf(page, projectId)).head, step).toBe(first);
      await expect
        .poll(() => row(root, third).getAttribute("data-cs-history-place"), step)
        .toBe("after");
      expect(await row(root, second).getAttribute("data-cs-history-place")).toBe("after");
      expect(await row(root, first).getAttribute("data-cs-history-place")).toBe("current");
      const dimmed = await page.evaluate<string>(
        `getComputedStyle(document.querySelector('[data-cs-history-row="${third}"]')).opacity`,
      );
      expect(Number(dimmed)).toBeLessThan(1);
      expect((await lineOf(page, projectId)).tip).toBe(third);

      // And forward again, over two steps.
      await moveTo(page, root, third);
      await expect.poll(async () => (await lineOf(page, projectId)).head, step).toBe(third);
      await expect
        .poll(() => row(root, third).getAttribute("data-cs-history-place"), step)
        .toBe("current");
      expect(await row(root, second).getAttribute("data-cs-history-place")).toBe("before");

      // The filter by actor goes to the route: no step of the agent here.
      await pick(page, root, "data-cs-history-actor", "에이전트");
      await expect.poll(() => root.locator("[data-cs-history-row]").count(), step).toBe(0);
      await pick(page, root, "data-cs-history-actor", "사용자");
      await row(root, third).waitFor(step);
      await pick(page, root, "data-cs-history-actor", "전체");
      await row(root, third).waitFor(step);

      // A fourth step made from outside arrives without a reload and takes the mark.
      const fourth = await makeStep(page, projectId, "four");
      await row(root, fourth).waitFor(step);
      await expect
        .poll(() => row(root, fourth).getAttribute("data-cs-history-place"), step)
        .toBe("current");
      expect(await row(root, third).getAttribute("data-cs-history-place")).toBe("before");

      // Paging: 60 more steps make two pages; "더 보기" reads the older ones. The steps are made
      // while the view is away: an open list takes every new record as it comes and then has
      // nothing more to read, so how many rows it holds would depend on how the re-reads fell.
      await page.locator('[data-cs-view-tab="cs-gallery"]').click();
      await root.waitFor({ state: "detached", ...step });
      await page.evaluate<void>(
        `(async () => {
          for (let index = 0; index < 60; index += 1) {
            const response = await fetch("/api/cs/operation", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                project: ${JSON.stringify(projectId)},
                operation: "asset.folder_create",
                params: { name: "bulk" + index },
                inputs: [],
                surface: "view",
              }),
            });
            if (!response.ok) throw new Error("bulk step " + index + " answered " + response.status);
          }
        })()`,
      );
      await page.locator('[data-cs-view-tab="cs-history"]').click();
      await root.waitFor(step);
      const more = root.locator("[data-cs-history-more]");
      await more.waitFor(step);
      await expect.poll(() => root.locator("[data-cs-history-row]").count(), step).toBe(50);
      // The oldest steps are not read yet.
      expect(await row(root, first).count()).toBe(0);
      await more.click();
      await row(root, first).waitFor(step);
      await more.waitFor({ state: "detached", ...step });
      const total = await page.evaluate<number>(
        `fetch("/api/cs/history", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ project: ${JSON.stringify(projectId)}, limit: 200 }),
        }).then((response) => response.json()).then((answer) => answer.entries.length)`,
      );
      await expect.poll(() => root.locator("[data-cs-history-row]").count(), step).toBe(total);

      // Narrow center: the list stays inside the view and the page does not scroll sideways.
      await page.setViewportSize({ width: 1500, height: 900 });
      await expect
        .poll(
          () =>
            page.evaluate<boolean>(
              `(() => {
                const view = document.querySelector("[data-cs-history]");
                const box = view.getBoundingClientRect();
                const inside = Array.from(view.querySelectorAll("[data-cs-history-row]")).every((item) => {
                  const edge = item.getBoundingClientRect();
                  return edge.left >= box.left - 0.5 && edge.right <= box.right + 0.5;
                });
                return inside && view.scrollWidth <= view.clientWidth + 1;
              })()`,
            ),
          step,
        )
        .toBe(true);

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
}, 120_000);
