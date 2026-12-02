// End-to-end cross-view flows on a real dsh (stage 7-1, docs/PLAN_7-1.md):
// 1. Gallery -> Workflow -> Run -> Generation -> Workflow & Gallery output jump
// 2. Gallery -> Add to Reference across character, location, and style
// 3. "채팅에 인용" from all 5 detail views -> chat composer -> FakeLLM cs-mentions block
// 4. Chat card "열기" + thumbnail clicks -> target view focus
// 5. History ("cs-history" & "cs-right-history") "화면에서 열기" + thumb clicks -> target focus
// 6. Dark theme + narrow mobile (<768px) card jump collapses fullscreen chat without overflow.

import { fileURLToPath } from "node:url";
import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { startFakeLlm } from "../harness/llm.ts";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  DSH_CHAT,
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

afterEach(removeTempFiles);

const step = { timeout: STEP_TIMEOUT_MS };
const turnStep = { timeout: TURN_TIMEOUT_MS };
const PROVIDER_PATH = fileURLToPath(new URL("./fixtures/catalog-provider.ts", import.meta.url));
const MOBILE_VIEWPORT = { width: 390, height: 844 };

const GRAPH = {
  "1": { class_type: "CLIPTextEncode", inputs: { text: "a red fox" } },
  "2": { class_type: "KSampler", inputs: { seed: 7, steps: 20, positive: ["1", 0] } },
  "3": { class_type: "SaveImage", inputs: { filename_prefix: "fox", images: ["2", 0] } },
  "4": { class_type: "LoadImage", inputs: { image: "in.png" } },
};
const GRAPH_BASE64 = Buffer.from(JSON.stringify(GRAPH)).toString("base64");

interface FieldSpec {
  id: string;
  label: string;
  type: string;
  default: string | number | boolean;
}

interface WireRecord {
  id: string;
  operation: string | null;
  status: string;
  outputs: string[];
}

interface RefEntry {
  asset: string;
  role: string;
}

interface CrossState {
  components: {
    proj: { records: WireRecord[] };
    workflow: { items: Record<string, { id: string; name: string; fields: FieldSpec[] }> };
    char: { items: Record<string, { id: string; name: string; references: RefEntry[] }> };
    loc: { items: Record<string, { id: string; name: string; references: RefEntry[] }> };
    style: { items: Record<string, { id: string; name: string; references: RefEntry[] }> };
    doc: { items: Record<string, { id: string; name: string }> };
    asset: { items: Record<string, { review: string }> };
  };
}

function stateOf(page: Page, projectId: string): Promise<CrossState> {
  return page.evaluate<CrossState>(
    `fetch("/api/cs/state?project=${encodeURIComponent(projectId)}").then((response) => response.json())`,
  );
}

async function stageGraph(page: Page, projectId: string): Promise<string> {
  const answer = await page.evaluate<{ status: number; asset: string }>(
    `fetch("/api/cs/asset/stage?project=${encodeURIComponent(projectId)}&name=fox.json&mime=${encodeURIComponent("application/json")}", {
      method: "POST",
      body: Uint8Array.from(atob(${JSON.stringify(GRAPH_BASE64)}), (c) => c.charCodeAt(0)),
    }).then(async (response) => ({ status: response.status, asset: (await response.json()).asset }))`,
  );
  expect(answer.status).toBe(200);
  return answer.asset;
}

function calledTool(request: FakeRequest): boolean {
  const start = request.messages.findLastIndex(
    (message) => message.role === "user" && /^cs-turn:/m.test(message.text),
  );
  return start >= 0 && request.messages.slice(start + 1).some((message) => message.role === "tool");
}

function mentionBlocks(request: FakeRequest | undefined): string[] {
  return (request?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => message.text)
    .filter((text) => text.includes("The message above points at these things of the project:"));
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

async function submitReferenceKind(page: Page, kindLabel?: string): Promise<void> {
  await page.locator("[data-cs-gallery-detail-add-ref]").click(step);
  const dialog = page.locator("[data-cs-gallery-ref-dialog]");
  await dialog.waitFor(step);
  if (kindLabel !== undefined) {
    await dialog
      .locator("[data-cs-gallery-ref-kind]")
      .getByText(kindLabel, { exact: true })
      .click();
  }
  const newRole = dialog.locator("[data-cs-gallery-ref-new-role]");
  if ((await newRole.count()) > 0) {
    await newRole.fill("main");
  }
  await page.locator("[data-cs-gallery-ref-submit]").click(step);
  await dialog.waitFor({ state: "detached", ...step });
}

test("cross-view navigation, gallery send, 5-view citations, card jumps, and history jumps", async () => {
  let wfId = "";
  const script: FakeScript = (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Cross-view chat" };
    const turn = turnOf(request);
    if (turn === "cite-all") return { text: "cited five items" };
    if (turn === "make-doc") {
      return calledTool(request)
        ? { text: "created agent doc" }
        : {
            toolCalls: [
              {
                name: "cs_doc_create",
                arguments: { name: "에이전트 메모", content: "본문", reason: "테스트 문서 생성" },
              },
            ],
          };
    }
    if (turn === "make-gen") {
      return calledTool(request)
        ? { text: "started agent generation" }
        : {
            toolCalls: [
              {
                name: "cs_gen_run",
                arguments: { workflow: wfId, reason: "테스트 생성 실행" },
              },
            ],
          };
    }
    return { text: `ok (${turn ?? "plain"})` };
  };

  const providerPatch = patchFile(
    [{ insert: [{ id: "cs-test-catalog-provider", name: PROVIDER_PATH }] }],
    "provider.patch.yml",
  );
  const llm = await startFakeLlm(script);
  try {
    const dsh = await launchDsh({ patches: [llm.patch, componentPatch(), providerPatch] });
    try {
      const session = await openPage(dsh.url, {
        modelConfigured: true,
        viewport: GALLERY_WIDE_VIEWPORT,
      });
      try {
        const { page } = session;
        const project = await createProject(page);
        const chat = visibleChat(page);

        // Seed assets, workflow, character, location, style, and document.
        const heroId = await uploadAsset(page, project.id, "hero.png", PNG_RED_BASE64);
        const wfCreated = await runOperation(page, project.id, "workflow.create", {}, [
          { role: "file", ref: await stageGraph(page, project.id) },
        ]);
        wfId = wfCreated.id;
        const beforeWf = await stateOf(page, project.id);
        const rawFields = beforeWf.components.workflow.items[wfId]?.fields ?? [];
        await runOperation(page, project.id, "workflow.update", {
          workflow: wfId,
          name: "FoxFlow",
          target: { provider: "fake", target: "one" },
          fields: rawFields.map((field) =>
            field.id === "4.image" ? { ...field, type: "image" } : field,
          ),
        });
        const charCreated = await runOperation(page, project.id, "char.create", {
          name: "서연",
          summary: "주인공",
        });
        const charId = charCreated.id;
        const locCreated = await runOperation(page, project.id, "loc.create", {
          name: "옥상",
          summary: "야경",
        });
        const locId = locCreated.id;
        const styleCreated = await runOperation(page, project.id, "style.create", {
          name: "필름룩",
          summary: "35mm",
        });
        const styleId = styleCreated.id;
        const docCreated = await runOperation(page, project.id, "doc.create", {
          name: "시놉시스",
          content: "1화 줄거리 본문",
        });
        const docId = docCreated.id;
        await runOperation(page, project.id, "gen.settings", { agent_run: true });

        // 1. Gallery -> "워크플로 입력으로 사용" -> cs-workflow run -> "배치 보기" -> cs-generation -> workflow link & output gallery jump.
        await page.locator('[data-cs-view-tab="cs-gallery"]').click(step);
        const gallery = page.locator(`[data-cs-gallery="${project.id}"]`);
        await gallery.waitFor(step);
        await gallery.locator(`[data-cs-asset="${heroId}"]`).click(step);
        await gallery.locator(`[data-cs-gallery-detail="${heroId}"]`).waitFor(step);

        await gallery.locator("[data-cs-gallery-detail-use-workflow]").click(step);
        await page.locator("[data-cs-gallery-wf-dialog]").waitFor(step);
        await page.locator("[data-cs-gallery-wf-submit]").click(step);

        const wfRoot = page.locator(`[data-cs-workflow="${project.id}"]`);
        await wfRoot.locator(`[data-cs-wf-detail="${wfId}"]`).waitFor(step);
        await wfRoot.locator(`[data-cs-wf-run-media="${heroId}"]`).waitFor(step);

        await wfRoot.locator("[data-cs-wf-run-submit]").click(step);
        const openBatchBtn = wfRoot.locator("[data-cs-wf-open-batch]");
        await openBatchBtn.waitFor(step);
        const batchId = await wfRoot
          .locator("[data-cs-wf-run-started]")
          .getAttribute("data-cs-wf-run-started");
        if (batchId === null) throw new Error("Missing started batch record id.");
        await openBatchBtn.click(step);

        const genRoot = page.locator(`[data-cs-generation="${project.id}"]`);
        await genRoot.locator(`[data-cs-gen-detail="${batchId}"]`).waitFor(step);
        await expect
          .poll(
            () =>
              genRoot
                .locator(`[data-cs-gen-detail="${batchId}"]`)
                .getAttribute("data-cs-gen-detail-status"),
            step,
          )
          .toBe("done");

        // Clickable workflow link -> cs-workflow detail
        await genRoot.locator(`[data-cs-gen-detail-workflow="${wfId}"]`).click(step);
        await wfRoot.locator(`[data-cs-wf-detail="${wfId}"]`).waitFor(step);

        // Return to cs-generation, then click output "갤러리" button -> cs-gallery focuses pending output.
        await page.locator('[data-cs-view-tab="cs-generation"]').click(step);
        await genRoot.locator(`[data-cs-gen-item="${batchId}"]`).click(step);
        await genRoot.locator(`[data-cs-gen-detail="${batchId}"]`).waitFor(step);
        const afterRunState = await stateOf(page, project.id);
        const batchRecord = afterRunState.components.proj.records.find((r) => r.id === batchId);
        const genOutId = batchRecord?.outputs[0];
        if (genOutId === undefined) throw new Error("Missing generation output asset id.");
        await genRoot
          .locator(`[data-cs-gen-output="${genOutId}"] [data-cs-gen-output-gallery]`)
          .click(step);
        await gallery.locator(`[data-cs-gallery-detail="${genOutId}"]`).waitFor(step);

        // 2. Gallery -> "레퍼런스로 추가" across character, location, style.
        const heroTile = gallery.locator(`[data-cs-asset="${heroId}"]`);
        await heroTile.scrollIntoViewIfNeeded(step);
        await heroTile.click(step);
        await gallery.locator(`[data-cs-gallery-detail="${heroId}"]`).waitFor(step);
        await submitReferenceKind(page);
        await submitReferenceKind(page, "장소");
        await submitReferenceKind(page, "화풍");

        await expect
          .poll(async () => {
            const st = await stateOf(page, project.id);
            const hasChar = (st.components.char.items[charId]?.references ?? []).some(
              (r) => r.asset === heroId,
            );
            const hasLoc = (st.components.loc.items[locId]?.references ?? []).some(
              (r) => r.asset === heroId,
            );
            const hasStyle = (st.components.style.items[styleId]?.references ?? []).some(
              (r) => r.asset === heroId,
            );
            return hasChar && hasLoc && hasStyle;
          }, step)
          .toBe(true);

        // 3. Click "채팅에 인용" in all 5 detail views -> composer holds all 5 cs: citations -> FakeLLM receives cs-mentions.
        const inputBox = chat.locator('[contenteditable="true"]').first();
        await inputBox.click(step);
        await page.keyboard.type("cs-turn:cite-all inspect five citations ");
        await expect
          .poll(async () => (await inputBox.textContent()) ?? "", step)
          .toContain("cs-turn:cite-all");

        await gallery.locator("[data-cs-gallery-detail-cite]").click(step);
        await expect
          .poll(async () => (await inputBox.textContent()) ?? "", step)
          .toContain(`cs:asset/${heroId}`);

        await page.locator('[data-cs-view-tab="cs-character"]').click(step);
        const charRoot = page.locator(`[data-cs-char="${project.id}"]`);
        await charRoot.locator(`[data-cs-char-item="${charId}"]`).click(step);
        await charRoot.locator("[data-cs-char-cite]").click(step);
        await expect
          .poll(async () => (await inputBox.textContent()) ?? "", step)
          .toContain(`cs:character/${charId}`);

        await page.locator('[data-cs-view-tab="cs-document"]').click(step);
        const docRoot = page.locator(`[data-cs-document="${project.id}"]`);
        await docRoot.locator(`[data-cs-doc-item="${docId}"]`).click(step);
        await docRoot.locator(`[data-cs-doc-detail="${docId}"]`).waitFor(step);
        await docRoot.locator("[data-cs-doc-cite]").click(step);
        await expect
          .poll(async () => (await inputBox.textContent()) ?? "", step)
          .toContain(`cs:document/${docId}`);

        await page.locator('[data-cs-view-tab="cs-workflow"]').click(step);
        await wfRoot.locator(`[data-cs-wf-item="${wfId}"]`).click(step);
        await wfRoot.locator(`[data-cs-wf-detail="${wfId}"]`).waitFor(step);
        await wfRoot.locator("[data-cs-wf-cite]").click(step);
        await expect
          .poll(async () => (await inputBox.textContent()) ?? "", step)
          .toContain(`cs:workflow/${wfId}`);

        await page.locator('[data-cs-view-tab="cs-generation"]').click(step);
        await genRoot.locator(`[data-cs-gen-item="${batchId}"]`).click(step);
        await genRoot.locator(`[data-cs-gen-detail="${batchId}"]`).waitFor(step);
        await genRoot.locator("[data-cs-gen-detail-cite]").click(step);

        await expect
          .poll(async () => {
            const text = (await inputBox.textContent()) ?? "";
            return (
              text.includes("cs-turn:cite-all") &&
              text.includes(`cs:asset/${heroId}`) &&
              text.includes(`cs:character/${charId}`) &&
              text.includes(`cs:document/${docId}`) &&
              text.includes(`cs:workflow/${wfId}`) &&
              text.includes(`cs:record/${batchId}`)
            );
          }, step)
          .toBe(true);

        await chat.locator(DSH_CHAT.primary).click(step);
        await expect
          .poll(() => agentRequests(llm, "cite-all").length, {
            ...turnStep,
            message: `cite-all not received by FakeLlm; requests=${String(llm.requests.length)}`,
          })
          .toBeGreaterThanOrEqual(1);
        await seeText(chat, "cited five items");
        await waitIdle(page);

        const [citeReq] = agentRequests(llm, "cite-all");
        const [mentionsBlock] = mentionBlocks(citeReq);
        if (mentionsBlock === undefined) throw new Error("Missing cs-mentions block.");
        expect(mentionsBlock).toContain(`asset ${heroId}`);
        expect(mentionsBlock).toContain(`character ${charId}`);
        expect(mentionsBlock).toContain(`document ${docId}`);
        expect(mentionsBlock).toContain(`workflow ${wfId}`);
        expect(mentionsBlock).toContain(`record ${batchId}`);

        // 4. Chat cards: "열기" & thumbnail clicks focus document, gallery, and generation.
        await send(page, "cs-turn:make-doc write agent doc");
        await seeText(chat, "created agent doc");
        await waitIdle(page);
        const docOpenBtn = chat.locator(
          '[data-cs-tool="cs_doc_create"] [data-cs-card-open="cs-document"]',
        );
        await unfoldTurnProcess(chat, 2, docOpenBtn);
        const stateWithAgentDoc = await stateOf(page, project.id);
        const agentDocEntry = Object.values(stateWithAgentDoc.components.doc.items).find(
          (item) => item.name === "에이전트 메모",
        );
        if (agentDocEntry === undefined) throw new Error("Missing agent-created doc.");
        await docOpenBtn.click(step);
        await docRoot.locator(`[data-cs-doc-detail="${agentDocEntry.id}"]`).waitFor(step);

        await send(page, "cs-turn:make-gen generate via agent");
        await seeText(chat, "started agent generation");
        await waitIdle(page);
        await expect
          .poll(async () => {
            const st = await stateOf(page, project.id);
            const rec = st.components.proj.records.find(
              (r) => r.operation === "gen.run" && r.id !== batchId,
            );
            return rec?.status === "done" ? rec : null;
          }, turnStep)
          .not.toBeNull();

        const postGenState = await stateOf(page, project.id);
        const agentBatch = postGenState.components.proj.records.find(
          (r) => r.operation === "gen.run" && r.id !== batchId,
        );
        const agentOutId = agentBatch?.outputs[0];
        if (agentBatch === undefined || agentOutId === undefined) {
          throw new Error("Missing agent generation batch or output.");
        }

        const tailThumb = chat.locator(
          `[data-cs-turn-outputs] [data-cs-card-asset="${agentOutId}"]`,
        );
        await tailThumb.waitFor(step);
        await tailThumb.click(step);
        await gallery.locator(`[data-cs-gallery-detail="${agentOutId}"]`).waitFor(step);

        const genCardOpen = chat.locator(
          '[data-cs-tool="cs_gen_run"] [data-cs-card-open="cs-generation"]',
        );
        await unfoldTurnProcess(chat, 3, genCardOpen);
        await genCardOpen.click(step);
        await genRoot.locator(`[data-cs-gen-detail="${agentBatch.id}"]`).waitFor(step);

        // 5. History ("cs-history" and "cs-right-history") jumps & thumb click.
        await page.locator('[data-cs-view-tab="cs-history"]').click(step);
        const histRoot = page.locator(`[data-cs-history="${project.id}"]`);
        await histRoot.waitFor(step);

        await histRoot
          .locator(`[data-cs-history-row="${docId}"] [data-cs-history-open="cs-document"]`)
          .click(step);
        await docRoot.locator(`[data-cs-doc-detail="${docId}"]`).waitFor(step);

        await page.locator('[data-cs-view-tab="cs-history"]').click(step);
        await histRoot
          .locator(`[data-cs-history-row="${batchId}"] [data-cs-history-thumb="${genOutId}"]`)
          .click(step);
        await gallery.locator(`[data-cs-gallery-detail="${genOutId}"]`).waitFor(step);

        await page
          .locator('[data-sidebar-right-open] [role="tab"], [data-dockkit-pane] [role="tab"]')
          .filter({ hasText: "기록" })
          .locator("visible=true")
          .first()
          .click(step);
        const rightHist = page.locator(`[data-cs-right-history="${project.id}"]`);
        await rightHist.waitFor(step);
        await rightHist
          .locator(
            `[data-cs-right-history-row="${charId}"] [data-cs-right-history-open="cs-character"]`,
          )
          .click(step);
        await charRoot.locator("[data-cs-char-detail-name]").waitFor(step);
        expect(await charRoot.locator("[data-cs-char-detail-name]").innerText()).toBe("서연");

        expect(session.issues).toEqual([]);
      } finally {
        await session.close();
      }
    } finally {
      await dsh.stop();
    }
  } finally {
    await llm.close();
  }
});

const mobileScript: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) return { text: "Mobile jump chat" };
  const turn = turnOf(request);
  if (turn === "make-doc") {
    return calledTool(request)
      ? { text: "mobile doc ready" }
      : {
          toolCalls: [
            {
              name: "cs_doc_create",
              arguments: { name: "모바일 대본", content: "테스트 본문", reason: "모바일 확인" },
            },
          ],
        };
  }
  return { text: "ok" };
};

test("dark theme and mobile (<768px) card jump collapses fullscreen chat without overflow", async () => {
  const llm = await startFakeLlm(mobileScript);
  try {
    const dsh = await launchDsh({ patches: [llm.patch, componentPatch()] });
    try {
      const session = await openPage(dsh.url, {
        modelConfigured: true,
        colorScheme: "dark",
        viewport: MOBILE_VIEWPORT,
        hasTouch: true,
        isMobile: true,
      });
      try {
        const { page } = session;

        // Open mobile left drawer -> create project -> drawer collapses, project frame stays uncovered.
        const opener = page.locator("[data-sidebar-opener]");
        await opener.waitFor({ state: "visible", ...step });
        await opener.click(step);
        await page.locator("[data-cs-new-project]").click(step);
        const frame = page.locator("[data-cs-project-frame]");
        await frame.waitFor(step);
        const projectId = await frame.getAttribute("data-cs-project-frame");
        if (projectId === null) throw new Error("Missing project frame id.");

        // Open fullscreen chat drawer and trigger cs_doc_create.
        await page.locator("[data-cs-open-chat]").click(step);
        const chat = visibleChat(page);
        await chat.waitFor(step);
        await send(page, "cs-turn:make-doc create doc");
        await seeText(chat, "mobile doc ready");
        await waitIdle(page);
        const openBtn = chat.locator(
          '[data-cs-tool="cs_doc_create"] [data-cs-card-open="cs-document"]',
        );
        await unfoldTurnProcess(chat, 1, openBtn);
        await openBtn.click(step);

        // Fullscreen right chat must collapse so the focused document detail is visible cleanly.
        await expect.poll(() => visibleChat(page).count(), step).toBe(0);
        const docRoot = page.locator(`[data-cs-document="${projectId}"]`);
        await docRoot.locator("[data-cs-doc-detail]").waitFor(step);
        const noOverflow = await page.evaluate<boolean>(
          `document.documentElement.scrollWidth <= window.innerWidth`,
        );
        expect(noOverflow).toBe(true);
        expect(session.issues).toEqual([]);
      } finally {
        await session.close();
      }
    } finally {
      await dsh.stop();
    }
  } finally {
    await llm.close();
  }
});
