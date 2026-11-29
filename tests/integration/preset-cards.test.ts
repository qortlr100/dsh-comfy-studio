// The preset chat cards (@cs/ui-preset, stage 3-6, docs/archive/PLAN_3-6.md "프리셋") on a real dsh with
// the fake model: an agent's `cs_preset_update` on a preset with auto-improve off is a proposal
// card in the tool row while the turn runs and in the turn's tail after it, with 승인 / 거절;
// 승인 changes the preset and the card says so. The same call on a preset with auto-improve on
// applies at once, and its card says 자동 적용됨 without buttons. Two calls of one turn with the
// same note each show the proposal their own result names (its meta), before and after a reload.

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

afterEach(removeTempFiles);

const step = { timeout: STEP_TIMEOUT_MS };
const TOOL = "cs_preset_update";
/** How long the fake model holds its answer after the call, so the open turn can be seen. */
const HOLD_MS = 3_000;

interface WirePreset {
  id: string;
  content: string;
}

interface WireProposal {
  id: string;
  preset: string | null;
  status: string;
  session: string | null;
  turn: string | null;
  note: string;
  edits?: { old_text: string; new_text: string }[];
}

function getJson<T>(page: Page, path: string): Promise<T> {
  return page.evaluate<T>(`fetch(${JSON.stringify(path)}).then((response) => response.json())`);
}

function postJson<T>(page: Page, path: string, body: unknown): Promise<T> {
  return page.evaluate<T>(
    `fetch(${JSON.stringify(path)}, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: ${JSON.stringify(JSON.stringify(body))},
    }).then((response) => response.json())`,
  );
}

const FOX = "Use red fur.\n";
const OWL = "Owls are round.\n";

/** The note both calls of the "twin" turn carry: only the proposal id tells their cards apart. */
const TWIN_NOTE = "the user asked for both";
/** The two edits of the "twin" turn, in call order, on the fox preset as accepted in turn 1. */
const TWIN_EDITS = [
  { old_text: "Use", new_text: "Paint" },
  { old_text: "fur", new_text: "coat" },
];

const CALLS: Record<string, { name: string; arguments: Record<string, unknown> }[]> = {
  fox: [
    {
      name: TOOL,
      arguments: {
        preset: "Fox rules",
        edits: [{ old_text: "red fur", new_text: "orange fur" }],
        note: "the user corrected the colour",
      },
    },
  ],
  owl: [
    {
      name: TOOL,
      arguments: {
        preset: "Owl notes",
        edits: [{ old_text: "round", new_text: "fluffy" }],
        note: "confirmed on the last picture",
      },
    },
  ],
  twin: TWIN_EDITS.map((edit) => ({
    name: TOOL,
    arguments: { preset: "Fox rules", edits: [edit], note: TWIN_NOTE },
  })),
};

const script: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) return { text: "Preset card chat" };
  const turn = turnOf(request);
  if (typeof turn !== "string") return { text: "plain reply" };
  if (afterTool(request)) return { text: `called it (${turn})`, delayMs: HOLD_MS };
  const calls = CALLS[turn];
  return calls === undefined ? { text: `nothing to do (${turn})` } : { toolCalls: calls };
};

/** The proposal ids the preset tool rows name in their result meta, in the chat's order. */
function metaIds(chat: Locator): Promise<(string | null)[]> {
  return chat
    .locator(`[data-cs-preset-tool="${TOOL}"]`)
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-cs-preset-meta")));
}

/** The card of a proposal in a turn's tail. */
function tailCard(chat: Locator, proposal: string): Locator {
  return chat.locator(`[data-cs-preset-tail] [data-cs-preset-proposal="${proposal}"]`);
}

test("a preset proposal is a card in the chat, decided there; an auto-applied edit says so", async () => {
  await withChat(script, async ({ session, page }) => {
    await createProject(page);
    const chat = visibleChat(page);
    const fox = await postJson<WirePreset>(page, "/api/cs/preset", {
      name: "Fox rules",
      content: FOX,
    });
    const owl = await postJson<WirePreset>(page, "/api/cs/preset", {
      name: "Owl notes",
      content: OWL,
      auto_improve: true,
    });
    const preset = (id: string): Promise<WirePreset> =>
      getJson<WirePreset>(page, `/api/cs/preset?id=${id}`);
    const proposals = (): Promise<WireProposal[]> =>
      getJson<WireProposal[]>(page, "/api/cs/preset/proposals");

    // Turn 1, auto-improve off: while the turn runs, the tool row is the proposal card with the
    // change and the buttons, and the preset is as it was.
    await send(page, "cs-turn:fox fix the colour");
    const live = chat.locator(`[data-cs-preset-tool="${TOOL}"] [data-cs-preset-proposal]`);
    await live.waitFor(step);
    await expect
      .poll(() => live.getAttribute("data-cs-preset-proposal-status"), step)
      .toBe("pending");
    expect(await live.textContent()).toContain("the user corrected the colour");
    expect(await live.locator("[data-cs-preset-edit-old]").textContent()).toBe("red fur");
    expect(await live.locator("[data-cs-preset-edit-new]").textContent()).toBe("orange fur");
    expect(await live.locator("[data-cs-preset-proposal-accept]").isEnabled()).toBe(true);
    expect(await chat.locator("[data-cs-preset-tail]").count()).toBe(0);
    expect((await preset(fox.id)).content).toBe(FOX);
    await seeText(chat, "called it (fox)");
    await waitIdle(page);

    const [first] = await proposals();
    if (first === undefined) throw new Error("No proposal was made.");
    expect(first).toMatchObject({ preset: fox.id, status: "pending" });
    // The in-turn card is the proposal the call's result names (its meta), the one the route has.
    expect(await live.getAttribute("data-cs-preset-proposal")).toBe(first.id);
    expect(await metaIds(chat)).toEqual([first.id]);

    // After the turn the card is in the tail of the turn the proposal names, still with buttons.
    const foxCard = tailCard(chat, first.id);
    await foxCard.waitFor(step);
    expect(
      await chat
        .locator(
          `[data-cs-preset-tail="${String(first.turn)}"] [data-cs-preset-proposal="${first.id}"]`,
        )
        .count(),
    ).toBe(1);
    const accept = foxCard.locator("[data-cs-preset-proposal-accept]");
    expect(await accept.isEnabled()).toBe(true);
    expect(await foxCard.locator("[data-cs-preset-proposal-reject]").isEnabled()).toBe(true);

    // 승인: the preset changes and the card says so, without buttons.
    await accept.click();
    await expect.poll(async () => (await preset(fox.id)).content, step).toBe("Use orange fur.\n");
    await expect
      .poll(() => foxCard.getAttribute("data-cs-preset-proposal-status"), step)
      .toBe("accepted");
    expect(await foxCard.textContent()).toContain("승인됨");
    expect(
      await foxCard
        .locator("[data-cs-preset-proposal-accept], [data-cs-preset-proposal-reject]")
        .count(),
    ).toBe(0);

    // Turn 2, auto-improve on: the edit applies at once and the card says 자동 적용됨, no buttons.
    await send(page, "cs-turn:owl note the fur");
    await seeText(chat, "called it (owl)");
    await waitIdle(page);
    await expect.poll(async () => (await preset(owl.id)).content, step).toBe("Owls are fluffy.\n");
    const automatic = (await proposals()).find((entry) => entry.preset === owl.id);
    if (automatic === undefined) throw new Error("The automatic change left no record.");
    expect(automatic.status).toBe("auto");
    const owlCard = tailCard(chat, automatic.id);
    await owlCard.waitFor(step);
    expect(await owlCard.getAttribute("data-cs-preset-proposal-status")).toBe("auto");
    expect(await owlCard.textContent()).toContain("자동 적용됨");
    expect(await owlCard.locator("[data-cs-preset-edit-new]").textContent()).toBe("fluffy");
    expect(
      await owlCard
        .locator("[data-cs-preset-proposal-accept], [data-cs-preset-proposal-reject]")
        .count(),
    ).toBe(0);
    // The first card is unchanged by the second turn.
    expect(await foxCard.getAttribute("data-cs-preset-proposal-status")).toBe("accepted");

    // Turn 3: two calls in one turn, same preset, same note, different edits. Each tool row is
    // the card of the proposal its own call stored, with its own change, while the turn runs.
    await send(page, "cs-turn:twin do both");
    const twinRows = chat.locator(`[data-cs-preset-tool="${TOOL}"]`);
    await expect.poll(() => twinRows.count(), step).toBe(4);
    const twinsNow = async (): Promise<WireProposal[]> =>
      (await proposals()).filter((entry) => entry.note === TWIN_NOTE);
    await expect.poll(async () => (await twinsNow()).length, step).toBe(2);
    const twins = await twinsNow();
    const idOf = (oldText: string): string => {
      const found = twins.find((entry) => entry.edits?.[0]?.old_text === oldText);
      if (found === undefined) throw new Error(`No proposal edits "${oldText}".`);
      expect(found).toMatchObject({ preset: fox.id, status: "pending" });
      return found.id;
    };
    const twinIds = TWIN_EDITS.map((edit) => idOf(edit.old_text));
    expect(new Set(twins.map((entry) => entry.turn)).size).toBe(1);
    await expect.poll(() => metaIds(chat), step).toEqual([first.id, automatic.id, ...twinIds]);
    for (const [index, edit] of TWIN_EDITS.entries()) {
      const id = twinIds[index] ?? "";
      const card = chat.locator(`[data-cs-preset-meta="${id}"] [data-cs-preset-proposal]`);
      await expect.poll(() => card.count(), step).toBe(1);
      expect(await card.getAttribute("data-cs-preset-proposal")).toBe(id);
      expect(await card.locator("[data-cs-preset-edit-old]").textContent()).toBe(edit.old_text);
      expect(await card.locator("[data-cs-preset-edit-new]").textContent()).toBe(edit.new_text);
      expect(await card.textContent()).toContain(TWIN_NOTE);
    }
    await seeText(chat, "called it (twin)");
    await waitIdle(page);
    for (const id of twinIds) await tailCard(chat, id).waitFor(step);

    // A reload draws the cards again from the routes: the tails, and the tool rows (folded away
    // with their turns), each by the proposal id its result meta names in the session log.
    await page.reload({ waitUntil: "networkidle" });
    const reloaded = visibleChat(page);
    await seeText(reloaded, "called it (twin)", STEP_TIMEOUT_MS);
    await expect.poll(() => metaIds(reloaded), step).toEqual([first.id, automatic.id, ...twinIds]);
    for (const id of [first.id, automatic.id, ...twinIds]) {
      await expect
        .poll(
          () =>
            reloaded
              .locator(`[data-cs-preset-meta="${id}"] [data-cs-preset-proposal="${id}"]`)
              .count(),
          step,
        )
        .toBe(1);
    }
    await tailCard(reloaded, first.id).waitFor(step);
    await tailCard(reloaded, automatic.id).waitFor(step);
    expect(await tailCard(reloaded, first.id).getAttribute("data-cs-preset-proposal-status")).toBe(
      "accepted",
    );
    for (const id of [first.id, automatic.id, ...twinIds]) {
      await expect
        .poll(
          () =>
            reloaded
              .locator(`[data-cs-preset-tool="${TOOL}"] [data-cs-preset-proposal="${id}"]`)
              .count(),
          step,
        )
        .toBe(1);
    }

    expect(session.issues).toEqual([]);
  });
});
