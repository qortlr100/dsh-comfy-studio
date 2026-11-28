// Media inspection (stage 2-6, docs/archive/PLAN_2-6.md) on a real dsh: the agent looks at an
// asset with cs_media_view and the picture reaches the model with the tool's result; it reads
// facts with cs_media_inspect; no transcription tool exists while no server is configured.

import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeScript } from "../harness/llm.ts";
import {
  agentRequests,
  createProject,
  isTitleRequest,
  MEDIA_TOOLS,
  removeTempFiles,
  seeText,
  send,
  solidPng,
  turnOf,
  visibleChat,
  waitIdle,
  withChat,
} from "./chat-rig.ts";

afterEach(removeTempFiles);

interface Answer<T> {
  status: number;
  body: T;
}

/** POST bytes from the page, where `fetch` carries the login cookie. */
function postBytes<T>(page: Page, path: string, base64: string): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}, {
      method: "POST",
      body: Uint8Array.from(atob(${JSON.stringify(base64)}), (c) => c.charCodeAt(0)),
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
}

test("the agent looks at an asset: the picture reaches the model with the tool result, and facts come as text", async () => {
  /** The uploaded asset, which the script's tool calls name. */
  let uploaded = "";
  const script: FakeScript = (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Media chat" };
    const turn = turnOf(request);
    if (turn !== "look" && turn !== "facts") return { text: "plain reply" };
    // Not `afterTool`: dsh puts the pictures of a tool result in a user message after it, so the tool's message
    // is not the last one of the request.
    const asked = request.messages.findLastIndex((message) => message.toolCalls.length > 0);
    const prompted = request.messages.findLastIndex(
      (message) => message.role === "user" && message.text.includes(`cs-turn:${turn}`),
    );
    if (asked > prompted) return { text: `done (${turn})` };
    return {
      toolCalls: [
        {
          name: turn === "look" ? "cs_media_view" : "cs_media_inspect",
          arguments: { inputs: { source: [uploaded] }, reason: "check the picture" },
        },
      ],
    };
  };

  await withChat(script, async ({ llm, session, page }) => {
    const project = await createProject(page);
    const chat = visibleChat(page);
    const query = `project=${project.id}&name=sky.png&mime=${encodeURIComponent("image/png")}`;
    const upload = await postBytes<{ asset: string }>(
      page,
      `/api/cs/asset/upload?${query}`,
      solidPng(64, 48, [40, 120, 220]).toString("base64"),
    );
    expect(upload.status).toBe(200);
    uploaded = upload.body.asset;

    // Looking: the tool's text says what the picture is, and the picture itself goes to the model.
    await send(page, "cs-turn:look look at the sky picture");
    await seeText(chat, "done (look)");
    await waitIdle(page);
    const looked = agentRequests(llm, "look").at(-1);
    const viewResult = looked?.messages.findLast((message) => message.role === "tool");
    expect(viewResult?.text).toContain("cs_media_view answered");
    expect(viewResult?.text).toContain('"kind":"image"');
    const afterCall = looked?.messages.slice(
      looked.messages.findLastIndex((message) => message.toolCalls.length > 0),
    );
    expect(afterCall?.map((message) => message.text).join("\n")).toContain("[image_url]");
    // One call was enough: the agent was not sent round again.
    expect(agentRequests(llm, "look")).toHaveLength(2);

    // Facts: text only.
    await send(page, "cs-turn:facts what is this file");
    await seeText(chat, "done (facts)");
    await waitIdle(page);
    const facts = agentRequests(llm, "facts")
      .at(-1)
      ?.messages.findLast((message) => message.role === "tool");
    expect(facts?.text).toContain("cs_media_inspect answered");
    expect(facts?.text).toContain('"media_type":"image/png"');
    expect(facts?.text).toContain('"name":"sky.png"');

    // The tools: the two readers, and no transcription without a configured server.
    const tools = looked?.tools ?? [];
    expect(tools).toEqual(expect.arrayContaining(MEDIA_TOOLS));
    expect(tools).not.toContain("cs_media_transcribe");

    // Looking wrote nothing to the project.
    const state = await page.evaluate<{ components: { proj: { records: unknown[] } } }>(
      `fetch("/api/cs/state?project=${project.id}").then((response) => response.json())`,
    );
    expect(state.components.proj.records).toHaveLength(1);

    expect(llm.requests.map((request) => request.state)).not.toContain("failed");
    expect(session.issues).toEqual([]);
  });
});
