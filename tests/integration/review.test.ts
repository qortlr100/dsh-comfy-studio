// Review verdicts (@cs/review and its card in @cs/ui-chat-cards, stage 8-0, docs/archive/PLAN_8-0.md) on a
// real dsh with the fake model: the agent's cs_review_submit draws the review card (overall verdict,
// counts, the root-stage tags) and its open rejections reach the agent's project summary by stage;
// the card's 해결됨으로 표시 resolves one as the user; the agent's cs_review_resolve only proposes until
// the user accepts; a later review that passes a target clears its rejection and the first card says
// that target was covered by a later review.

import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  STEP_TIMEOUT_MS,
  TURN_TIMEOUT_MS,
  afterTool,
  agentRequests,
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
import { PNG_RED_BASE64, uploadAsset } from "./gallery-rig.ts";

afterEach(removeTempFiles);

const step = { timeout: STEP_TIMEOUT_MS };
const turnStep = { timeout: TURN_TIMEOUT_MS };

const SUBMIT_TOOL = "cs_review_submit";
const RESOLVE_TOOL = "cs_review_resolve";
const STATE_TOOL = "cs_proj_state";

interface TargetState {
  target: string;
  review: string;
  verdict: string;
  resolved_by?: string;
}

interface ReviewStateBody {
  components: {
    review?: {
      reviews: Array<{ id: string; verdict: string }>;
      targets: Record<string, TargetState>;
    };
    proj: { proposals: Record<string, { id: string; operation: string; status: string }> };
  };
}

/**
 * The key `ReviewSlice.targets` holds a target under: `targetKey` of `@cs/review/types` (a prefix and the lower-cased
 * stored form). Written out here because the root program does not depend on `@cs/review`; a drift fails the lookups.
 */
function keyOf(target: string): string {
  return `t:${target.toLowerCase()}`;
}

function stateOf(page: Page, project: ListedProject): Promise<ReviewStateBody> {
  return page.evaluate<ReviewStateBody>(
    `fetch("/api/cs/state?project=${project.id}").then((response) => response.json())`,
  );
}

/** The project summary the agent got from the last `cs_proj_state` call of a turn. */
function summaryOf(request: FakeRequest | undefined): Record<string, unknown> {
  const text = request?.messages.findLast((message) => message.role === "tool")?.text;
  if (text === undefined) throw new Error("The turn has no tool result.");
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null) throw new Error("The summary is not an object.");
  return Object.fromEntries(Object.entries(value));
}

/** Unfold a finished turn's steps until `target` shows (dsh folds them when the turn closes). */
async function unfoldTurnProcess(
  chat: Locator,
  turnNumber: number,
  target: Locator,
): Promise<void> {
  const toggle = chat.locator(`button[data-turn-process="${String(turnNumber)}"]`);
  await toggle.waitFor(step);
  await expect
    .poll(async () => {
      if ((await toggle.getAttribute("data-open")) !== "true") await toggle.click(step);
      const groups = await chat
        .locator(
          `[data-chat-turn="${String(turnNumber)}"][data-step-process] button[data-process-activity][aria-expanded="false"]`,
        )
        .all();
      for (const button of groups) {
        if (await button.isVisible()) await button.click(step);
      }
      return await target.isVisible();
    }, turnStep)
    .toBe(true);
}

const directionIssue = {
  severity: "major",
  category: "framing",
  detail: "The shot list asks for a close-up; this is a wide shot.",
  fix: "Regenerate it as a close-up.",
  root_stage: "direction",
};

const productionIssue = {
  severity: "critical",
  category: "anatomy",
  detail: "The left hand has six fingers.",
  root_stage: "production",
};

/** A turn that calls one tool, then answers `done`. */
function toolTurn(request: FakeRequest, name: string, args: object, done: string): FakeReply {
  return afterTool(request) ? { text: done } : { toolCalls: [{ name, arguments: { ...args } }] };
}

test("a review is a card, its open rejections reach the agent, and they are resolved or passed", async () => {
  let asset = "";
  const script: FakeScript = (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Review chat" };
    const turn = turnOf(request) ?? "";
    if (turn === "submit") {
      return toolTurn(
        request,
        SUBMIT_TOOL,
        {
          summary: "Shot one misses the shot list.",
          items: [
            { target: "Opening title", verdict: "pass" },
            { target: `cs:asset/${asset}`, verdict: "fail", issues: [directionIssue] },
            { target: "Shot 3", verdict: "fail", issues: [productionIssue] },
            { target: "Shot 2", verdict: "needs_human", note: "Is the colour on brand?" },
          ],
          reason: "check the first cut",
        },
        "review recorded",
      );
    }
    if (turn.startsWith("state")) return toolTurn(request, STATE_TOOL, {}, `read ${turn}`);
    if (turn === "resolve") {
      return toolTurn(
        request,
        RESOLVE_TOOL,
        { targets: ["Shot 2"], reason: "the user said the colour is fine" },
        "resolution proposed",
      );
    }
    if (turn === "again") {
      return toolTurn(
        request,
        SUBMIT_TOOL,
        {
          items: [{ target: "shot 3", verdict: "pass", note: "Five fingers now." }],
          reason: "the hand was redone",
        },
        "second review recorded",
      );
    }
    return { text: "plain reply" };
  };

  await withChat(script, async ({ llm, session, page }) => {
    const project = await createProject(page);
    const chat = visibleChat(page);
    asset = await uploadAsset(page, project.id, "shot1.png", PNG_RED_BASE64);
    const assetKey = keyOf(`cs:asset/${asset}`);

    // (a) Turn 1: the review. Its card shows the overall verdict, the counts and the stage tags.
    await send(page, "cs-turn:submit review the first cut");
    const card = chat.locator(`[data-cs-tool="${SUBMIT_TOOL}"] [data-cs-card="review"]`).first();
    // The turn may close and fold its steps before the card is seen: attributes and text are read
    // from the folded card, and the steps are unfolded only for a click.
    await card.waitFor({ ...step, state: "attached" });
    expect(await card.getAttribute("data-cs-review-verdict")).toBe("fail");
    await expect.poll(() => card.textContent()).toContain("통과 1 · 반려 2 · 사람 확인 1");
    expect(await card.textContent()).toContain("Shot one misses the shot list.");
    const assetRow = card.locator(`[data-cs-review-item="cs:asset/${asset}"]`);
    expect(await assetRow.getAttribute("data-cs-review-item-verdict")).toBe("fail");
    expect(await assetRow.locator('[data-cs-review-stage="direction"]').textContent()).toBe("연출");
    expect(await card.locator('[data-cs-review-stage="production"]').count()).toBe(1);
    expect(await assetRow.textContent()).toContain("Regenerate it as a close-up.");
    // A reference the state holds opens its view; plain text does not.
    expect(
      await assetRow
        .locator("[data-cs-review-open-target]")
        .getAttribute("data-cs-review-open-target"),
    ).toBe("cs-gallery");
    expect(
      await card.locator('[data-cs-review-item="Shot 3"] [data-cs-review-open-target]').count(),
    ).toBe(0);
    await expect.poll(() => assetRow.getAttribute("data-cs-review-mark"), step).toBe("open");
    expect(
      await card
        .locator('[data-cs-review-item="Opening title"]')
        .getAttribute("data-cs-review-mark"),
    ).toBe("settled");
    await seeText(chat, "review recorded");
    await waitIdle(page);

    const first = (await stateOf(page, project)).components.review;
    const firstReview = first?.reviews[0]?.id ?? "";
    expect(first?.reviews.map((review) => review.verdict)).toEqual(["fail"]);
    expect(first?.targets[assetKey]).toMatchObject({ verdict: "fail", review: firstReview });
    expect(first?.targets[keyOf("shot 2")]).toMatchObject({ verdict: "needs_human" });

    await send(page, "cs-turn:state1 what is open");
    await seeText(chat, "read state1");
    await waitIdle(page);
    const summary1 = summaryOf(agentRequests(llm, "state1").at(-1));
    expect(summary1["open_review_issues"]).toEqual({
      direction: [`cs:asset/${asset}`],
      production: ["Shot 3"],
    });
    expect(summary1["needs_human_reviews"]).toEqual({ targets: ["Shot 2"] });

    // (b) 해결됨으로 표시 on the card resolves the direction rejection as the user.
    const resolveButton = assetRow.locator("[data-cs-review-resolve]");
    await unfoldTurnProcess(chat, 1, resolveButton);
    await resolveButton.click(step);
    await expect.poll(() => assetRow.getAttribute("data-cs-review-mark"), step).toBe("resolved");
    expect(await assetRow.locator("[data-cs-review-resolve]").count()).toBe(0);
    expect(await assetRow.textContent()).toContain("해결됨");
    const afterUser = (await stateOf(page, project)).components.review;
    expect(afterUser?.targets[assetKey]?.resolved_by).toBeDefined();

    await send(page, "cs-turn:state2 what is open now");
    await seeText(chat, "read state2");
    await waitIdle(page);
    const summary2 = summaryOf(agentRequests(llm, "state2").at(-1));
    expect(summary2["open_review_issues"]).toEqual({ production: ["Shot 3"] });

    // (c) The agent's resolve is a proposal: nothing is resolved until the user accepts it.
    await send(page, "cs-turn:resolve the colour is fine");
    await seeText(chat, "resolution proposed");
    await waitIdle(page);
    const proposals = Object.values((await stateOf(page, project)).components.proj.proposals);
    const proposal = proposals.find((entry) => entry.operation === "review.resolve");
    expect(proposal?.status).toBe("pending");
    expect(
      (await stateOf(page, project)).components.review?.targets[keyOf("shot 2")]?.resolved_by,
    ).toBe(undefined);
    const proposalCard = chat.locator(
      `[data-cs-turn-tail] [data-cs-proposal="${proposal?.id ?? ""}"]`,
    );
    await proposalCard.waitFor(step);
    expect(await proposalCard.textContent()).toContain("Shot 2");
    await proposalCard.locator("[data-cs-proposal-accept]").click(step);
    await expect
      .poll(
        async () =>
          (await stateOf(page, project)).components.review?.targets[keyOf("shot 2")]?.resolved_by,
        step,
      )
      .toBeDefined();

    // (d) A later review that passes Shot 3 clears the last open rejection; the first card says a later
    // review covered that target.
    await send(page, "cs-turn:again check shot 3 again");
    await seeText(chat, "second review recorded");
    await waitIdle(page);
    const finalState = (await stateOf(page, project)).components.review;
    expect(finalState?.targets[keyOf("shot 3")]).toMatchObject({ verdict: "pass" });
    expect(finalState?.reviews).toHaveLength(2);
    const shot3 = card.locator('[data-cs-review-item="Shot 3"]');
    await unfoldTurnProcess(chat, 1, shot3);
    await expect.poll(() => shot3.getAttribute("data-cs-review-mark"), step).toBe("superseded");

    await send(page, "cs-turn:state3 anything left");
    await seeText(chat, "read state3");
    await waitIdle(page);
    const summary3 = summaryOf(agentRequests(llm, "state3").at(-1));
    expect(summary3).not.toHaveProperty("open_review_issues");
    expect(summary3).not.toHaveProperty("needs_human_reviews");

    expect(llm.requests.map((request) => request.state)).not.toContain("failed");
    expect(session.issues).toEqual([]);
  });
});
