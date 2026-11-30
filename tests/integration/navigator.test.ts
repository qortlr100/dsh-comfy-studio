// The navigator on a real dsh with the fake model: the state dots of a chat and its project
// (running, a finished turn not yet seen), a chat's rename and archive through its row menu
// (also of a chat that is still running, which dsh refuses until the user agrees to stop it),
// the conversation search (titles at once, message content from dsh's host after a pause), and
// the frame's tab strip with every view registered in an ordinary window.
// Spec: docs/archive/PLAN_3-6.md (the navigator) and the stage brief.

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeScript } from "../harness/llm.ts";
import {
  STEP_TIMEOUT_MS,
  TURN_TIMEOUT_MS,
  createProject,
  isTitleRequest,
  patchFile,
  removeTempFiles,
  seeText,
  send,
  sessionRows,
  turnOf,
  visibleChat,
  withChat,
} from "./chat-rig.ts";

afterEach(removeTempFiles);

const step = { timeout: STEP_TIMEOUT_MS };

/** How long the slow turns take: long enough to look at the row and to open another chat. */
const SLOW_MS = 6_000;

/** A word that is said in a chat but is in no title. */
const SAID = "quokka";
/** A word only the model's answer holds (no title has it). */
const ANSWERED = "wombat";
/** A Korean word, to see what the index's tokenizer does with it. */
const KOREAN = "무지개";

const TITLES: Readonly<Record<string, string>> = {
  slow: "Slow chat",
  other: "Other chat",
  hold: "Held chat",
  body: "Body chat",
};

/** Each turn is named by its prompt; the slow ones answer late. */
const script: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) {
    const asked = request.messages.at(-1)?.text ?? "";
    const name = /cs-turn:(\S+)/.exec(asked)?.[1] ?? "";
    return { text: TITLES[name] ?? "Some chat" };
  }
  const turn = turnOf(request);
  if (turn === "slow") return { text: "the slow reply", delayMs: SLOW_MS };
  if (turn === "hold") return { text: "the held reply", delayMs: 3 * SLOW_MS };
  if (turn === "body") return { text: `The ${ANSWERED} knows ${KOREAN} too.` };
  return { text: "the quick reply" };
};

/** The row of a chat in the navigator. */
function chatRow(page: Page, sessionId: string): Locator {
  return page.locator(`[data-cs-navigator] [data-cs-session-row="${sessionId}"]`);
}

/** The dot a chat row shows, or null. */
async function dotOf(page: Page, sessionId: string): Promise<string | null> {
  const dot = chatRow(page, sessionId).locator("[data-cs-session-dot]");
  return (await dot.count()) === 0 ? null : dot.getAttribute("data-cs-session-dot");
}

/** The dot a project row shows, or null. */
async function projectDotOf(page: Page, projectId: string): Promise<string | null> {
  const dot = page.locator(`[data-cs-project="${projectId}"] [data-cs-project-dot]`);
  return (await dot.count()) === 0 ? null : dot.getAttribute("data-cs-project-dot");
}

/** The active chat's id, once the navigator marks one. */
async function activeChat(page: Page): Promise<string> {
  let id: string | undefined;
  await expect
    .poll(async () => {
      id = (await sessionRows(page)).find((row) => row.active)?.id;
      return id;
    }, step)
    .toBeDefined();
  if (id === undefined) throw new Error("No chat is active.");
  return id;
}

/** Opens a chat row's menu and picks an item by its label. */
async function rowMenu(page: Page, sessionId: string, item: string): Promise<void> {
  const row = chatRow(page, sessionId);
  await row.hover();
  await row.locator("[data-cs-session-menu]").click();
  await page.getByRole("menuitem", { name: item }).click();
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function boxOf(page: Page, selector: string): Promise<Box> {
  return page.evaluate<Box>(
    `(() => {
      const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
    })()`,
  );
}

const inside = (inner: Box, outer: Box): boolean =>
  inner.left >= outer.left - 0.5 &&
  inner.right <= outer.right + 0.5 &&
  inner.top >= outer.top - 0.5 &&
  inner.bottom <= outer.bottom + 0.5;

test("chat rows show their state, are renamed, searched and archived", async () => {
  await withChat(
    script,
    async ({ session, page }) => {
      const project = await createProject(page);
      const projectId = project.id;

      // A running turn: the chat and its project show the running dot.
      await send(page, `cs-turn:slow tell me about the ${SAID}`);
      const slow = await activeChat(page);
      await expect.poll(() => dotOf(page, slow), step).toBe("ongoing");
      expect(await projectDotOf(page, projectId)).toBe("ongoing");
      expect(
        await chatRow(page, slow).locator("[data-cs-session-dot]").getAttribute("aria-label"),
      ).toBe("실행 중");

      // Another chat while the first finishes: the first shows the unread dot.
      await page.locator("[data-cs-navigator] [data-cs-new-chat]").first().click();
      await expect.poll(() => activeChat(page), step).not.toBe(slow);
      const other = await activeChat(page);
      await send(page, "cs-turn:other hello");
      await seeText(visibleChat(page), "the quick reply");
      await expect.poll(() => dotOf(page, slow), { timeout: TURN_TIMEOUT_MS }).toBe("done");
      expect(await projectDotOf(page, projectId)).toBe("done");
      expect(await dotOf(page, other)).toBeNull();

      // Opening it clears the dot.
      await page.locator(`[data-cs-navigator] [data-cs-session="${slow}"]`).click();
      await seeText(visibleChat(page), "the slow reply", STEP_TIMEOUT_MS);
      await expect.poll(() => dotOf(page, slow), step).toBeNull();
      expect(await projectDotOf(page, projectId)).toBeNull();

      // Rename through the row menu: the row takes the title, and dsh keeps it over a reload.
      await expect
        .poll(async () => (await sessionRows(page)).find((row) => row.id === slow)?.title, step)
        .toBe("Slow chat");
      await rowMenu(page, slow, "이름 바꾸기");
      const field = chatRow(page, slow).locator("[data-cs-session-rename]");
      await field.fill("Zebra talk");
      await field.press("Enter");
      await expect
        .poll(async () => (await sessionRows(page)).find((row) => row.id === slow)?.title, step)
        .toBe("Zebra talk");
      await page.reload({ waitUntil: "networkidle" });
      await expect
        .poll(async () => (await sessionRows(page)).find((row) => row.id === slow)?.title, step)
        .toBe("Zebra talk");

      // Search by title: a chat and a project, each opened by a click.
      const box = page.locator("[data-cs-nav-search]");
      await box.fill("zebra");
      const results = page.locator("[data-cs-nav-results]");
      await results.waitFor(step);
      expect(await page.locator("[data-cs-navigator] [data-cs-project]").count()).toBe(0);
      await page.locator(`[data-cs-nav-hit="${slow}"]`).waitFor(step);
      expect(await page.locator(`[data-cs-nav-hit="${other}"]`).count()).toBe(0);
      await box.fill(project.title.slice(0, 3));
      await page.locator(`[data-cs-nav-hit-project="${projectId}"]`).waitFor(step);
      // Escape returns to the list.
      await box.press("Escape");
      await results.waitFor({ state: "detached", ...step });
      expect(await box.inputValue()).toBe("");
      await page.locator(`[data-cs-navigator] [data-cs-session="${other}"]`).click();
      await expect.poll(() => activeChat(page), step).toBe(other);
      await box.fill("zebra");
      await page.locator(`[data-cs-nav-hit="${slow}"]`).click();
      await expect.poll(() => activeChat(page), step).toBe(slow);
      await results.waitFor({ state: "detached", ...step });

      // Search by what was said, with the index switched off (the patch of this test; our bundle
      // opens it): dsh refuses every content search. The box says so in one quiet line
      // (no toast, nothing in the console) and keeps the title matches.
      await box.fill(SAID);
      await page.locator("[data-cs-nav-search-unavailable]").waitFor(step);
      await page.locator("[data-cs-nav-search-empty]").waitFor(step);
      await box.fill("zebra");
      await page.locator("[data-cs-nav-search-unavailable]").waitFor(step);
      await page.locator(`[data-cs-nav-hit="${slow}"]`).waitFor(step);
      // A shell failure would have warned on the console (the toast's action reports there).
      expect(session.issues).toEqual([]);
      await page.locator("[data-cs-nav-search-clear]").click();
      await results.waitFor({ state: "detached", ...step });

      // Archive a quiet chat: it leaves the list.
      await page.locator(`[data-cs-navigator] [data-cs-session="${other}"]`).click();
      await expect.poll(() => activeChat(page), step).toBe(other);
      await rowMenu(page, slow, "보관");
      await chatRow(page, slow).waitFor({ state: "detached", ...step });

      // Archive a running chat: dsh refuses, the user agrees to stop it, and it leaves.
      await send(page, "cs-turn:hold wait for it");
      await expect.poll(() => dotOf(page, other), step).toBe("ongoing");
      await rowMenu(page, other, "보관");
      const dialog = page.getByRole("dialog", { name: "실행 중인 채팅을 보관할까요?" });
      await dialog.waitFor(step);
      await dialog.getByRole("button", { name: "멈추고 보관" }).click();
      await chatRow(page, other).waitFor({ state: "detached", ...step });
      expect(session.issues).toEqual([]);
    },
    { patches: [indexPatch("never")] },
  );
});

test("the frame's tab strip scrolls in an ordinary window, and the title and buttons hold", async () => {
  await withChat(script, async ({ session, page }) => {
    const project = await createProject(page);
    await page.setViewportSize({ width: 1500, height: 900 });
    const frame = `[data-cs-project-frame="${project.id}"]`;
    const strip = page.locator(`${frame} [data-cs-view-tabs]`);
    await strip.waitFor(step);
    const tabs = strip.locator('[role="tab"]');
    // The views of the bundle; more may come, and the strip has to hold them all.
    expect(await tabs.count()).toBeGreaterThanOrEqual(8);
    // The chat panel is open: the center is narrow (about 590px in this window). The panel takes
    // a moment to settle after the resize: wait until two readings agree.
    await visibleChat(page).waitFor(step);
    const frameWidth = async (): Promise<number> => {
      const box = await boxOf(page, frame);
      return Math.round(box.right - box.left);
    };
    let width = 0;
    await expect
      .poll(async () => {
        const before = width;
        width = await frameWidth();
        return width < 800 && width === before;
      }, step)
      .toBe(true);

    const frameBox = await boxOf(page, frame);
    const buttonsInside = async (): Promise<void> => {
      for (const button of ["[data-cs-undo]", "[data-cs-redo]", "[data-cs-open-chat]"]) {
        expect(inside(await boxOf(page, `${frame} ${button}`), frameBox)).toBe(true);
      }
      expect(inside(await boxOf(page, `${frame} [data-cs-view-tabs]`), frameBox)).toBe(true);
    };
    await buttonsInside();

    // A long title ends in an ellipsis at 40% of the bar; the views then outgrow the strip,
    // which scrolls instead of wrapping or pushing the buttons out of the frame.
    const title = page.locator(`${frame} [data-cs-project-title]`);
    const projectRow = page.locator(`[data-cs-navigator] [data-cs-project="${project.id}"]`);
    await projectRow.locator("[data-cs-project-menu]").click();
    await page.locator('[data-cs-action="rename"]').click();
    const rename = projectRow.locator("[data-cs-rename]");
    await rename.fill("A long project title ".repeat(6).trim());
    await rename.press("Enter");
    await expect
      .poll(() => title.evaluate((element) => element.scrollWidth - element.clientWidth), step)
      .toBeGreaterThan(0);
    const titleBox = await boxOf(page, `${frame} [data-cs-project-title]`);
    expect(titleBox.right - titleBox.left).toBeLessThanOrEqual(
      0.4 * (frameBox.right - frameBox.left) + 1,
    );
    await expect
      .poll(() => strip.evaluate((element) => element.scrollWidth - element.clientWidth), step)
      .toBeGreaterThan(0);
    await buttonsInside();

    // The keys walk the tabs; the selected one is scrolled into the strip.
    await tabs.first().focus();
    await page.keyboard.press("End");
    const last = tabs.last();
    expect(await last.getAttribute("aria-selected")).toBe("true");
    await expect
      .poll(async () => {
        const tab = await last.boundingBox();
        const shown = await strip.boundingBox();
        return tab !== null && shown !== null && tab.x + tab.width <= shown.x + shown.width + 1;
      }, step)
      .toBe(true);
    expect(await strip.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    await page.keyboard.press("ArrowRight");
    expect(await tabs.first().getAttribute("aria-selected")).toBe("true");
    await expect.poll(() => strip.evaluate((element) => element.scrollLeft), step).toBe(0);
    await page.keyboard.press("ArrowLeft");
    expect(await last.getAttribute("aria-selected")).toBe("true");
    expect(session.issues).toEqual([]);
  });
});

/** A test-only overlay over the bundle's message index row: the mirror image of its setting. */
function indexPatch(openAt: "never"): string {
  return patchFile(
    [{ id: "session-query-sqlite", config: { path: ":memory:", openAt } }],
    "search.patch.yml",
  );
}

test("with our bundle's own configuration, the box finds what was said and answered", async () => {
  await withChat(script, async ({ dsh, session, page }) => {
    await createProject(page);
    // No search yet: the index file is made at the first search, in the dsh home.
    const indexFile = join(dsh.home.dshHome, "session-search.db");
    expect(existsSync(indexFile)).toBe(false);
    await send(page, `cs-turn:body tell me about the ${SAID}`);
    await seeText(visibleChat(page), ANSWERED);
    const chat = await activeChat(page);
    await expect
      .poll(async () => (await sessionRows(page)).find((row) => row.id === chat)?.title, step)
      .toBe("Body chat");

    const box = page.locator("[data-cs-nav-search]");
    // Content only: the row has the chat's title, its project and the snippet. The host
    // indexes the log as it is written; under load the first search can come before the
    // turn's messages are in, so the box asks again until they are.
    const snippet = page.locator(`[data-cs-nav-hit="${chat}"] [data-cs-nav-hit-snippet]`);
    await expect
      .poll(
        async () => {
          await box.fill("");
          await box.fill(SAID);
          await page.locator("[data-cs-nav-search-empty], [data-cs-nav-hit]").first().waitFor(step);
          return snippet.count();
        },
        { timeout: TURN_TIMEOUT_MS },
      )
      .toBe(1);
    expect(await snippet.textContent()).toContain(SAID);
    expect(await page.locator(`[data-cs-nav-hit="${chat}"]`).textContent()).toContain("Body chat");
    expect(await page.locator("[data-cs-nav-search-unavailable]").count()).toBe(0);
    expect(existsSync(indexFile)).toBe(true);
    // A word only the model's answer holds, and a Korean one in the same answer.
    for (const word of [ANSWERED, KOREAN]) {
      await box.fill(word);
      await expect
        .poll(
          () => page.locator(`[data-cs-nav-hit="${chat}"] [data-cs-nav-hit-snippet]`).count(),
          step,
        )
        .toBe(1);
      expect(await page.locator("[data-cs-nav-search-unavailable]").count()).toBe(0);
    }
    // Tokens, not substrings (dsh's unicode61 tokenizer): part of a Korean word finds nothing.
    await box.fill(KOREAN.slice(0, 2));
    await page.locator("[data-cs-nav-search-empty]").waitFor(step);
    expect(await page.locator("[data-cs-nav-hit]").count()).toBe(0);
    // A word that is nowhere: the empty state, and still no "unavailable" line.
    await box.fill("xyzzyplugh");
    await page.locator("[data-cs-nav-search-empty]").waitFor(step);
    expect(await page.locator("[data-cs-nav-hit]").count()).toBe(0);
    expect(await page.locator("[data-cs-nav-search-unavailable]").count()).toBe(0);
    // A title match the host also returns (the prompt names the turn "body") gets the
    // snippet, not a second row.
    await box.fill("body");
    await expect
      .poll(
        () => page.locator(`[data-cs-nav-hit="${chat}"] [data-cs-nav-hit-snippet]`).count(),
        step,
      )
      .toBe(1);
    expect(await page.locator(`[data-cs-nav-hit="${chat}"]`).count()).toBe(1);
    await page.locator(`[data-cs-nav-hit="${chat}"]`).click();
    await page.locator("[data-cs-nav-results]").waitFor({ state: "detached", ...step });
    expect(session.issues).toEqual([]);
  });
});
