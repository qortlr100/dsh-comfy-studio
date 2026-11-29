// The shell's browser-side service (`ctx.csShell`, packages/ui-shell/src/client/project-feed.ts)
// in a real dsh: an operation run outside the frame reaches it through the project's event
// stream and a re-read without a reload, and the frame's undo and redo buttons move the
// project's history. Spec: docs/archive/PLAN_3-2.md "계약 ①".

import type { Locator, Page } from "playwright-core";
import { expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";

const STEP_TIMEOUT_MS = 10_000;

interface StateFacts {
  head: string;
  tip: string;
  records: number;
}

/** The project's history position as the view API reads it now. */
async function stateFacts(page: Page, projectId: string): Promise<StateFacts> {
  return page.evaluate<StateFacts>(
    `fetch("/api/cs/state?project=" + ${JSON.stringify(projectId)})
      .then((response) => response.json())
      .then((state) => ({ head: state.head, tip: state.tip, records: state.components.proj.records.length }))`,
  );
}

/** Runs an operation as the user from a view, as a screen package would through `api.run`. */
async function runOperation(
  page: Page,
  body: Record<string, unknown>,
): Promise<{ status: number; id: unknown }> {
  return page.evaluate<{ status: number; id: unknown }>(
    `fetch("/api/cs/operation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: ${JSON.stringify(JSON.stringify(body))},
    }).then(async (response) => ({ status: response.status, id: (await response.json()).id }))`,
  );
}

async function pollEnabled(button: Locator, enabled: boolean): Promise<void> {
  await expect.poll(() => button.isEnabled(), { timeout: STEP_TIMEOUT_MS }).toBe(enabled);
}

test("an operation reaches the frame through the stream, and undo and redo move the history", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      await page
        .locator("[data-cs-home] [data-cs-home-empty]")
        .waitFor({ timeout: STEP_TIMEOUT_MS });
      await page.locator("[data-cs-new-project]").click();
      const frame = page.locator("[data-cs-project-frame]");
      await frame.waitFor({ timeout: STEP_TIMEOUT_MS });
      const projectId = await frame.getAttribute("data-cs-project-frame");
      if (projectId === null) throw new Error("The frame names no project.");

      // A new project's history holds its first record only: nothing to undo or redo.
      const undo = frame.locator("[data-cs-undo]");
      const redo = frame.locator("[data-cs-redo]");
      await undo.waitFor({ timeout: STEP_TIMEOUT_MS });
      await redo.waitFor({ timeout: STEP_TIMEOUT_MS });
      const first = await stateFacts(page, projectId);
      expect(first).toMatchObject({ records: 1 });
      expect(first.head).toBe(first.tip);
      await pollEnabled(undo, false);
      await pollEnabled(redo, false);

      // A write the frame did not make: the stream reports it and the feed reads again.
      const run = await runOperation(page, {
        project: projectId,
        operation: "asset.folder_create",
        params: { name: "Probe" },
        surface: "view",
      });
      expect(run.status).toBe(200);
      await pollEnabled(undo, true);
      expect(await redo.isEnabled()).toBe(false);
      const written = await stateFacts(page, projectId);
      expect(written).toMatchObject({ head: run.id, tip: run.id, records: 2 });

      // Undo goes back to the first record; redo becomes possible.
      await undo.click();
      await pollEnabled(redo, true);
      await pollEnabled(undo, false);
      const undone = await stateFacts(page, projectId);
      expect(undone).toEqual({ head: first.head, tip: run.id, records: 1 });

      // Redo brings the step back.
      await redo.click();
      await pollEnabled(undo, true);
      await pollEnabled(redo, false);
      expect(await stateFacts(page, projectId)).toEqual(written);

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
