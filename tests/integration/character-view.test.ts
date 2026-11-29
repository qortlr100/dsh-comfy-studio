// The character view (@cs/ui-character, stage 3-6) in a real dsh: make a character through the
// dialog, edit the profile (only the changed fields are sent), the portrait through the media
// picker, the references (add under a role, change a note, remove, edit the role list), a change
// made from outside arriving in the open form (and the notice when there is a draft), the copy
// from another project, the delete behind its confirm dialog, and the folded layout.
// Spec: docs/archive/PLAN_3-6.md "캐릭터".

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

interface Character {
  id: string;
  name: string;
  summary: string;
  appearance: string;
  notes: string;
  portrait: string | null;
  references: { asset: string; role: string; note: string }[];
}

interface CharState {
  components: {
    char: { items: Record<string, Character>; roles: { key: string; label: string }[] };
    proj: { records: { operation: string; params: Record<string, unknown> }[] };
  };
}

/** The project's state as the server holds it. */
function stateOf(page: Page, projectId: string): Promise<CharState> {
  return page.evaluate<CharState>(
    `fetch("/api/cs/state?project=${projectId}").then((response) => response.json())`,
  );
}

/** The characters of the project, by name. */
async function charactersOf(page: Page, projectId: string): Promise<Character[]> {
  return Object.values((await stateOf(page, projectId)).components.char.items);
}

/** Wait for the server's state to satisfy a check. */
async function untilState(
  page: Page,
  projectId: string,
  check: (state: CharState) => boolean,
): Promise<void> {
  await expect.poll(async () => check(await stateOf(page, projectId)), step).toBe(true);
}

/** The change a `char.update` record carries, from the last record of the history. */
async function lastChanges(page: Page, projectId: string): Promise<string[]> {
  const records = (await stateOf(page, projectId)).components.proj.records;
  const last = records.at(-1);
  expect(last?.operation).toBe("char.update");
  const changes = last?.params["changes"];
  return typeof changes === "object" && changes !== null ? Object.keys(changes).toSorted() : [];
}

/** Open the character tab of the open project. */
async function openCharacterView(page: Page, projectId: string): Promise<Locator> {
  await page.locator('[data-cs-view-tab="cs-character"]').click();
  const root = page.locator(`[data-cs-char="${projectId}"]`);
  await root.waitFor(step);
  return root;
}

/** Pick tiles in the open media picker and confirm. */
async function pickMedia(page: Page, ids: string[]): Promise<void> {
  for (const id of ids) {
    await page.locator(`[data-cs-media-picker-item="${id}"] [role=button]`).click();
  }
  await page.locator("[data-cs-media-picker-confirm]").click();
}

test("characters: create, edit the changed fields, portrait, references, outside changes, copy, delete", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId } = await openGallery(page, "Characters");
      const red = await uploadAsset(page, projectId, "red.png", PNG_RED_BASE64);
      const blue = await uploadAsset(page, projectId, "blue.png", PNG_BLUE_BASE64);
      const root = await openCharacterView(page, projectId);
      const field = (name: string): Locator => root.locator(`[data-cs-char-field="${name}"]`);

      // Nothing yet: the list says so and offers both ways in.
      await root.getByText("아직 캐릭터가 없습니다").waitFor(step);
      expect(await root.locator("[data-cs-char-copy]").count()).toBe(1);

      // Create through the dialog. An empty name is refused; the dialog closes on success and
      // the new character is open in the detail.
      await root.locator("[data-cs-char-new]").click();
      const submit = page.locator("[data-cs-char-create-submit]");
      expect(await submit.isDisabled()).toBe(true);
      await page.locator("[data-cs-char-create-name]").fill("Mina");
      await page.locator("[data-cs-char-create-summary]").fill("a baker");
      await submit.click();
      await page.locator("[data-cs-char-create-dialog]").waitFor({ state: "detached", ...step });
      const [mina] = await charactersOf(page, projectId);
      expect(mina?.name).toBe("Mina");
      expect(mina?.summary).toBe("a baker");
      const id = mina?.id ?? "";
      await root.locator(`[data-cs-char-item="${id}"]`).waitFor(step);
      await root.locator(`[data-cs-char-detail="${id}"]`).waitFor(step);
      expect(await field("name").inputValue()).toBe("Mina");

      // A second one with the same name (any case) cannot be made.
      await root.locator("[data-cs-char-new]").click();
      await page.locator("[data-cs-char-create-name]").fill(" MINA ");
      expect(await page.locator("[data-cs-char-create-submit]").isDisabled()).toBe(true);
      await page.keyboard.press("Escape");
      await page.locator("[data-cs-char-create-dialog]").waitFor({ state: "detached", ...step });

      // Edit two fields: only those two are sent, in one call. Too long a value shows the reason
      // and keeps 저장 off; 되돌리기 drops the draft.
      const save = root.locator("[data-cs-char-save]");
      expect(await save.isDisabled()).toBe(true);
      await field("summary").fill("x".repeat(201));
      expect(await save.isDisabled()).toBe(true);
      await root.getByText("200자를 넘을 수 없습니다.").waitFor(step);
      await root.locator("[data-cs-char-revert]").click();
      await expect.poll(() => field("summary").inputValue(), step).toBe("a baker");
      await field("summary").fill("a baker of the village");
      await field("appearance").fill("tall, flour on the apron");
      await save.click();
      await untilState(page, projectId, (state) => {
        const item = Object.values(state.components.char.items)[0];
        return item?.summary === "a baker of the village";
      });
      expect(await lastChanges(page, projectId)).toEqual(["appearance", "summary"]);
      expect((await charactersOf(page, projectId))[0]?.appearance).toBe("tall, flour on the apron");
      // Undo from the frame takes the save back: the form shows the character as the state has
      // it again, not the values it saved. Redo brings the save back.
      await expect.poll(() => root.locator("[data-cs-char-save]").isDisabled(), step).toBe(true);
      await page.locator("[data-cs-undo]").click();
      await expect.poll(() => field("appearance").inputValue(), step).toBe("");
      await expect.poll(() => field("summary").inputValue(), step).toBe("a baker");
      await page.locator("[data-cs-redo]").click();
      await expect
        .poll(() => field("appearance").inputValue(), step)
        .toBe("tall, flour on the apron");
      await expect.poll(() => field("summary").inputValue(), step).toBe("a baker of the village");
      await expect.poll(() => save.isDisabled(), step).toBe(true);

      // Portrait through the media picker; cleared again.
      await root.locator("[data-cs-char-portrait-change]").click();
      await page.locator(`[data-cs-media-picker-item="${red}"]`).waitFor(step);
      await pickMedia(page, [red]);
      await untilState(
        page,
        projectId,
        (state) => Object.values(state.components.char.items)[0]?.portrait === red,
      );
      await root.locator(`[data-cs-char-portrait="${red}"]`).waitFor(step);
      await root.locator("[data-cs-char-portrait-clear]").click();
      await untilState(
        page,
        projectId,
        (state) => Object.values(state.components.char.items)[0]?.portrait === null,
      );
      await root.locator("[data-cs-char-portrait-none]").waitFor(step);

      // References: add both images under the first role with a note, change one note, add a role,
      // to another role through the role list, remove one.
      const refs = (state: CharState): Character["references"] =>
        Object.values(state.components.char.items)[0]?.references ?? [];
      await root.locator("[data-cs-char-add-refs]").click();
      await pickMedia(page, [red, blue]);
      await page.locator("[data-cs-char-add-note]").fill("front");
      await page.locator("[data-cs-char-add-submit]").click();
      await untilState(page, projectId, (state) => refs(state).length === 2);
      const first = (await stateOf(page, projectId)).components.char.roles[0];
      expect(refs(await stateOf(page, projectId)).map((ref) => [ref.role, ref.note])).toEqual([
        [first?.key, "front"],
        [first?.key, "front"],
      ]);
      await root.locator(`[data-cs-char-role="${first?.key}"]`).waitFor(step);

      const redNote = root.locator(`[data-cs-char-ref="${red}"] [data-cs-char-ref-note]`);
      await redNote.fill("closeup");
      await page.keyboard.press("Enter");
      // Typing on right after the note was sent: the save arriving must not replace it, and
      // the field keeps the focus.
      await page.keyboard.type(", left");
      await untilState(
        page,
        projectId,
        (state) => refs(state).find((ref) => ref.asset === red)?.note === "closeup",
      );
      await page.waitForTimeout(400);
      expect(await redNote.inputValue()).toBe("closeup, left");
      await page.keyboard.press("Enter");
      await untilState(
        page,
        projectId,
        (state) => refs(state).find((ref) => ref.asset === red)?.note === "closeup, left",
      );
      await redNote.fill("closeup");
      await page.keyboard.press("Enter");
      await untilState(
        page,
        projectId,
        (state) => refs(state).find((ref) => ref.asset === red)?.note === "closeup",
      );
      expect(refs(await stateOf(page, projectId)).find((ref) => ref.asset === blue)?.note).toBe(
        "front",
      );

      await root.locator("[data-cs-char-roles-edit]").click();
      const before = (await stateOf(page, projectId)).components.char.roles.length;
      await page.locator("[data-cs-char-role-add]").click();
      await page.locator("[data-cs-char-role-label]").last().fill("옆모습");
      await page.locator("[data-cs-char-roles-submit]").click();
      await page.locator("[data-cs-char-roles-dialog]").waitFor({ state: "detached", ...step });
      await untilState(
        page,
        projectId,
        (state) => state.components.char.roles.length === before + 1,
      );
      expect((await stateOf(page, projectId)).components.char.roles.at(-1)?.label).toBe("옆모습");

      await root.locator(`[data-cs-char-ref="${blue}"] [data-cs-char-ref-remove]`).click();
      await untilState(page, projectId, (state) => refs(state).length === 1);
      expect(refs(await stateOf(page, projectId))[0]?.asset).toBe(red);
      await root.locator(`[data-cs-char-ref="${blue}"]`).waitFor({ state: "detached", ...step });

      // A role made from outside while the roles dialog is open joins its list: saving the
      // dialog's whole list does not drop it.
      await root.locator("[data-cs-char-roles-edit]").click();
      await page.locator("[data-cs-char-role-label]").first().waitFor(step);
      const current = (await stateOf(page, projectId)).components.char.roles;
      await runOperation(page, projectId, "char.set_roles", {
        roles: [
          ...current.map((role) => ({ key: role.key, label: role.label })),
          { label: "외부" },
        ],
      });
      await page.locator("[data-cs-char-roles-updated]").waitFor(step);
      await page.locator("[data-cs-char-roles-submit]").click();
      await page.locator("[data-cs-char-roles-dialog]").waitFor({ state: "detached", ...step });
      await untilState(page, projectId, (state) =>
        state.components.char.roles.some((role) => role.label === "외부"),
      );
      expect((await stateOf(page, projectId)).components.char.roles.at(-1)?.label).toBe("외부");

      // Typing right after a save: the save's own arrival raises no notice and the text stays.
      await field("summary").fill("after save one");
      await save.click();
      await field("notes").fill("typed after the save");
      await untilState(
        page,
        projectId,
        (state) => Object.values(state.components.char.items)[0]?.summary === "after save one",
      );
      await page.waitForTimeout(300);
      expect(await root.locator("[data-cs-char-conflict]").count()).toBe(0);
      expect(await field("notes").inputValue()).toBe("typed after the save");
      await save.click();
      await untilState(
        page,
        projectId,
        (state) => Object.values(state.components.char.items)[0]?.notes === "typed after the save",
      );
      expect(await lastChanges(page, projectId)).toEqual(["notes"]);

      // A change from outside shows in the open form when there is no draft...
      await runOperation(page, projectId, "char.update", {
        character: id,
        changes: { appearance: "outside" },
      });
      await expect.poll(() => field("appearance").inputValue(), step).toBe("outside");

      // ...and with a draft the draft stays, a notice shows, and saving writes only the
      // draft's own fields over it.
      await field("notes").fill("my note");
      await runOperation(page, projectId, "char.update", {
        character: id,
        changes: { appearance: "outside again" },
      });
      await root.locator("[data-cs-char-conflict]").waitFor(step);
      expect(await field("notes").inputValue()).toBe("my note");
      await root.locator("[data-cs-char-conflict-keep]").click();
      await root.locator("[data-cs-char-conflict]").waitFor({ state: "detached", ...step });
      await save.click();
      await untilState(
        page,
        projectId,
        (state) => Object.values(state.components.char.items)[0]?.notes === "my note",
      );
      expect(await lastChanges(page, projectId)).toEqual(["notes"]);
      expect((await charactersOf(page, projectId))[0]?.appearance).toBe("outside again");

      // Reloading drops the draft and shows the server's values.
      await field("summary").fill("draft that goes");
      await runOperation(page, projectId, "char.update", {
        character: id,
        changes: { appearance: "third" },
      });
      await root.locator("[data-cs-char-conflict]").waitFor(step);
      await root.locator("[data-cs-char-conflict-reload]").click();
      await expect.poll(() => field("summary").inputValue(), step).toBe("after save one");
      await expect.poll(() => field("appearance").inputValue(), step).toBe("third");

      // Copy from another project through the dialog.
      const other = await page.evaluate<string>(
        `fetch("/api/cs/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "Other project" }),
        }).then((response) => response.json()).then((project) => project.id)`,
      );
      await runOperation(page, other, "char.create", { name: "Rook", summary: "a guard" });
      await root.locator("[data-cs-char-copy]").click();
      await page.locator("[data-cs-char-copy-project]").click();
      await page.getByRole("menuitem", { name: "Other project" }).click();
      await page.locator("[data-cs-char-copy-character]").click();
      await page.getByRole("menuitem", { name: "Rook" }).click();
      await page.locator("[data-cs-char-copy-submit]").click();
      await page.locator("[data-cs-char-copy-dialog]").waitFor({ state: "detached", ...step });
      await untilState(page, projectId, (state) =>
        Object.values(state.components.char.items).some((item) => item.name === "Rook"),
      );
      const rook = (await charactersOf(page, projectId)).find((item) => item.name === "Rook");
      await root.locator(`[data-cs-char-detail="${rook?.id}"]`).waitFor(step);

      // The search narrows the list.
      await root.locator("[data-cs-char-search]").fill("guard");
      await root.locator(`[data-cs-char-item="${id}"]`).waitFor({ state: "detached", ...step });
      expect(await root.locator("[data-cs-char-item]").count()).toBe(1);
      await root.locator("[data-cs-char-search]").fill("");

      // Delete behind the confirm dialog: cancel keeps it, accept removes it.
      await root.locator(`[data-cs-char-item="${id}"]`).click();
      await root.locator(`[data-cs-char-detail="${id}"]`).waitFor(step);
      await root.locator("[data-cs-char-delete]").click();
      await page.locator("[data-cs-confirm-cancel]").click();
      expect(Object.keys((await stateOf(page, projectId)).components.char.items)).toContain(id);
      await root.locator("[data-cs-char-delete]").click();
      await page.locator("[data-cs-confirm-accept]").click();
      await untilState(
        page,
        projectId,
        (state) => !Object.keys(state.components.char.items).includes(id),
      );
      await root.locator(`[data-cs-char-item="${id}"]`).waitFor({ state: "detached", ...step });
      await root.locator(`[data-cs-char-detail="${id}"]`).waitFor({ state: "detached", ...step });

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});

// The view's own width decides the layout: under this width it shows the list or the detail.
const FOLD_WIDTH = 640;

interface Edges {
  left: number;
  right: number;
}

/** The left and right edge of the first element a selector finds. */
function edgesOf(page: Page, selector: string): Promise<Edges> {
  return page.evaluate<Edges>(
    `(() => {
      const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { left: box.left, right: box.right };
    })()`,
  );
}

test("in a narrow center the view shows the list or the detail, with a back button", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId } = await openGallery(page, "Narrow characters");
      const created = await runOperation(page, projectId, "char.create", { name: "Mina" });
      const root = await openCharacterView(page, projectId);
      const item = root.locator(`[data-cs-char-item="${created.id}"]`);
      await item.waitFor(step);

      // An ordinary window: with the chat panel open the center is narrow. Wait until the view
      // has settled below the fold width (two readings agree).
      await page.setViewportSize({ width: 1500, height: 900 });
      const widthOf = async (): Promise<number> => {
        const view = await edgesOf(page, "[data-cs-char]");
        return Math.round(view.right - view.left);
      };
      let width = 0;
      await expect
        .poll(async () => {
          const before = await widthOf();
          await page.waitForTimeout(200);
          width = await widthOf();
          return width === before && width <= FOLD_WIDTH;
        }, step)
        .toBe(true);

      // The list alone; choosing a character brings the detail and takes the list away.
      const list = root.locator("[data-cs-char-list]");
      expect(await list.isVisible()).toBe(true);
      await item.click();
      const detail = root.locator(`[data-cs-char-detail="${created.id}"]`);
      await detail.waitFor(step);
      await expect.poll(() => list.isVisible(), step).toBe(false);
      const view = await edgesOf(page, "[data-cs-char]");
      const box = await edgesOf(page, "[data-cs-char-detail]");
      expect(box.left).toBeGreaterThanOrEqual(view.left);
      expect(box.right).toBeLessThanOrEqual(view.right);
      const back = root.locator("[data-cs-char-back]");
      expect(await back.isVisible()).toBe(true);
      expect((await edgesOf(page, "[data-cs-char-back]")).right).toBeLessThanOrEqual(view.right);

      // Back to the list.
      await back.click();
      await expect.poll(() => list.isVisible(), step).toBe(true);
      await detail.waitFor({ state: "detached", ...step });
      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
