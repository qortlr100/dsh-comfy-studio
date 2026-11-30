// The first goal of the project, end to end (docs/PLAN_4-2.md): in a chat the agent runs one workflow
// on a registered local ComfyUI server, and the resulting image shows up in the gallery in the middle.
// A real dsh with our bundle, the fake model for the agent's turns and the fake ComfyUI server
// (comfy-fake.ts). By default the agent's `cs_gen_run` is a proposal and nothing reaches the server;
// once the project's setting `agent_run` is on, the same call runs, and the output waits for review
// in the gallery's pending groups while the chat shows the tool's result card.

import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  GEN_RUN_TOOL,
  STEP_TIMEOUT_MS,
  TURN_TIMEOUT_MS,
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
import { startFakeComfy } from "./comfy-fake.ts";
import {
  SAMPLER_GRAPH,
  batchesOf,
  catalogOf,
  getJson,
  importWorkflow,
  postJson,
  registerServer,
  stateOf,
  timingPatch,
} from "./comfy-provider-rig.ts";
import type { WireRecord } from "./comfy-provider-rig.ts";
import { GALLERY_STEP_TIMEOUT_MS, GALLERY_WIDE_VIEWPORT } from "./gallery-rig.ts";

afterEach(removeTempFiles);

/**
 * Whether the turn has called a tool already. Not `afterTool`: a background run can finish right
 * after the call, and the project layer then tells the agent so in a project update, which is a
 * user message after the tool's result.
 */
function calledTool(request: FakeRequest): boolean {
  const start = request.messages.findLastIndex(
    (message) => message.role === "user" && message.text.startsWith("cs-turn:"),
  );
  return request.messages.slice(start + 1).some((message) => message.role === "tool");
}

/** Bring the gallery of the open project to the middle of the screen, the chat panel staying open. */
async function showGallery(page: Page, project: string) {
  await page.setViewportSize(GALLERY_WIDE_VIEWPORT);
  const row = page.locator(`[data-cs-project="${project}"]`);
  await row.waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
  await row.locator("[data-cs-project-open]").click();
  await page
    .locator(`[data-cs-project-frame="${project}"]`)
    .waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
  const tab = page.locator('[data-cs-view-tab="cs-gallery"]');
  if ((await tab.count()) > 0 && (await tab.getAttribute("aria-selected")) !== "true") {
    await tab.click();
  }
  const root = page.locator(`[data-cs-gallery="${project}"]`);
  await root.waitFor({ timeout: GALLERY_STEP_TIMEOUT_MS });
  return root;
}

test("the agent runs a workflow on the local ComfyUI server and the image arrives in the gallery", async () => {
  const comfy = await startFakeComfy({ steps: 4, stepDelayMs: 60 });
  try {
    let workflow = "";
    const script: FakeScript = (request): FakeReply => {
      if (isTitleRequest(request)) return { text: "Run chat" };
      const turn = turnOf(request);
      if (turn === "off" || turn === "on") {
        return calledTool(request)
          ? { text: `called the run tool (${turn})` }
          : {
              toolCalls: [
                {
                  name: GEN_RUN_TOOL,
                  arguments: {
                    workflow,
                    count: 1,
                    label: `fox ${turn}`,
                    values: { "6.text": "a fox in the snow" },
                    reason: "make a fox",
                  },
                },
              ],
            };
      }
      return { text: "plain reply" };
    };

    await withChat(
      script,
      async ({ llm, session, page }) => {
        const project = await createProject(page);
        const chat = visibleChat(page);
        const gallery = await showGallery(page, project.id);

        // A registered local server and a workflow to run on it.
        await registerServer(page, comfy.url);
        await expect.poll(async () => (await catalogOf(page)).length, { timeout: 10_000 }).toBe(1);
        workflow = await importWorkflow(page, project.id, SAMPLER_GRAPH, "fox");
        const operations = await getJson<Array<{ name: string }>>(page, "/api/cs/operations");
        expect(operations.body.map((operation) => operation.name)).toContain("gen.run");

        // By default the agent's call is a proposal: the model is told so, nothing reaches the server.
        expect((await stateOf(page, project.id)).components.gen.settings).toEqual({
          agent_run: false,
        });
        await send(page, "cs-turn:off make a fox");
        await seeText(chat, "called the run tool (off)");
        await waitIdle(page);
        const [offered, afterCall] = agentRequests(llm, "off");
        if (offered === undefined || afterCall === undefined) {
          throw new Error("The turn made no request.");
        }
        expect(offered.tools).toContain(GEN_RUN_TOOL);
        expect(afterCall.messages.at(-1)?.text).toMatch(
          /^proposed \S+: the call of cs_gen_run waits/,
        );
        const proposed = await stateOf(page, project.id);
        expect(Object.values(proposed.components.proj.proposals)).toEqual([
          expect.objectContaining({ status: "pending" }),
        ]);
        expect(await batchesOf(page, project.id)).toEqual([]);
        expect(comfy.prompts).toHaveLength(0);
        expect(await gallery.locator("[data-cs-asset]").count()).toBe(0);

        // The user lets agents run generations in this project.
        const allowed = await postJson<WireRecord>(page, "/api/cs/operation", {
          project: project.id,
          operation: "gen.settings",
          params: { agent_run: true },
          surface: "view",
        });
        expect(allowed).toMatchObject({ status: 200, body: { status: "done", actor: "user" } });

        // Now the same call runs: a pending record at once, the fake gets one prompt, and the
        // image arrives.
        await send(page, "cs-turn:on make a fox");
        await seeText(chat, "called the run tool (on)");
        await waitIdle(page);
        const toolResult = agentRequests(llm, "on")
          .at(-1)
          ?.messages.findLast((message) => message.role === "tool");
        expect(toolResult?.text).toMatch(/pending/);
        expect(toolResult?.text).not.toMatch(/^proposed /);
        await expect
          .poll(async () => (await batchesOf(page, project.id)).map((record) => record.status), {
            timeout: TURN_TIMEOUT_MS,
          })
          .toEqual(["done"]);
        const [batch] = await batchesOf(page, project.id);
        if (batch === undefined) throw new Error("The batch is not in the state.");
        expect(batch).toMatchObject({ actor: "agent", outputs: [expect.any(String)] });
        expect(comfy.prompts).toHaveLength(1);
        expect(comfy.prompts[0]?.graph["6"]?.inputs["text"]).toBe("a fox in the snow");
        const [output] = batch.outputs;
        if (output === undefined) throw new Error("The batch made no output.");
        expect((await stateOf(page, project.id)).components.asset.items[output]).toMatchObject({
          origin: "output",
          review: "pending",
        });

        // The gallery shows the output, in the group of assets waiting for review.
        const pendingFilter = gallery.locator('[data-cs-gallery-filter="pending"]');
        await pendingFilter.waitFor({ timeout: STEP_TIMEOUT_MS });
        await expect
          .poll(async () => (await pendingFilter.textContent()) ?? "", {
            timeout: STEP_TIMEOUT_MS,
          })
          .toContain("1");
        await pendingFilter.click();
        const group = gallery.locator(`[data-cs-gallery-group="${batch.id}"]`);
        await group.waitFor({ timeout: STEP_TIMEOUT_MS });
        const tile = group.locator(`[data-cs-asset="${output}"]`);
        await tile.waitFor({ timeout: STEP_TIMEOUT_MS });
        expect(await tile.getAttribute("data-cs-asset-review")).toBe("pending");
        expect(await gallery.locator("[data-cs-asset]").count()).toBe(1);
        expect(await group.getByText("fox on").count()).toBeGreaterThan(0);

        // The chat shows the tool's call as a result card that says the record is done.
        const card = chat.locator(`[data-cs-tool="${GEN_RUN_TOOL}"] [data-cs-card="result"]`);
        await expect.poll(() => card.count(), { timeout: STEP_TIMEOUT_MS }).toBe(1);
        await expect
          .poll(() => card.getAttribute("data-cs-card-status"), { timeout: STEP_TIMEOUT_MS })
          .toBe("done");
        expect(await card.textContent()).toContain("끝남");

        expect(llm.requests.map((request) => request.state)).not.toContain("failed");
        expect(session.issues).toEqual([]);
      },
      { patches: [timingPatch()] },
    );
  } finally {
    await comfy.close();
  }
}, 120_000);
