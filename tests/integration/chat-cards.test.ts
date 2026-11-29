// The chat cards (@cs/ui-chat-cards, stage 3-4, docs/archive/PLAN_3-4.md) on a real dsh with the
// fake model: a `run` tool's call shows as a result card in place of dsh's generic row; a
// `propose` tool's call shows as a proposal card while the turn runs and, once the turn closes
// and dsh folds its steps, in the turn's tail with its buttons; 승인 deletes the asset and 거절
// keeps it, each card then says which; a reload draws the finished turns' cards from the state.

import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeScript } from "../harness/llm.ts";
import {
  DSH_CHAT,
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
import type { ListedProject } from "./chat-rig.ts";
import { PNG_BLUE_BASE64, PNG_RED_BASE64, uploadAsset } from "./gallery-rig.ts";

afterEach(removeTempFiles);

const TAG_TOOL = "cs_asset_tag";
const DELETE_TOOL = "cs_asset_delete";
/** How long the fake model holds its answer after the delete call, so the open turn can be seen. */
const HOLD_MS = 3_000;

interface WireStateBody {
  components: {
    proj: {
      proposals: Record<string, { id: string; status: string; turn: string | null }>;
    };
    asset: { items: Record<string, unknown> };
  };
}

function stateOf(page: Page, project: ListedProject): Promise<WireStateBody> {
  return page.evaluate<WireStateBody>(
    `fetch("/api/cs/state?project=${project.id}").then((response) => response.json())`,
  );
}

/** The Korean label of an operation, as the view API lists it. */
async function labelOf(page: Page, operation: string): Promise<string> {
  const list = await page.evaluate<{ name: string; label?: string }[]>(
    `fetch("/api/cs/operations").then((response) => response.json())`,
  );
  const label = list.find((entry) => entry.name === operation)?.label;
  if (label === undefined) throw new Error(`${operation} has no label.`);
  return label;
}

/** The proposal card of a proposal in a turn's tail. */
function tailCard(chat: Locator, proposal: string): Locator {
  return chat.locator(`[data-cs-turn-tail] [data-cs-proposal="${proposal}"]`);
}

/** The proposal the state lists that is not among `known`. */
async function newProposal(
  page: Page,
  project: ListedProject,
  known: readonly string[],
): Promise<{ id: string; status: string; turn: string | null }> {
  const { proposals } = (await stateOf(page, project)).components.proj;
  const fresh = Object.values(proposals).filter((proposal) => !known.includes(proposal.id));
  const [proposal] = fresh;
  if (fresh.length !== 1 || proposal === undefined) {
    throw new Error(`Expected one new proposal, got ${String(fresh.length)}.`);
  }
  return proposal;
}

test("our tool calls are cards in the chat, and a proposal is decided from its card", async () => {
  let red = "";
  let blue = "";
  const script: FakeScript = (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Card chat" };
    const turn = turnOf(request);
    if (turn === "tag") {
      return afterTool(request)
        ? { text: "tagged the red one", delayMs: HOLD_MS }
        : {
            toolCalls: [
              {
                name: TAG_TOOL,
                arguments: { inputs: { asset: [red] }, add: ["hero"], reason: "file it" },
              },
            ],
          };
    }
    if (turn === "delete-red") {
      return afterTool(request)
        ? { text: "asked to delete red", delayMs: HOLD_MS }
        : {
            toolCalls: [
              {
                name: DELETE_TOOL,
                arguments: { inputs: { asset: [red] }, reason: "the red one is a duplicate" },
              },
            ],
          };
    }
    if (turn === "delete-blue") {
      return afterTool(request)
        ? { text: "asked to delete blue" }
        : {
            toolCalls: [
              {
                name: DELETE_TOOL,
                arguments: { inputs: { asset: [blue] }, reason: "the blue one is a duplicate" },
              },
            ],
          };
    }
    return { text: "plain reply" };
  };

  await withChat(script, async ({ session, page }) => {
    const project = await createProject(page);
    const chat = visibleChat(page);
    red = await uploadAsset(page, project.id, "red.png", PNG_RED_BASE64);
    blue = await uploadAsset(page, project.id, "blue.png", PNG_BLUE_BASE64);
    const tagLabel = await labelOf(page, "asset.tag");
    const deleteLabel = await labelOf(page, "asset.delete");

    // Turn 1: a `run` tool. While the turn runs (dsh draws its steps flat then), its call is a
    // result card, and dsh's generic row is not drawn for it.
    await send(page, "cs-turn:tag file the red picture");
    const result = chat.locator(`[data-cs-tool="${TAG_TOOL}"] [data-cs-card="result"]`);
    await result.waitFor({ timeout: STEP_TIMEOUT_MS });
    await expect.poll(() => result.getAttribute("data-cs-card-status")).toBe("done");
    // The card reads the record from the state once the feed has read it after the call.
    await expect.poll(() => result.getAttribute("data-cs-card-live")).toBe("true");
    expect(await result.textContent()).toContain(tagLabel);
    expect(await result.textContent()).toContain("끝남");
    expect(await chat.locator(DSH_CHAT.toolCall(TAG_TOOL)).count()).toBe(0);
    await seeText(chat, "tagged the red one");
    await waitIdle(page);
    // The closed turn folds its steps away; the card is still there (hidden), and no generic row.
    expect(await chat.locator(`[data-cs-tool="${TAG_TOOL}"]`).count()).toBe(1);
    expect(await chat.locator(DSH_CHAT.toolCall(TAG_TOOL)).count()).toBe(0);
    // A turn without proposals or outputs has no tail of ours.
    expect(await chat.locator("[data-cs-turn-tail]").count()).toBe(0);

    // Turn 2: a `propose` tool. While the turn runs, the tool view is the proposal card and no
    // tail is drawn.
    await send(page, "cs-turn:delete-red remove the red picture");
    const live = chat.locator(`[data-cs-tool="${DELETE_TOOL}"] [data-cs-card="proposal"]`);
    await live.waitFor({ timeout: STEP_TIMEOUT_MS });
    await expect.poll(() => live.getAttribute("data-cs-proposal-status")).toBe("pending");
    expect(await chat.locator("[data-cs-turn-tail]").count()).toBe(0);
    await seeText(chat, "asked to delete red");
    await waitIdle(page);
    const first = await newProposal(page, project, []);
    expect(first.status).toBe("pending");
    expect((await stateOf(page, project)).components.asset.items).toHaveProperty(red);

    // After the turn the card is in the tail, under the turn the proposal names.
    const redCard = tailCard(chat, first.id);
    await redCard.waitFor({ timeout: STEP_TIMEOUT_MS });
    expect(first.turn).not.toBeNull();
    expect(
      await chat
        .locator(`[data-cs-turn-tail="${String(first.turn)}"] [data-cs-proposal="${first.id}"]`)
        .count(),
    ).toBe(1);
    expect(await redCard.textContent()).toContain(deleteLabel);
    expect(await redCard.textContent()).toContain("the red one is a duplicate");
    expect(await redCard.locator(`[data-cs-card-asset="${red}"]`).count()).toBe(1);
    const accept = redCard.locator("[data-cs-proposal-accept]");
    expect(await accept.isEnabled()).toBe(true);
    expect(await redCard.locator("[data-cs-proposal-reject]").isEnabled()).toBe(true);

    // 승인: the asset leaves the library and the card says so, without buttons.
    await accept.click();
    await expect
      .poll(async () => Object.keys((await stateOf(page, project)).components.asset.items), {
        timeout: STEP_TIMEOUT_MS,
      })
      .not.toContain(red);
    await expect
      .poll(() => redCard.getAttribute("data-cs-proposal-status"), { timeout: STEP_TIMEOUT_MS })
      .toBe("accepted");
    expect(await redCard.textContent()).toContain("승인됨");
    expect(
      await redCard.locator("[data-cs-proposal-accept], [data-cs-proposal-reject]").count(),
    ).toBe(0);

    // Turn 3: another proposal, rejected. The asset stays.
    await send(page, "cs-turn:delete-blue remove the blue picture");
    await seeText(chat, "asked to delete blue");
    await waitIdle(page);
    const second = await newProposal(page, project, [first.id]);
    const blueCard = tailCard(chat, second.id);
    await blueCard.waitFor({ timeout: STEP_TIMEOUT_MS });
    await blueCard.locator("[data-cs-proposal-reject]").click();
    await expect
      .poll(() => blueCard.getAttribute("data-cs-proposal-status"), { timeout: STEP_TIMEOUT_MS })
      .toBe("rejected");
    expect(await blueCard.textContent()).toContain("거절됨");
    expect(await blueCard.locator("[data-cs-proposal-accept]").count()).toBe(0);
    const after = await stateOf(page, project);
    expect(after.components.asset.items).toHaveProperty(blue);
    expect(after.components.proj.proposals[second.id]?.status).toBe("rejected");

    // A reload draws the finished turns' cards from the state as it is now. The operation list,
    // and with it the tool views' registrations, can come after the conversation's first paint;
    // the views take their keys in the conversation already on screen.
    await page.reload({ waitUntil: "networkidle" });
    const reloaded = visibleChat(page);
    await seeText(reloaded, "asked to delete blue", STEP_TIMEOUT_MS);
    const redAgain = tailCard(reloaded, first.id);
    const blueAgain = tailCard(reloaded, second.id);
    await redAgain.waitFor({ timeout: STEP_TIMEOUT_MS });
    await blueAgain.waitFor({ timeout: STEP_TIMEOUT_MS });
    await expect
      .poll(() => redAgain.getAttribute("data-cs-proposal-status"), { timeout: STEP_TIMEOUT_MS })
      .toBe("accepted");
    expect(await blueAgain.getAttribute("data-cs-proposal-status")).toBe("rejected");
    expect(await reloaded.locator("[data-cs-turn-tail] [data-cs-proposal-accept]").count()).toBe(0);
    // Every call of ours is our view again, folded away with its turn; no generic row is left.
    await expect
      .poll(() => reloaded.locator(`[data-cs-tool^="cs_asset_"]`).count(), {
        timeout: STEP_TIMEOUT_MS,
      })
      .toBe(3);
    expect(await reloaded.locator(DSH_CHAT.toolCall(DELETE_TOOL)).count()).toBe(0);

    expect(session.issues).toEqual([]);
  });
});
