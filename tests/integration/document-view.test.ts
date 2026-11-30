// The document view (@cs/ui-document, stage 3-6) on a real dsh: make a document through the
// dialog, edit and save it, see a change made from outside arrive (and the notice that keeps a
// draft), bring a version back, add a link, import a file, rename, delete, and fold to one
// column in a narrow center. Spec: docs/archive/PLAN_3-6.md "프로젝트 문서".

import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { GALLERY_STEP_TIMEOUT_MS, openGallery, runOperation } from "./gallery-rig.ts";

const step = { timeout: GALLERY_STEP_TIMEOUT_MS };

interface DocFacts {
  id: string;
  kind: string;
  name: string;
  content: string | null;
  chars: number;
  url: string | null;
  versions: { content: string; record: string; actor: string }[];
}

/** The documents the project state lists, by id. */
function stateDocs(page: Page, projectId: string): Promise<Record<string, DocFacts>> {
  return page.evaluate<Record<string, DocFacts>>(
    `fetch("/api/cs/state?project=${projectId}")
      .then((response) => response.json())
      .then((state) => state.components.doc.items)`,
  );
}

/** The one document with this name; fails the test when there is not exactly one. */
async function docNamed(page: Page, projectId: string, name: string): Promise<DocFacts> {
  const found = Object.values(await stateDocs(page, projectId)).filter((doc) => doc.name === name);
  if (found.length !== 1 || found[0] === undefined) {
    throw new Error(`Expected one document named ${name}, found ${String(found.length)}.`);
  }
  return found[0];
}

/** The text of a blob, read the way the view reads it. */
function blobText(page: Page, id: string): Promise<string> {
  return page.evaluate<string>(
    `fetch("/api/cs/asset?id=${encodeURIComponent(id)}").then((response) => response.text())`,
  );
}

function width(page: Page, selector: string): Promise<number> {
  return page.evaluate<number>(
    `Math.round(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().width)`,
  );
}

test("the document view: make, edit, save, versions, outside changes, link, import, delete", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId } = await openGallery(page, "Documents");
      await page.locator('[data-cs-view-tab="cs-document"]').click();
      const root = page.locator(`[data-cs-document="${projectId}"]`);
      await root.waitFor(step);
      const body = root.locator("[data-cs-doc-body]");
      const save = root.locator("[data-cs-doc-save]");

      // Make a document through the dialog: empty name is refused, then a name works.
      await root.locator("[data-cs-doc-create]").click();
      const nameInput = page.locator("[data-cs-doc-create-name]");
      await nameInput.fill("   ");
      expect(await page.locator('[data-cs-doc-dialog-submit="create"]').isDisabled()).toBe(true);
      await nameInput.fill("Plan.md");
      await page.locator('[data-cs-doc-dialog-submit="create"]').click();
      await root.locator("[data-cs-doc-detail]").waitFor(step);
      const made = await docNamed(page, projectId, "Plan.md");
      expect(made.kind).toBe("markdown");
      expect(made.chars).toBe(0);
      await expect
        .poll(() => root.locator(`[data-cs-doc-item="${made.id}"]`).count(), step)
        .toBe(1);

      // Type and save: the state has a new blob and the text can be read back from it.
      await body.waitFor(step);
      expect(await save.isDisabled()).toBe(true);
      await body.fill("first");
      expect(await root.locator("[data-cs-doc-count]").innerText()).toContain("5");
      await save.click();
      await expect
        .poll(async () => (await docNamed(page, projectId, "Plan.md")).chars, step)
        .toBe(5);
      const afterFirst = await docNamed(page, projectId, "Plan.md");
      expect(afterFirst.content).not.toBe(made.content);
      expect(await blobText(page, afterFirst.content ?? "")).toBe("first");
      await expect.poll(() => save.isDisabled(), step).toBe(true);

      // Undo from the frame takes the save back: the pane shows the document as the state has
      // it again (the empty text), not the text it saved. Redo brings the save back.
      await page.locator("[data-cs-undo]").click();
      await expect.poll(() => body.inputValue(), step).toBe("");
      expect(await save.isDisabled()).toBe(true);
      await page.locator("[data-cs-redo]").click();
      await expect.poll(() => body.inputValue(), step).toBe("first");

      // An undo under a draft is a change of the document too: the notice asks and the draft
      // stays; "불러오기" shows the document as it is now.
      await body.fill("first and a draft");
      await page.locator("[data-cs-undo]").click();
      await root.locator("[data-cs-doc-notice]").waitFor(step);
      expect(await body.inputValue()).toBe("first and a draft");
      await root.locator("[data-cs-doc-notice-load]").click();
      await expect.poll(() => body.inputValue(), step).toBe("");
      await page.locator("[data-cs-redo]").click();
      await expect.poll(() => body.inputValue(), step).toBe("first");
      await expect.poll(() => save.isDisabled(), step).toBe(true);

      // A second save keeps what it replaced as a version.
      await body.fill("second");
      await save.click();
      await expect
        .poll(async () => (await docNamed(page, projectId, "Plan.md")).versions.length, step)
        .toBe(2);
      await expect.poll(() => body.inputValue(), step).toBe("second");
      await expect.poll(() => root.locator("[data-cs-doc-version]").count(), step).toBe(2);

      // Bring the first text back from its version.
      const firstVersion = (await docNamed(page, projectId, "Plan.md")).versions[0];
      if (firstVersion === undefined) throw new Error("no version");
      await root.locator(`[data-cs-doc-version="${firstVersion.record}"]`).click();
      await expect
        .poll(() => root.locator("[data-cs-doc-version-text]").inputValue(), step)
        .toBe("first");
      await root.locator("[data-cs-doc-restore]").click();
      await expect.poll(() => body.inputValue(), step).toBe("first");
      expect(await blobText(page, (await docNamed(page, projectId, "Plan.md")).content ?? "")).toBe(
        "first",
      );

      // A change from outside arrives in the open detail while there is no draft.
      await runOperation(page, projectId, "doc.update", { doc: made.id, content: "outside" });
      await expect.poll(() => body.inputValue(), step).toBe("outside");
      expect(await root.locator("[data-cs-doc-notice]").count()).toBe(0);

      // With a draft, the draft stays and the notice shows; "load" drops the draft for the new text.
      await body.fill("my draft");
      await runOperation(page, projectId, "doc.update", { doc: made.id, content: "outside 2" });
      await root.locator("[data-cs-doc-notice]").waitFor(step);
      expect(await body.inputValue()).toBe("my draft");
      await root.locator("[data-cs-doc-notice-load]").click();
      await expect.poll(() => body.inputValue(), step).toBe("outside 2");
      await expect.poll(() => root.locator("[data-cs-doc-notice]").count(), step).toBe(0);

      // "Overwrite" saves the draft over the newer text.
      await body.fill("mine again");
      await runOperation(page, projectId, "doc.update", { doc: made.id, content: "outside 3" });
      await root.locator("[data-cs-doc-notice]").waitFor(step);
      await root.locator("[data-cs-doc-notice-overwrite]").click();
      await expect
        .poll(
          async () => blobText(page, (await docNamed(page, projectId, "Plan.md")).content ?? ""),
          step,
        )
        .toBe("mine again");
      await expect.poll(() => root.locator("[data-cs-doc-notice]").count(), step).toBe(0);
      await expect.poll(() => body.inputValue(), step).toBe("mine again");

      // A text longer than one call carries is refused beside the field and cannot be saved.
      await body.fill("x".repeat(100_001));
      expect(await save.isDisabled()).toBe(true);
      await expect.poll(() => root.locator("[role=alert]").count(), step).toBeGreaterThan(0);
      await root.locator("[data-cs-doc-revert]").click();
      await expect.poll(() => body.inputValue(), step).toBe("mine again");

      // Rename: the name is saved with the same button.
      await root.locator("[data-cs-doc-name]").fill("Plan v2.md");
      await save.click();
      await expect
        .poll(
          async () =>
            Object.values(await stateDocs(page, projectId)).some(
              (doc) => doc.name === "Plan v2.md",
            ),
          step,
        )
        .toBe(true);

      // A draft survives leaving the document and coming back to it.
      const other = await runOperation(page, projectId, "doc.create", {
        name: "Other.md",
        content: "other text",
      });
      await root.locator(`[data-cs-doc-item="${other.id}"]`).waitFor(step);
      await body.fill("keep me");
      await root.locator(`[data-cs-doc-item="${other.id}"]`).click();
      await expect.poll(() => body.inputValue(), step).toBe("other text");
      await root.locator(`[data-cs-doc-item="${made.id}"]`).click();
      await expect.poll(() => body.inputValue(), step).toBe("keep me");
      await page.waitForTimeout(300);
      expect(await body.inputValue()).toBe("keep me");
      expect(await root.locator("[data-cs-doc-notice]").count()).toBe(0);

      // Typing right after a save is kept, and our own save raises no notice.
      await body.fill("saved text");
      await save.click();
      await body.fill("saved text and more");
      await expect
        .poll(
          async () => blobText(page, (await docNamed(page, projectId, "Plan v2.md")).content ?? ""),
          step,
        )
        .toBe("saved text");
      await page.waitForTimeout(500);
      expect(await body.inputValue()).toBe("saved text and more");
      expect(await root.locator("[data-cs-doc-notice]").count()).toBe(0);
      expect(await save.isDisabled()).toBe(false);
      await save.click();
      await expect.poll(() => save.isDisabled(), step).toBe(true);
      expect(await body.inputValue()).toBe("saved text and more");
      expect(await root.locator("[data-cs-doc-notice]").count()).toBe(0);

      // An outside rename under a name draft raises the notice; "load" shows the outside name.
      await root.locator("[data-cs-doc-name]").fill("Mine");
      await runOperation(page, projectId, "doc.update", { doc: made.id, name: "Theirs" });
      await root.locator("[data-cs-doc-notice]").waitFor(step);
      expect(await root.locator("[data-cs-doc-name]").inputValue()).toBe("Mine");
      await root.locator("[data-cs-doc-notice-load]").click();
      await expect.poll(() => root.locator("[data-cs-doc-name]").inputValue(), step).toBe("Theirs");
      await expect.poll(() => root.locator("[data-cs-doc-notice]").count(), step).toBe(0);

      // A link: a bad address is refused in the dialog; a good one opens as a link.
      await root.locator("[data-cs-doc-add-link]").click();
      await page.locator("[data-cs-doc-link-url]").fill("javascript:alert(1)");
      expect(await page.locator('[data-cs-doc-dialog-submit="link"]').isDisabled()).toBe(true);
      await page.locator("[data-cs-doc-link-url]").fill("ftp://example.com/a");
      expect(await page.locator('[data-cs-doc-dialog-submit="link"]').isDisabled()).toBe(true);
      await page.locator("[data-cs-doc-link-url]").fill("https://example.com/a");
      await page.locator("[data-cs-doc-link-title]").fill("Example");
      await page.locator('[data-cs-doc-dialog-submit="link"]').click();
      const open = root.locator("[data-cs-doc-link-open]");
      await open.waitFor(step);
      expect(await open.getAttribute("href")).toBe("https://example.com/a");
      expect(await open.getAttribute("target")).toBe("_blank");
      expect(await open.getAttribute("rel")).toBe("noreferrer noopener");
      expect(await root.locator("[data-cs-doc-link-url-text]").innerText()).toBe(
        "https://example.com/a",
      );
      const link = await docNamed(page, projectId, "Example");
      expect(link.kind).toBe("link");
      await root.locator("[data-cs-doc-name]").fill("Example site");
      await save.click();
      await expect
        .poll(() => docNamed(page, projectId, "Example site").then((doc) => doc.id), step)
        .toBe(link.id);

      // Import a small text file through the file input: it becomes a document and opens.
      await root.locator("[data-cs-doc-file-input]").setInputFiles({
        name: "notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("imported text", "utf8"),
      });
      await expect
        .poll(
          async () =>
            Object.values(await stateDocs(page, projectId)).some((doc) => doc.name === "notes.txt"),
          step,
        )
        .toBe(true);
      const imported = await docNamed(page, projectId, "notes.txt");
      expect(imported.kind).toBe("text");
      await expect.poll(() => body.inputValue(), step).toBe("imported text");
      expect(
        await root.locator(`[data-cs-doc-item="${imported.id}"]`).getAttribute("data-cs-doc-kind"),
      ).toBe("text");

      // The search narrows the list.
      await root.locator("[data-cs-doc-search]").fill("notes");
      await expect.poll(() => root.locator("[data-cs-doc-item]").count(), step).toBe(1);
      await root.locator("[data-cs-doc-search]").fill("");
      await expect.poll(() => root.locator("[data-cs-doc-item]").count(), step).toBe(4);

      // Delete the imported document through the confirm dialog.
      await root.locator("[data-cs-doc-delete]").click();
      await page.locator("[data-cs-confirm-accept]").click();
      await expect
        .poll(() => root.locator(`[data-cs-doc-item="${imported.id}"]`).count(), step)
        .toBe(0);
      expect(
        Object.values(await stateDocs(page, projectId)).some((doc) => doc.id === imported.id),
      ).toBe(false);

      // Narrow center: one column at a time, with a back button from the detail to the list.
      await root.locator(`[data-cs-doc-item="${made.id}"]`).click();
      await root.locator("[data-cs-doc-detail]").waitFor(step);
      await page.setViewportSize({ width: 1500, height: 900 });
      await expect
        .poll(async () => {
          const before = await width(page, "[data-cs-document]");
          await page.waitForTimeout(200);
          return (await width(page, "[data-cs-document]")) === before && before < 640;
        }, step)
        .toBe(true);
      const view = await page.evaluate<{ left: number; right: number }>(
        `(() => { const b = document.querySelector("[data-cs-document]").getBoundingClientRect(); return { left: b.left, right: b.right }; })()`,
      );
      const detail = await page.evaluate<{ left: number; right: number }>(
        `(() => { const b = document.querySelector("[data-cs-doc-detail]").getBoundingClientRect(); return { left: b.left, right: b.right }; })()`,
      );
      expect(detail.left).toBeGreaterThanOrEqual(view.left);
      expect(detail.right).toBeLessThanOrEqual(view.right);
      expect(await root.locator("[data-cs-doc-list]").isVisible()).toBe(false);
      // A draft typed here survives the back button and reopening.
      await body.waitFor(step);
      await body.fill("narrow draft");
      await root.locator("[data-cs-doc-back]").click();
      await expect.poll(() => root.locator("[data-cs-doc-list]").isVisible(), step).toBe(true);
      expect(await root.locator("[data-cs-doc-detail]").count()).toBe(0);
      await root.locator(`[data-cs-doc-item="${made.id}"]`).click();
      await expect.poll(() => body.inputValue(), step).toBe("narrow draft");
      expect(await root.locator("[data-cs-doc-notice]").count()).toBe(0);
      await root.locator("[data-cs-doc-back]").click();
      await expect.poll(() => root.locator("[data-cs-doc-list]").isVisible(), step).toBe(true);

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
