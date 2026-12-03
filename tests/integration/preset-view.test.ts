// The preset view (@cs/ui-preset, stage 3-6, docs/archive/PLAN_3-6.md "프리셋") on a real dsh with the
// fake model: a preset is made, edited (content and switches) and saved from the tab; a taken
// name is refused at its field; the versions grow and a restore brings the old text back; the
// agent's proposals (made by fake-model turns) show in the proposal list and are accepted or
// rejected there; the built-in notes are added; a preset is deleted through the confirm dialog;
// and in a narrow center the view shows the list or the detail, the detail inside the view.

import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeScript } from "../harness/llm.ts";
import {
  STEP_TIMEOUT_MS,
  afterTool,
  createProject,
  isTitleRequest,
  removeTempFiles,
  seeText,
  send,
  turnOf,
  visibleChat,
  waitIdle,
  withChat,
} from "./chat-rig.ts";
import { GALLERY_WIDE_VIEWPORT } from "./gallery-rig.ts";

afterEach(removeTempFiles);

const step = { timeout: STEP_TIMEOUT_MS };

/** The width of PresetView.module.css: at or under it, the view shows the list or the detail. */
const FOLD_WIDTH = 640;

interface WirePreset {
  id: string;
  name: string;
  content: string;
  enabled: boolean;
  inline: boolean;
  auto_improve: boolean;
  families?: string[];
  roles?: string[];
  kinds?: string[];
}

interface WireProposal {
  id: string;
  status: string;
}

function getJson<T>(page: Page, path: string): Promise<T> {
  return page.evaluate<T>(`fetch(${JSON.stringify(path)}).then((response) => response.json())`);
}

const RULES = "# Fox rules\n\nUse red fur.\nKeep the tail bushy.\n";

/** The agent's calls, by the turn name the prompt gives. */
const CALLS: Record<string, { name: string; arguments: Record<string, unknown> }> = {
  colour: {
    name: "cs_preset_update",
    arguments: {
      preset: "Fox rules",
      edits: [{ old_text: "red fur", new_text: "orange fur" }],
      note: "the user corrected the colour",
    },
  },
  tags: {
    name: "cs_preset_update",
    arguments: {
      preset: "Fox rules",
      roles: ["reviewer"],
      kinds: [],
      note: "tag it for checking",
    },
  },
  tail: {
    name: "cs_preset_update",
    arguments: {
      preset: "Fox rules",
      edits: [{ old_text: "tail bushy", new_text: "tail short" }],
      note: "the user wants a short tail",
    },
  },
};

const script: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) return { text: "Preset view chat" };
  const turn = turnOf(request);
  if (typeof turn !== "string") return { text: "plain reply" };
  if (afterTool(request)) return { text: `proposed it (${turn})` };
  const call = CALLS[turn];
  return call === undefined ? { text: `nothing to do (${turn})` } : { toolCalls: [call] };
};

interface Edges {
  left: number;
  right: number;
}

function edgesOf(page: Page, selector: string): Promise<Edges> {
  return page.evaluate<Edges>(
    `(() => {
      const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { left: box.left, right: box.right };
    })()`,
  );
}

/** The switch inside one of the editor's switch rows. */
function switchOf(editor: Locator, field: string): Locator {
  return editor.locator(`[data-cs-preset-switch="${field}"] [role="switch"]`);
}

test("the preset tab makes, edits, versions, decides proposals and deletes", async () => {
  await withChat(script, async ({ session, page }) => {
    await page.setViewportSize(GALLERY_WIDE_VIEWPORT);
    await createProject(page);
    const chat = visibleChat(page);
    await page.locator('[data-cs-view-tab="cs-preset"]').click();
    const view = page.locator("[data-cs-preset-view]");
    await view.waitFor(step);
    await view.locator("[data-cs-preset-empty]").waitFor(step);

    const preset = (id: string): Promise<WirePreset> =>
      getJson<WirePreset>(page, `/api/cs/preset?id=${id}`);
    const presets = async (): Promise<WirePreset[]> =>
      (await getJson<{ presets: WirePreset[] }>(page, "/api/cs/presets")).presets;

    // Make a preset from the tab.
    await view.locator("[data-cs-preset-new]").click();
    const fresh = view.locator('[data-cs-preset-editor="new"]');
    await fresh.waitFor(step);
    await fresh.locator("[data-cs-preset-name]").fill("Fox rules");
    await fresh.locator("[data-cs-preset-description]").fill("How foxes are drawn");
    await fresh.locator("[data-cs-preset-content]").fill(RULES);
    await fresh.locator("[data-cs-preset-save]").click();
    await expect.poll(async () => (await presets()).length, step).toBe(1);
    const [made] = await presets();
    if (made === undefined) throw new Error("No preset was made.");
    expect(made).toMatchObject({ name: "Fox rules", enabled: true, inline: false });
    const editor = view.locator(`[data-cs-preset-editor="${made.id}"]`);
    await editor.waitFor(step);
    const row = view.locator(`[data-cs-preset-row="${made.id}"]`);
    await row.waitFor(step);
    expect(await row.locator('[data-cs-preset-row-tag="enabled"]').count()).toBe(1);
    // A preset as made has no versions yet.
    const versions = editor.locator("[data-cs-preset-versions] [data-cs-preset-version]");
    await editor.locator("[data-cs-preset-versions]").waitFor(step);
    expect(await versions.count()).toBe(0);

    // Edit the content and two switches; only the save sends them.
    await editor.locator("[data-cs-preset-content]").fill(`${RULES}Draw at dusk.\n`);
    await switchOf(editor, "inline").click();
    await switchOf(editor, "auto_improve").click();
    expect((await preset(made.id)).inline).toBe(false);
    await editor.locator("[data-cs-preset-save]").click();
    await expect.poll(async () => (await preset(made.id)).content, step).toContain("Draw at dusk.");
    expect(await preset(made.id)).toMatchObject({ inline: true, auto_improve: true });
    await row.locator('[data-cs-preset-row-tag="inline"]').waitFor(step);
    await row.locator('[data-cs-preset-row-tag="auto_improve"]').waitFor(step);
    // The text it replaced is the first version.
    await expect.poll(() => versions.count(), step).toBe(1);
    // Auto-improve off again for the proposals below (an edit would apply at once otherwise).
    await switchOf(editor, "auto_improve").click();
    await editor.locator("[data-cs-preset-save]").click();
    await expect.poll(async () => (await preset(made.id)).auto_improve, step).toBe(false);

    // A second preset with the same name (other case) is refused at the name field.
    await view.locator("[data-cs-preset-new]").click();
    await fresh.waitFor(step);
    await fresh.locator("[data-cs-preset-name]").fill("fox RULES");
    await fresh.locator("[data-cs-preset-content]").fill("x");
    await fresh.locator("[data-cs-preset-save]").click();
    await fresh.locator('[data-cs-preset-name-error="name_taken"]').waitFor(step);
    expect(await presets()).toHaveLength(1);

    // Restore the version: the text before the edit comes back, and the edited one is kept.
    await row.click();
    await editor.waitFor(step);
    const first = editor.locator('[data-cs-preset-version="1"]');
    await first.waitFor(step);
    await first.locator("[data-cs-preset-version-open]").click();
    const text = first.locator("[data-cs-preset-version-text]");
    await text.waitFor(step);
    expect(await text.textContent()).toBe(RULES);
    await first.locator("[data-cs-preset-version-restore]").click();
    await page.locator("[data-cs-confirm-accept]").click();
    await expect.poll(async () => (await preset(made.id)).content, step).toBe(RULES);
    await expect.poll(() => versions.count(), step).toBeGreaterThanOrEqual(2);
    await expect
      .poll(() => editor.locator("[data-cs-preset-content]").inputValue(), step)
      .toBe(RULES);

    // The "맥락" section: pick a kind, a role and a family with the chips; the save sends them.
    const chip = (field: string, value: string): Locator =>
      editor.locator(`[data-cs-preset-context="${field}"] [data-cs-preset-chip="${value}"]`);
    await chip("kinds", "character").click();
    await chip("roles", "producer").click();
    await chip("families", "sdxl").click();
    expect((await preset(made.id)).kinds).toBeUndefined();
    await editor.locator("[data-cs-preset-save]").click();
    await expect.poll(async () => (await preset(made.id)).kinds, step).toEqual(["character"]);
    expect(await preset(made.id)).toMatchObject({ roles: ["producer"], families: ["sdxl"] });
    await expect.poll(() => row.locator("[data-cs-preset-tag]").count(), step).toBe(3);
    expect(await chip("kinds", "character").getAttribute("aria-pressed")).toBe("true");
    // Taking a chip off and saving removes the tag.
    await chip("families", "sdxl").click();
    await editor.locator("[data-cs-preset-save]").click();
    await expect.poll(async () => (await preset(made.id)).families, step).toBeUndefined();
    await expect.poll(() => row.locator("[data-cs-preset-tag]").count(), step).toBe(2);

    // The agent proposes an edit (a fake-model turn): it waits in the proposal list.
    await send(page, "cs-turn:colour fix the colour");
    await seeText(chat, "proposed it (colour)");
    await waitIdle(page);
    const [colour] = await getJson<WireProposal[]>(page, "/api/cs/preset/proposals?status=pending");
    if (colour === undefined) throw new Error("No proposal is pending.");
    expect((await preset(made.id)).content).toBe(RULES);
    await view.locator('[data-cs-preset-pending-count="1"]').waitFor(step);
    await row.locator('[data-cs-preset-row-tag="pending"]').waitFor(step);
    await view.locator("[data-cs-preset-proposals-open]").click();
    const panel = view.locator("[data-cs-preset-proposals]");
    const colourCard = panel.locator(`[data-cs-preset-proposal="${colour.id}"]`);
    await colourCard.waitFor(step);
    expect(await colourCard.getAttribute("data-cs-preset-proposal-status")).toBe("pending");
    expect(await colourCard.textContent()).toContain("the user corrected the colour");
    expect(await colourCard.locator("[data-cs-preset-edit-old]").textContent()).toBe("red fur");
    expect(await colourCard.locator("[data-cs-preset-edit-new]").textContent()).toBe("orange fur");

    // 승인: the content changes and the card moves to the decided ones.
    await colourCard.locator("[data-cs-preset-proposal-accept]").click();
    await expect
      .poll(async () => (await preset(made.id)).content, step)
      .toBe(RULES.replace("red fur", "orange fur"));
    await expect
      .poll(() => colourCard.getAttribute("data-cs-preset-proposal-status"), step)
      .toBe("accepted");
    expect(await colourCard.locator("[data-cs-preset-proposal-accept]").count()).toBe(0);
    expect(
      await panel
        .locator(`[data-cs-preset-proposals-history] [data-cs-preset-proposal="${colour.id}"]`)
        .count(),
    ).toBe(1);

    // Another proposal, rejected: the content stays.
    await send(page, "cs-turn:tail change the tail");
    await seeText(chat, "proposed it (tail)");
    await waitIdle(page);
    const [tail] = await getJson<WireProposal[]>(page, "/api/cs/preset/proposals?status=pending");
    if (tail === undefined) throw new Error("No proposal is pending.");
    const tailCard = panel.locator(`[data-cs-preset-proposal="${tail.id}"]`);
    await tailCard.waitFor(step);
    await tailCard.locator("[data-cs-preset-proposal-reject]").click();
    await expect
      .poll(() => tailCard.getAttribute("data-cs-preset-proposal-status"), step)
      .toBe("rejected");
    expect((await preset(made.id)).content).toBe(RULES.replace("red fur", "orange fur"));
    await expect.poll(() => view.locator("[data-cs-preset-pending-count]").count(), step).toBe(0);

    // An agent's tag change is a proposal card that shows the tags before and after.
    await send(page, "cs-turn:tags tag it");
    await seeText(chat, "proposed it (tags)");
    await waitIdle(page);
    const [tags] = await getJson<WireProposal[]>(page, "/api/cs/preset/proposals?status=pending");
    if (tags === undefined) throw new Error("No proposal is pending.");
    const tagsCard = panel.locator(`[data-cs-preset-proposal="${tags.id}"]`);
    await tagsCard.waitFor(step);
    const rolesChange = tagsCard.locator('[data-cs-preset-tag-change="roles"]');
    expect(await rolesChange.locator("[data-cs-preset-tag-change-before]").textContent()).toBe(
      "제작 작업자",
    );
    expect(await rolesChange.locator("[data-cs-preset-tag-change-after]").textContent()).toBe(
      "검수자",
    );
    expect(
      await tagsCard
        .locator('[data-cs-preset-tag-change="kinds"] [data-cs-preset-tag-change-after]')
        .textContent(),
    ).toBe("없음");
    await tagsCard.locator("[data-cs-preset-proposal-accept]").click();
    await expect.poll(async () => (await preset(made.id)).roles, step).toEqual(["reviewer"]);
    expect((await preset(made.id)).kinds).toBeUndefined();

    // The default templates: what they add is told first; five presets the first time (the notes and
    // the three drama recipes), none the second, and the result says what was made and skipped.
    expect(await view.locator("[data-cs-preset-templates-help]").textContent()).toContain(
      "캐릭터 시트",
    );
    await view.locator("[data-cs-preset-templates]").click();
    await expect.poll(async () => (await presets()).length, step).toBe(6);
    await expect.poll(() => view.locator("[data-cs-preset-row]").count(), step).toBe(6);
    const created = view.locator("[data-cs-preset-templates-note]");
    await created.waitFor(step);
    expect(await created.textContent()).toContain("5개를 넣었습니다");
    const recipe = (await presets()).find((entry) => entry.name === "캐릭터 시트 레시피");
    if (recipe === undefined) throw new Error("The recipe was not added.");
    expect(recipe).toMatchObject({ inline: false, kinds: ["character"], roles: ["producer"] });
    const recipeRow = view.locator(`[data-cs-preset-row="${recipe.id}"]`);
    await expect.poll(() => recipeRow.locator("[data-cs-preset-tag]").count(), step).toBe(2);
    expect(await recipeRow.locator("[data-cs-preset-tags]").textContent()).toContain("캐릭터");
    await view.locator("[data-cs-preset-templates]").click();
    await expect
      .poll(() => view.locator("[data-cs-preset-templates-note]").textContent(), step)
      .toContain("이미 다 있습니다");
    expect(await presets()).toHaveLength(6);

    // Delete through the confirm dialog.
    await row.click();
    await editor.waitFor(step);
    await editor.locator("[data-cs-preset-delete]").click();
    await page.locator("[data-cs-confirm-accept]").click();
    await expect
      .poll(async () => (await presets()).map((entry) => entry.id), step)
      .not.toContain(made.id);
    await expect.poll(() => row.count(), step).toBe(0);
    expect(await editor.count()).toBe(0);

    // A narrow center: the list, or the detail with its back button, inside the view.
    await page.setViewportSize({ width: 1500, height: 900 });
    const widthOf = async (): Promise<number> => {
      const box = await edgesOf(page, "[data-cs-preset-view]");
      return Math.round(box.right - box.left);
    };
    await expect
      .poll(async () => {
        const before = await widthOf();
        await page.waitForTimeout(200);
        return before === (await widthOf()) && before <= FOLD_WIDTH;
      }, step)
      .toBe(true);
    const list = view.locator("[data-cs-preset-list]");
    await expect.poll(() => list.isVisible(), step).toBe(true);
    const [note] = await presets();
    if (note === undefined) throw new Error("The notes are gone.");
    await view.locator(`[data-cs-preset-row="${note.id}"]`).click();
    const noteEditor = view.locator(`[data-cs-preset-editor="${note.id}"]`);
    // The editor's buttons come once the preset is read.
    await noteEditor.locator("[data-cs-preset-save]").waitFor(step);
    expect(await list.isVisible()).toBe(false);
    const box = await edgesOf(page, "[data-cs-preset-view]");
    const detail = await edgesOf(page, "[data-cs-preset-detail]");
    expect(detail.left).toBeGreaterThanOrEqual(box.left);
    expect(detail.right).toBeLessThanOrEqual(box.right);
    const save = await edgesOf(page, "[data-cs-preset-save]");
    expect(save.right).toBeLessThanOrEqual(box.right);
    await view.locator("[data-cs-preset-back]").click();
    await expect.poll(() => list.isVisible(), step).toBe(true);
    expect(await noteEditor.count()).toBe(0);

    // The page's only complaint is the refusal this test asked for (the name that is taken).
    expect(session.issues).toEqual([expect.stringContaining("status of 409")]);
  });
});
