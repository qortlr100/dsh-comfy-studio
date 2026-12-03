// End-to-end integration tests for the interactive Canvas (@cs/canvas + @cs/ui-canvas, stage 7-2):
// auto-layout & SVG edges, based_on version stacking, drag move + Ctrl+Z undo, viewport reload
// persistence, right-sidebar asset drag-and-drop placement, doc.update stale -> accept, floating
// NodeEditor versions + rerun -> v3 + chat cite, ConfirmDialog remove keeping Gallery asset,
// fake LLM cs_canvas_read (open & closed) + cs_canvas_node_remove proposal, dark theme, and mobile touch pan.

import { fileURLToPath } from "node:url";
import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { startFakeLlm } from "../harness/llm.ts";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  STEP_TIMEOUT_MS,
  TURN_TIMEOUT_MS,
  agentRequests,
  componentPatch,
  createProject,
  isTitleRequest,
  patchFile,
  removeTempFiles,
  seeText,
  send,
  turnOf,
  visibleChat,
  waitIdle,
} from "./chat-rig.ts";
import { GALLERY_WIDE_VIEWPORT, PNG_RED_BASE64, runOperation, uploadAsset } from "./gallery-rig.ts";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
  removeTempFiles();
});

const step = { timeout: STEP_TIMEOUT_MS };
const turnStep = { timeout: TURN_TIMEOUT_MS };
const PROVIDER_PATH = fileURLToPath(new URL("./fixtures/catalog-provider.ts", import.meta.url));
const MOBILE_VIEWPORT = { width: 390, height: 844 };

function parseVp(raw: string | null) {
  const parts = (raw ?? "").split(",").map(Number);
  return { x: parts[0] ?? 0, y: parts[1] ?? 0, zoom: parts[2] ?? 1 };
}

const GRAPH = {
  "1": { class_type: "CLIPTextEncode", inputs: { text: "a red fox" } },
  "2": { class_type: "KSampler", inputs: { seed: 7, steps: 20, positive: ["1", 0] } },
  "3": { class_type: "SaveImage", inputs: { filename_prefix: "fox", images: ["2", 0] } },
};
const GRAPH_BASE64 = Buffer.from(JSON.stringify(GRAPH)).toString("base64");

interface CanvasWireState {
  components: {
    proj: {
      records: Array<{
        id: string;
        operation: string | null;
        status: string;
        params: Record<string, unknown>;
        outputs: string[];
      }>;
      stale: Record<string, string>;
    };
    asset: {
      items: Record<string, { review: string }>;
    };
    canvas: {
      order: string[];
      nodes: Record<
        string,
        {
          kind: string;
          name: string | null;
          versions: string[];
          item_id?: string;
          asset?: string;
          position: { x: number; y: number; width: number | null; height: number | null };
        }
      >;
    };
  };
}

function stateOf(page: Page, projectId: string): Promise<CanvasWireState> {
  return page.evaluate<CanvasWireState>(
    `fetch("/api/cs/state?project=${encodeURIComponent(projectId)}").then((res) => res.json())`,
  );
}

async function stageGraph(page: Page, projectId: string): Promise<string> {
  const answer = await page.evaluate<{ status: number; asset: string }>(
    `fetch("/api/cs/asset/stage?project=${encodeURIComponent(projectId)}&name=fox.json&mime=${encodeURIComponent("application/json")}", {
      method: "POST",
      body: Uint8Array.from(atob(${JSON.stringify(GRAPH_BASE64)}), (c) => c.charCodeAt(0)),
    }).then(async (res) => ({ status: res.status, asset: (await res.json()).asset }))`,
  );
  expect(answer.status).toBe(200);
  return answer.asset;
}

function rightTabButton(page: Page, title: string): Locator {
  return page
    .locator('[data-sidebar-right-open] [role="tab"], [data-dockkit-pane] [role="tab"]')
    .filter({ hasText: title })
    .locator("visible=true")
    .first();
}

function calledTool(request: FakeRequest): boolean {
  const start = request.messages.findLastIndex(
    (message) => message.role === "user" && /^cs-turn:/m.test(message.text),
  );
  return start >= 0 && request.messages.slice(start + 1).some((message) => message.role === "tool");
}

function lastToolResult(request: FakeRequest): string | null {
  const start = request.messages.findLastIndex(
    (message) => message.role === "user" && /^cs-turn:/m.test(message.text),
  );
  if (start < 0) return null;
  const toolMsg = request.messages
    .slice(start + 1)
    .toReversed()
    .find((message) => message.role === "tool");
  return toolMsg?.text ?? null;
}

async function unfoldTurnProcess(
  chat: Locator,
  turnNumber: number,
  target: Locator,
): Promise<void> {
  const toggle = chat.locator(`button[data-turn-process="${String(turnNumber)}"]`);
  await toggle.waitFor(step);
  await expect
    .poll(async () => {
      if ((await toggle.getAttribute("data-open")) !== "true") {
        await toggle.click(step);
      }
      const groupButtons = await chat
        .locator(
          `[data-chat-turn="${String(turnNumber)}"][data-step-process] button[data-process-activity][aria-expanded="false"]`,
        )
        .all();
      for (const btn of groupButtons) {
        if (await btn.isVisible()) await btn.click(step);
      }
      return await target.isVisible();
    }, turnStep)
    .toBe(true);
}

test("canvas desktop flow: layout, stacking, drag+undo, reload persistence, right-asset drop, stale, editor+rerun+cite, remove, agent tools", async () => {
  let docNodeToRemove = "";

  const canvasScript: FakeScript = (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Canvas chat" };
    const turn = turnOf(request);
    if (turn === "read-open") {
      if (!calledTool(request)) {
        return { toolCalls: [{ name: "cs_canvas_read", arguments: {} }] };
      }
      const result = lastToolResult(request) ?? "";
      return { text: `CANVAS_READ_OK:${result}` };
    }
    if (turn === "read-closed") {
      if (!calledTool(request)) {
        return { toolCalls: [{ name: "cs_canvas_read", arguments: {} }] };
      }
      const result = lastToolResult(request) ?? "";
      return { text: `CANVAS_CLOSED_OK:${result}` };
    }
    if (turn === "propose-remove") {
      return calledTool(request)
        ? { text: "REMOVE_PROPOSED" }
        : {
            toolCalls: [
              {
                name: "cs_canvas_node_remove",
                arguments: { nodes: [docNodeToRemove], reason: "초안 카드 정리" },
              },
            ],
          };
    }
    return { text: "ok" };
  };

  const llm = await startFakeLlm(canvasScript);
  closers.push(() => llm.close());
  const providerPatch = patchFile(
    [{ insert: [{ id: "cs-test-catalog-provider", name: PROVIDER_PATH }] }],
    "canvas-provider.patch.yml",
  );
  const dsh = await launchDsh({ patches: [llm.patch, providerPatch, componentPatch()] });
  closers.push(() => dsh.stop());

  const session = await openPage(dsh.url, {
    modelConfigured: true,
    viewport: GALLERY_WIDE_VIEWPORT,
  });
  closers.push(() => session.close());
  const { page } = session;

  // 1. Create project -> cs-canvas is the first center tab (order 5) and renders immediately.
  const project = await createProject(page);
  const canvasRoot = page.locator(`[data-cs-canvas="${project.id}"]`);
  await canvasRoot.waitFor(step);
  await expect
    .poll(() => page.locator('[data-cs-view-tab="cs-canvas"]').getAttribute("aria-selected"), step)
    .toBe("true");

  // 2. Create doc, character, workflow, gen.run v1 -> v2 (retake_of) and verify auto-layout, edge, and stack.
  const docRec = await runOperation(page, project.id, "doc.create", {
    name: "1화 대본",
    content: "빗속 골목 오프닝",
  });
  const charRec = await runOperation(page, project.id, "char.create", { name: "서연" });
  expect(charRec.id).toBeTruthy();

  const wfRec = await runOperation(page, project.id, "workflow.create", {}, [
    { role: "file", ref: await stageGraph(page, project.id) },
  ]);

  const genV1 = await runOperation(page, project.id, "gen.run", {
    workflow: wfRec.id,
    label: "오프닝 샷",
    source_docs: [docRec.id],
    target: { provider: "fake", target: "one" },
  });
  await expect
    .poll(async () => {
      const st = await stateOf(page, project.id);
      return st.components.proj.records.find((r) => r.id === genV1.id)?.status ?? null;
    }, step)
    .toBe("done");

  const genV2 = await runOperation(page, project.id, "gen.run", {
    workflow: wfRec.id,
    label: "오프닝 샷",
    source_docs: [docRec.id],
    retake_of: genV1.id,
    target: { provider: "fake", target: "one" },
  });
  await expect
    .poll(async () => {
      const st = await stateOf(page, project.id);
      return st.components.proj.records.find((r) => r.id === genV2.id)?.status ?? null;
    }, step)
    .toBe("done");

  await expect
    .poll(async () => {
      const st = await stateOf(page, project.id);
      const genEntry = Object.entries(st.components.canvas.nodes).find(
        ([, n]) => n.kind === "generation",
      );
      return genEntry?.[1].versions.length ?? 0;
    }, step)
    .toBe(2);

  const initialState = await stateOf(page, project.id);
  const docEntry = Object.entries(initialState.components.canvas.nodes).find(
    ([, n]) => n.kind === "document",
  );
  const genEntry = Object.entries(initialState.components.canvas.nodes).find(
    ([, n]) => n.kind === "generation",
  );
  if (docEntry === undefined || genEntry === undefined) {
    throw new Error("Expected doc and generation canvas nodes");
  }
  const [docNodeId, docInitialNode] = docEntry;
  docNodeToRemove = docNodeId;
  const [genNodeId, genInitialNode] = genEntry;

  const genCard = canvasRoot.locator(`[data-cs-canvas-node="${genNodeId}"]`);
  await genCard.waitFor(step);
  await expect.poll(() => genCard.getAttribute("data-cs-node-versions"), step).toBe("2");
  const edgeLocator = canvasRoot.locator(`[data-cs-canvas-edge="${docNodeId}>${genNodeId}"]`);
  await edgeLocator.waitFor({ state: "attached", ...step });
  expect(await edgeLocator.getAttribute("d")).toMatch(/^M /);

  // Fit viewport cleanly so node coordinates are completely inside clickable viewport.
  await canvasRoot.locator("[data-cs-canvas-fit]").click(step);

  // 3. Drag generation node -> verify new position -> Undo (Ctrl+Z) restores original position.
  const frameBox = await genCard.locator("[data-cs-node-frame]").boundingBox();
  if (frameBox === null) throw new Error("Missing generation card frame bounding box");
  const startX = frameBox.x + frameBox.width / 2;
  const startY = frameBox.y + frameBox.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 90, startY + 60, { steps: 8 });
  await page.mouse.up();

  await expect
    .poll(async () => {
      const st = await stateOf(page, project.id);
      return st.components.canvas.nodes[genNodeId]?.position.x ?? -1;
    }, step)
    .not.toBe(genInitialNode.position.x);

  // Click empty surface first so focus is outside inputs, then press Control+z.
  await page.keyboard.press("Control+z");
  await expect
    .poll(async () => {
      const st = await stateOf(page, project.id);
      return st.components.canvas.nodes[genNodeId]?.position.x ?? -1;
    }, step)
    .toBe(genInitialNode.position.x);

  // Shift+select both doc and generation nodes -> multi-node drag commits one atomic step -> single Ctrl+Z reverts both.
  const docCardFrame = canvasRoot.locator(
    `[data-cs-canvas-node="${docNodeId}"] [data-cs-node-frame]`,
  );
  await docCardFrame.click(step);
  await expect
    .poll(
      () =>
        canvasRoot
          .locator(`[data-cs-canvas-node="${docNodeId}"]`)
          .getAttribute("data-cs-node-selected"),
      step,
    )
    .toBe("true");
  await genCard.locator("[data-cs-node-frame]").click({ modifiers: ["Shift"], ...step });
  await expect.poll(() => genCard.getAttribute("data-cs-node-selected"), step).toBe("true");

  const multiBox = await genCard.locator("[data-cs-node-frame]").boundingBox();
  if (multiBox === null) throw new Error("Missing multi-drag frame box");
  const multiX = multiBox.x + multiBox.width / 2;
  const multiY = multiBox.y + multiBox.height / 2;
  await page.mouse.move(multiX, multiY);
  await page.mouse.down();
  await page.mouse.move(multiX + 70, multiY + 40, { steps: 8 });
  await page.mouse.up();

  await expect
    .poll(async () => {
      const st = await stateOf(page, project.id);
      const docMoved =
        st.components.canvas.nodes[docNodeId]?.position.x !== docInitialNode.position.x;
      const genMoved =
        st.components.canvas.nodes[genNodeId]?.position.x !== genInitialNode.position.x;
      const latest = st.components.proj.records.at(-1);
      return (
        docMoved &&
        genMoved &&
        latest?.operation === "canvas.node_position" &&
        Array.isArray(latest.params["moves"])
      );
    }, step)
    .toBe(true);

  await page.keyboard.press("Control+z");
  await expect
    .poll(async () => {
      const st = await stateOf(page, project.id);
      return (
        st.components.canvas.nodes[docNodeId]?.position.x === docInitialNode.position.x &&
        st.components.canvas.nodes[genNodeId]?.position.x === genInitialNode.position.x
      );
    }, step)
    .toBe(true);

  // 4. Zoom & pan persist across full page reload.
  const saveLayoutPromise = page.waitForResponse(
    (res) => res.url().includes("/api/cs/canvas/layout") && res.request().method() === "POST",
    step,
  );
  await canvasRoot.locator("[data-cs-canvas-zoom-in]").click(step);
  await saveLayoutPromise;
  const savedViewport = await canvasRoot
    .locator("[data-cs-canvas-surface]")
    .getAttribute("data-cs-canvas-viewport");
  expect(savedViewport).not.toBeNull();

  await page.reload(step);
  await canvasRoot.waitFor(step);
  await expect
    .poll(
      () => canvasRoot.locator("[data-cs-canvas-surface]").getAttribute("data-cs-canvas-viewport"),
      step,
    )
    .toBe(savedViewport);

  // 5. Drag an asset from right-sidebar "에셋" tab onto canvas surface -> canvas.place asset node.
  const uploadedAssetId = await uploadAsset(page, project.id, "drag-prop.png", PNG_RED_BASE64);
  await rightTabButton(page, "에셋").click(step);
  const rightTile = page.locator(`[data-cs-right-asset="${uploadedAssetId}"]`);
  await rightTile.waitFor(step);
  await rightTile.dragTo(canvasRoot.locator("[data-cs-canvas-surface]"), {
    targetPosition: { x: 420, y: 240 },
    ...step,
  });

  await expect
    .poll(async () => {
      const st = await stateOf(page, project.id);
      return (
        Object.entries(st.components.canvas.nodes).find(
          ([, n]) => n.kind === "asset" && n.asset === uploadedAssetId,
        )?.[0] ?? null
      );
    }, step)
    .not.toBeNull();

  const afterDropState = await stateOf(page, project.id);
  const assetNodeId = Object.entries(afterDropState.components.canvas.nodes).find(
    ([, n]) => n.kind === "asset" && n.asset === uploadedAssetId,
  )?.[0];
  if (assetNodeId === undefined) throw new Error("Missing dropped asset canvas node");

  // 6. Update upstream document -> generation node shows stale -> click "그대로 쓰기" clears stale.
  await runOperation(page, project.id, "doc.update", {
    doc: docRec.id,
    content: "빗속 골목 오프닝 (개정)",
  });
  await expect.poll(() => genCard.getAttribute("data-cs-node-stale"), step).toBe("true");
  await genCard.locator("[data-cs-node-accept-stale]").click(step);
  await expect.poll(() => genCard.getAttribute("data-cs-node-stale"), step).toBeNull();

  // Inspect document node versions in Floating NodeEditor and switch back to v1 body text.
  const docCard = canvasRoot.locator(`[data-cs-canvas-node="${docNodeId}"]`);
  await docCard.locator("[data-cs-node-frame]").dblclick(step);
  const docEditor = canvasRoot.locator(`[data-cs-canvas-editor="${docNodeId}"]`);
  await docEditor.waitFor(step);
  await docEditor.locator("[data-cs-editor-doc-text]").waitFor(step);
  await expect
    .poll(() => docEditor.locator("[data-cs-editor-doc-text]").innerText(), step)
    .toBe("빗속 골목 오프닝 (개정)");
  await docEditor.locator(`[data-cs-editor-version="${docRec.id}"]`).click(step);
  await expect
    .poll(() => docEditor.locator("[data-cs-editor-doc-text]").innerText(), step)
    .toBe("빗속 골목 오프닝");
  await docEditor.locator("[data-cs-editor-close]").click(step);

  // 7. Double-click generation node -> Floating NodeEditor -> switch v1/v2 chips -> rerun -> v3 -> cite.
  await genCard.locator("[data-cs-node-frame]").dblclick(step);
  const editor = canvasRoot.locator(`[data-cs-canvas-editor="${genNodeId}"]`);
  await editor.waitFor(step);
  await editor.locator(`[data-cs-editor-version="${genV1.id}"]`).click(step);
  await expect
    .poll(
      () => editor.locator(`[data-cs-editor-version="${genV1.id}"]`).getAttribute("aria-pressed"),
      step,
    )
    .toBe("true");
  await editor.locator(`[data-cs-editor-version="${genV2.id}"]`).click(step);

  await editor.locator("[data-cs-canvas-rerun]").click(step);
  await expect
    .poll(() => editor.locator("[data-cs-editor-versions] button").count(), turnStep)
    .toBe(3);
  await expect.poll(() => genCard.getAttribute("data-cs-node-versions"), step).toBe("3");

  // Cite into chat draft.
  await editor.locator("[data-cs-canvas-cite]").click(step);
  const chat = visibleChat(page);
  await chat.waitFor(step);
  const composerText = await chat
    .locator('[data-slot="conversation.composer"] [contenteditable="true"]')
    .innerText();
  expect(composerText).toContain("오프닝 샷");
  await editor.locator("[data-cs-editor-close]").click(step);

  // 8. Remove dropped asset node via ConfirmDialog -> node disappears from canvas while asset remains in library.
  const assetCard = canvasRoot.locator(`[data-cs-canvas-node="${assetNodeId}"]`);
  await assetCard.locator("[data-cs-node-menu-trigger]").click(step);
  await page
    .locator(`[data-cs-canvas-context-menu="${assetNodeId}"] [data-cs-canvas-context-remove]`)
    .click(step);
  await page.locator("[data-cs-confirm-accept]").click(step);
  await expect
    .poll(() => canvasRoot.locator(`[data-cs-canvas-node="${assetNodeId}"]`).count(), step)
    .toBe(0);
  const afterRemoveState = await stateOf(page, project.id);
  expect(afterRemoveState.components.asset.items[uploadedAssetId]).toBeDefined();

  // Clear cited draft from Lexical composer cleanly before running LLM turns.
  const composerEl = chat
    .locator('[data-slot="conversation.composer"] [contenteditable="true"]')
    .first();
  await composerEl.click(step);
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Backspace");
  await expect.poll(async () => (await composerEl.innerText()).trim(), step).toBe("");

  // 9. Fake LLM cs_canvas_read while canvas is open -> succeeds with viewport and cards.
  await send(page, "cs-turn:read-open inspect canvas");
  await seeText(chat, "CANVAS_READ_OK:", TURN_TIMEOUT_MS);
  await waitIdle(page);
  const openReadReply = await chat.innerText();
  expect(openReadReply).toContain(genNodeId);

  // Switch center tab to Gallery (closing CanvasView) -> cs_canvas_read fails fast instead of hanging.
  await page.locator('[data-cs-view-tab="cs-gallery"]').click(step);
  await page.locator(`[data-cs-gallery="${project.id}"]`).waitFor(step);
  await send(page, "cs-turn:read-closed inspect canvas closed");
  await seeText(chat, "CANVAS_CLOSED_OK:", TURN_TIMEOUT_MS);
  await waitIdle(page);
  const closedReply = await chat.innerText();
  expect(closedReply).toContain("No open canvas view");

  // Switch back to Canvas, trigger cs_canvas_node_remove proposal, approve -> doc node removed.
  await page.locator('[data-cs-view-tab="cs-canvas"]').click(step);
  await canvasRoot.waitFor(step);
  await send(page, "cs-turn:propose-remove propose removing doc");
  await seeText(chat, "REMOVE_PROPOSED", TURN_TIMEOUT_MS);
  await waitIdle(page);

  const proposalCard = chat.locator(
    '[data-cs-tool="cs_canvas_node_remove"] [data-cs-card="proposal"]',
  );
  await unfoldTurnProcess(chat, 3, proposalCard);
  await proposalCard.locator("[data-cs-proposal-accept]").waitFor(step);
  expect(await proposalCard.innerText()).toContain("노드");
  await proposalCard.locator("[data-cs-proposal-accept]").click(step);
  await expect
    .poll(() => canvasRoot.locator(`[data-cs-canvas-node="${docNodeId}"]`).count(), step)
    .toBe(0);

  // Verify light theme styling & clean runtime issues.
  const surfaceBg = await page.evaluate<string>(
    `getComputedStyle(document.querySelector("[data-cs-canvas-surface]")).backgroundColor`,
  );
  expect(surfaceBg).not.toBe("");
  expect(session.issues).toEqual([]);
  expect(agentRequests(llm, "read-open").length).toBeGreaterThanOrEqual(2);
  expect(agentRequests(llm, "read-closed").length).toBeGreaterThanOrEqual(2);
  expect(agentRequests(llm, "propose-remove").length).toBeGreaterThanOrEqual(2);
});

test("dark theme and mobile (390x844) single-finger touch pan without horizontal overflow", async () => {
  const llm = await startFakeLlm(() => ({ text: "ok" }));
  closers.push(() => llm.close());
  const dsh = await launchDsh({ patches: [llm.patch, componentPatch()] });
  closers.push(() => dsh.stop());

  const session = await openPage(dsh.url, {
    modelConfigured: true,
    colorScheme: "dark",
    viewport: MOBILE_VIEWPORT,
    hasTouch: true,
    isMobile: true,
  });
  closers.push(() => session.close());
  const { page } = session;

  const opener = page.locator("[data-sidebar-opener]");
  await opener.waitFor({ state: "visible", ...step });
  await opener.click(step);
  await page.locator("[data-cs-new-project]").click(step);

  const frame = page.locator("[data-cs-project-frame]");
  await frame.waitFor(step);
  const projectId = await frame.getAttribute("data-cs-project-frame");
  if (projectId === null) throw new Error("Missing project id");

  await runOperation(page, projectId, "doc.create", { name: "모바일 대본", content: "장면 1" });

  const canvasRoot = page.locator(`[data-cs-canvas="${projectId}"]`);
  await canvasRoot.waitFor(step);
  await canvasRoot.locator('[data-cs-node-kind="document"]').waitFor(step);

  const surface = canvasRoot.locator("[data-cs-canvas-surface]");
  const surfaceBox = await surface.boundingBox();
  if (surfaceBox === null) throw new Error("Missing mobile surface box");

  // Two-finger pinch releasing finger 1 first then finger 2 must clear all touch state cleanly.
  const touchX = Math.round(surfaceBox.x + surfaceBox.width * 0.5);
  const touchY = Math.round(surfaceBox.y + surfaceBox.height * 0.8);
  await page.evaluate(`(() => {
    const x = ${String(touchX)};
    const y = ${String(touchY)};
    const el = document.querySelector("[data-cs-canvas-surface]");
    if (el === null) throw new Error("Missing surface for pinch");
    el.dispatchEvent(new PointerEvent("pointerdown", {
      pointerId: 11, pointerType: "touch", clientX: x - 20, clientY: y, bubbles: true,
    }));
    el.dispatchEvent(new PointerEvent("pointerdown", {
      pointerId: 12, pointerType: "touch", clientX: x + 20, clientY: y, bubbles: true,
    }));
    window.dispatchEvent(new PointerEvent("pointermove", {
      pointerId: 11, pointerType: "touch", clientX: x - 45, clientY: y, bubbles: true,
    }));
    window.dispatchEvent(new PointerEvent("pointermove", {
      pointerId: 12, pointerType: "touch", clientX: x + 45, clientY: y, bubbles: true,
    }));
    window.dispatchEvent(new PointerEvent("pointerup", {
      pointerId: 11, pointerType: "touch", clientX: x - 45, clientY: y, bubbles: true,
    }));
    window.dispatchEvent(new PointerEvent("pointerup", {
      pointerId: 12, pointerType: "touch", clientX: x + 45, clientY: y, bubbles: true,
    }));
  })()`);

  await expect
    .poll(async () => parseVp(await surface.getAttribute("data-cs-canvas-viewport")).zoom, step)
    .toBeGreaterThan(1);
  const postPinch = parseVp(await surface.getAttribute("data-cs-canvas-viewport"));

  // Subsequent single-finger pan via real browser CDP touch events must pan without zooming.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: touchX, y: touchY }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: touchX + 60, y: touchY + 45 }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });

  await expect
    .poll(async () => {
      const cur = parseVp(await surface.getAttribute("data-cs-canvas-viewport"));
      return cur.x !== postPinch.x && cur.y !== postPinch.y ? cur.zoom : -1;
    }, step)
    .toBe(postPinch.zoom);
  const noOverflow = await page.evaluate<boolean>(
    `document.documentElement.scrollWidth <= window.innerWidth`,
  );
  expect(noOverflow).toBe(true);
  expect(session.issues).toEqual([]);
});
