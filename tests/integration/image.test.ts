// External OpenAI-compatible image generation/editing API (@cs/image-provider, @cs/image, stage
// 6-1b, docs/PLAN_6-1b.md) on a real dsh: default launch without CS_IMAGE_* hides image tools; with
// CS_IMAGE_* set, the agent lists targets, proposes generation (accepted via UI card), tracks
// character lineage & stale propagation, runs /v1/images/edits multipart uploads after agent_run=true,
// strips Authorization off-origin on cross-origin signed downloads, inspects PNG output via
// cs_media_inspect, and never leaks CS_IMAGE_KEY_REF secrets or signed query tokens on failures.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { makeImagePng } from "../../packages/catalog/src/testing/fake-provider.ts";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  IMAGE_TOOLS,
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
import type { ListedProject } from "./chat-rig.ts";
import { PNG_BLUE_BASE64, uploadAsset } from "./gallery-rig.ts";

const HAS_FFMPEG =
  spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

const SECRET = "cs-image-secret-key-456789/xyz";
const SIGNED_SIG = "sig-token-cross-origin-998877";
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

afterEach(removeTempFiles);

type ImageServerMode = "normal" | "err401" | "err500" | "signedErr";

interface StorageRecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
}

interface FakeStorageServer {
  origin: string;
  port: number;
  requests: StorageRecordedRequest[];
  close(): Promise<void>;
}

interface ImageRecordedRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  jsonBody: Record<string, unknown> | null;
  rawBody: Buffer;
}

interface FakeImageServer {
  baseURL: string;
  port: number;
  requests: ImageRecordedRequest[];
  setMode(mode: ImageServerMode): void;
  close(): Promise<void>;
}

function countPngMagic(buffer: Buffer): number {
  let count = 0;
  let offset = 0;
  while (offset < buffer.byteLength) {
    const found = buffer.indexOf(PNG_MAGIC, offset);
    if (found === -1) break;
    count += 1;
    offset = found + PNG_MAGIC.byteLength;
  }
  return count;
}

async function startFakeStorageServer(): Promise<FakeStorageServer> {
  const requests: StorageRecordedRequest[] = [];
  const server = createServer((req, res) => {
    const url = req.url ?? "";
    requests.push({
      method: req.method ?? "",
      url,
      headers: req.headers,
    });
    if (url.startsWith("/signed/fail.png")) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "signed asset missing" }));
      return;
    }
    if (url.startsWith("/signed/edited.png")) {
      const png = makeImagePng([90, 40, 200]);
      res.writeHead(200, {
        "content-type": "image/png",
        "content-length": String(png.byteLength),
      });
      res.end(Buffer.from(png));
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    throw new Error("Fake storage server has no port.");
  }
  const { port }: AddressInfo = addr;
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    port,
    requests,
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

async function startFakeImageServer(storageOrigin: string): Promise<FakeImageServer> {
  let currentMode: ImageServerMode = "normal";
  const requests: ImageRecordedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks);
      const path = req.url ?? "";
      const contentType = req.headers["content-type"] ?? "";
      let jsonBody: Record<string, unknown> | null = null;
      if (contentType.includes("application/json")) {
        try {
          const value: unknown = JSON.parse(rawBody.toString("utf8"));
          if (typeof value === "object" && value !== null && !Array.isArray(value)) {
            jsonBody = Object.fromEntries(Object.entries(value));
          }
        } catch {
          jsonBody = null;
        }
      }
      requests.push({
        method: req.method ?? "",
        path,
        headers: req.headers,
        jsonBody,
        rawBody,
      });

      if (currentMode === "err401") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: `bad auth ${SECRET}` } }));
        return;
      }
      if (currentMode === "err500") {
        const escaped = SECRET.replaceAll("/", "\\/");
        const encoded = encodeURIComponent(SECRET);
        res.writeHead(500, { "content-type": "application/json" });
        res.end(`{"detail":${JSON.stringify(SECRET)},"esc":"${escaped}","pct":"${encoded}"}`);
        return;
      }
      if (currentMode === "signedErr") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ url: `${storageOrigin}/signed/fail.png?sig=${SIGNED_SIG}` }],
          }),
        );
        return;
      }
      if (path.endsWith("/images/edits")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ url: `${storageOrigin}/signed/edited.png?sig=${SIGNED_SIG}` }],
          }),
        );
        return;
      }
      const pngB64 = Buffer.from(makeImagePng([200, 80, 40])).toString("base64");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: [{ b64_json: pngB64, revised_prompt: "Revised harbor shot" }],
        }),
      );
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    throw new Error("Fake image server has no port.");
  }
  const { port }: AddressInfo = addr;
  return {
    baseURL: `http://127.0.0.1:${String(port)}/v1`,
    port,
    requests,
    setMode(mode) {
      currentMode = mode;
    },
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

interface Answer<T> {
  status: number;
  body: T;
}

interface WireRecord {
  id: string;
  operation: string | null;
  status: string;
  actor: string;
  inputs: Array<{ role: string; ref: Record<string, unknown> }>;
  outputs: string[];
  error?: { code: string; message: string };
}

interface WireAsset {
  id: string;
  mime: string;
  name: string;
  width?: number | null;
  height?: number | null;
}

interface WireStateBody {
  assets: WireAsset[];
  components: {
    proj: {
      records: WireRecord[];
      stale: Record<string, string>;
      proposals: Record<string, { id: string; operation: string; status: string }>;
    };
    asset: { items: Record<string, { origin: string; review: string }> };
    image?: { settings: { agent_run: boolean } };
  };
}

function stateOf(page: Page, project: ListedProject): Promise<WireStateBody> {
  return page.evaluate<WireStateBody>(
    `fetch("/api/cs/state?project=${project.id}").then((response) => response.json())`,
  );
}

function postJson<T>(page: Page, path: string, body: unknown): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: ${JSON.stringify(JSON.stringify(body))},
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
}

function tailCard(chat: Locator, proposal: string): Locator {
  return chat.locator(`[data-cs-turn-tail] [data-cs-proposal="${proposal}"]`);
}

function toolMessagesInTurn(request: FakeRequest, turn: string): string[] {
  const promptIndex = request.messages.findLastIndex(
    (message) => message.role === "user" && message.text.includes(`cs-turn:${turn}`),
  );
  if (promptIndex === -1) return [];
  return request.messages
    .slice(promptIndex + 1)
    .filter((message) => message.role === "tool")
    .map((message) => message.text);
}

const UNCONFIGURED_SCRIPT: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) return { text: "Image unconfigured" };
  return { text: "ready" };
};

function makeConfiguredScript(editAssets: () => { source: string; mask: string }): FakeScript {
  return (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Image studio" };
    const turn = turnOf(request);
    if (turn === undefined) return { text: "plain reply" };
    const toolsDone = toolMessagesInTurn(request, turn);

    if (turn === "targets") {
      if (toolsDone.length === 0) {
        return { toolCalls: [{ name: "cs_image_targets", arguments: { reason: "list targets" } }] };
      }
      return { text: "listed targets" };
    }
    if (turn === "propose") {
      if (toolsDone.length === 0) {
        return {
          toolCalls: [
            {
              name: "cs_image_generate",
              arguments: {
                prompt: "Hana on misty pier",
                model: "gpt-image-1",
                size: "1024x1024",
                label: "Pier Shot",
                characters: ["Hana"],
                reason: "generate key shot",
              },
            },
          ],
        };
      }
      return { text: "proposed image" };
    }
    if (turn === "edit") {
      if (toolsDone.length === 0) {
        const { source, mask } = editAssets();
        return {
          toolCalls: [
            {
              name: "cs_image_generate",
              arguments: {
                prompt: "Add lantern in mask",
                label: "Pier Edit",
                inputs: { images: [source], mask },
                reason: "edit key shot with mask",
              },
            },
          ],
        };
      }
      if (toolsDone.length === 1) {
        const recMatch = /^pending\s+(\S+):/m.exec(toolsDone[0] ?? "");
        const recId = recMatch?.[1] ?? "";
        return { toolCalls: [{ name: "cs_proj_wait", arguments: { records: [recId] } }] };
      }
      if (toolsDone.length === 2) {
        const assetMatch = /^- image:\s+(\S+)\s+/m.exec(toolsDone[1] ?? "");
        const assetId = assetMatch?.[1] ?? "";
        return {
          toolCalls: [
            {
              name: "cs_media_inspect",
              arguments: { inputs: { source: [assetId] }, reason: "inspect edited png" },
            },
          ],
        };
      }
      return { text: "done (edit)" };
    }
    if (turn === "err401" || turn === "err500" || turn === "signedErr") {
      if (toolsDone.length === 0) {
        return {
          toolCalls: [
            {
              name: "cs_image_generate",
              arguments: {
                prompt: `Error probe ${turn}`,
                reason: `trigger ${turn}`,
              },
            },
          ],
        };
      }
      if (toolsDone.length === 1) {
        const recMatch = /^pending\s+(\S+):/m.exec(toolsDone[0] ?? "");
        const recId = recMatch?.[1] ?? "";
        return { toolCalls: [{ name: "cs_proj_wait", arguments: { records: [recId] } }] };
      }
      return { text: `done (${turn})` };
    }
    return { text: "plain reply" };
  };
}

test("default launch without image API config hides image tools while keeping image.settings operation", async () => {
  await withChat(UNCONFIGURED_SCRIPT, async ({ llm, session, page }) => {
    await createProject(page);
    const operations = await page.evaluate<Array<{ name: string; agent: string }>>(
      `fetch("/api/cs/operations").then((response) => response.json())`,
    );
    expect(operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "image.settings", agent: "none" })]),
    );
    expect(operations.map((op) => op.name)).not.toContain("image.targets");
    expect(operations.map((op) => op.name)).not.toContain("image.generate");

    const catalog = await page.evaluate<Array<{ primitive: string }>>(
      `fetch("/api/cs/catalog").then((response) => response.json())`,
    );
    expect(catalog.map((entry) => entry.primitive)).not.toContain("image");

    const chat = visibleChat(page);
    await send(page, "cs-turn:check verify hidden tools");
    await seeText(chat, "ready");
    await waitIdle(page);

    const [first] = agentRequests(llm, "check");
    const tools = first?.tools ?? [];
    for (const imageTool of IMAGE_TOOLS) {
      expect(tools).not.toContain(imageTool);
    }
    expect(tools).not.toContain("cs_image_settings");
    expect(llm.requests.map((request) => request.state)).not.toContain("failed");
    expect(session.issues).toEqual([]);
  });
});

test("configured image API runs targets, proposal card, lineage/stale, multipart edits without off-origin auth, and scrubs secrets/tokens", async () => {
  const storage = await startFakeStorageServer();
  const imageApi = await startFakeImageServer(storage.origin);
  let editSource = "";
  let editMask = "";

  try {
    await withChat(
      makeConfiguredScript(() => ({ source: editSource, mask: editMask })),
      async ({ dsh, llm, session, page }) => {
        const project = await createProject(page);
        const chat = visibleChat(page);

        // Catalog entry exposes model list and edit support without baseURL or secret.
        const catalog = await page.evaluate<
          Array<{
            primitive: string;
            provider: string;
            target: string;
            facts: {
              defaultModel?: string;
              supportsEdit?: boolean;
              models?: Array<{ id: string; label: string }>;
            } | null;
          }>
        >(`fetch("/api/cs/catalog").then((response) => response.json())`);
        const imageEntry = catalog.find(
          (entry) => entry.primitive === "image" && entry.provider === "image-api",
        );
        expect(imageEntry).toMatchObject({
          primitive: "image",
          provider: "image-api",
          target: "default",
          facts: {
            defaultModel: "gpt-image-1",
            supportsEdit: true,
            models: [
              { id: "gpt-image-1", label: "GPT Image 1" },
              { id: "flux-pro", label: "Flux Pro" },
            ],
          },
        });
        expect(JSON.stringify(catalog)).not.toContain(imageApi.baseURL);
        expect(JSON.stringify(catalog)).not.toContain(SECRET);

        // 1. cs_image_targets lists target + models without address or secret.
        await send(page, "cs-turn:targets list image targets");
        await seeText(chat, "listed targets");
        await waitIdle(page);
        const targetReqs = agentRequests(llm, "targets");
        expect(targetReqs[0]?.tools).toEqual(expect.arrayContaining(IMAGE_TOOLS));
        expect(targetReqs[0]?.tools).not.toContain("cs_image_settings");
        const lastTargetReq = targetReqs.at(-1);
        if (lastTargetReq === undefined) throw new Error("Expected targets agent request.");
        const targetsToolText = toolMessagesInTurn(lastTargetReq, "targets").at(-1) ?? "";
        expect(targetsToolText).toContain("image-api");
        expect(targetsToolText).toContain("gpt-image-1");
        expect(targetsToolText).toContain("flux-pro");
        expect(targetsToolText).not.toContain(imageApi.baseURL);
        expect(targetsToolText).not.toContain(String(imageApi.port));
        expect(targetsToolText).not.toContain(SECRET);

        // 2. Create character Hana and propose generation -> card shows Korean summary -> accept triggers /images/generations.
        const createdChar = await postJson<WireRecord>(page, "/api/cs/operation", {
          project: project.id,
          operation: "char.create",
          params: { name: "Hana", summary: "Harbor detective" },
          surface: "view",
        });
        expect(createdChar.status).toBe(200);
        const charId = createdChar.body.id;

        await send(page, "cs-turn:propose draw Hana on pier");
        await seeText(chat, "proposed image");
        await waitIdle(page);
        expect(imageApi.requests).toHaveLength(0);

        const proposalsBefore = Object.values(
          (await stateOf(page, project)).components.proj.proposals,
        );
        const imageProposal = proposalsBefore.find((p) => p.operation === "image.generate");
        expect(imageProposal).toMatchObject({ status: "pending" });
        if (imageProposal === undefined) throw new Error("Expected an image.generate proposal.");

        const card = tailCard(chat, imageProposal.id);
        await card.waitFor({ timeout: STEP_TIMEOUT_MS });
        const cardText = (await card.textContent()) ?? "";
        expect(cardText).toContain("프롬프트");
        expect(cardText).toContain("모델");
        expect(cardText).toContain("크기");
        expect(cardText).toContain("Pier Shot");
        expect(cardText).toContain("gpt-image-1");
        expect(cardText).toContain("Hana on misty pier");
        expect(cardText).toContain("1024x1024");
        await card.locator("[data-cs-proposal-accept]").click();

        await expect
          .poll(
            async () =>
              (await stateOf(page, project)).components.proj.records
                .filter((r) => r.operation === "image.generate")
                .map((r) => r.status),
            { timeout: TURN_TIMEOUT_MS },
          )
          .toEqual(["done"]);

        expect(imageApi.requests).toHaveLength(1);
        expect(imageApi.requests[0]?.path).toBe("/v1/images/generations");
        expect(imageApi.requests[0]?.headers["authorization"]).toBe(`Bearer ${SECRET}`);
        expect(imageApi.requests[0]?.jsonBody).toEqual({
          model: "gpt-image-1",
          prompt: "Hana on misty pier",
          size: "1024x1024",
        });

        const stateAfterFirst = await stateOf(page, project);
        const firstGen = stateAfterFirst.components.proj.records.find(
          (r) => r.operation === "image.generate",
        );
        if (firstGen === undefined) throw new Error("Missing first image.generate record.");
        expect(firstGen.outputs).toHaveLength(1);
        expect(firstGen.inputs).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ role: "reference", ref: { character: charId, version: 1 } }),
          ]),
        );
        const firstAssetId = firstGen.outputs[0];
        if (firstAssetId === undefined) throw new Error("Missing generated image asset ID.");
        expect(stateAfterFirst.components.asset.items[firstAssetId]).toMatchObject({
          origin: "output",
          review: "pending",
        });
        expect(stateAfterFirst.assets.find((a) => a.id === firstAssetId)?.mime).toBe("image/png");
        if (HAS_FFMPEG) {
          await expect
            .poll(
              async () =>
                (await stateOf(page, project)).assets.find((a) => a.id === firstAssetId)?.width ??
                0,
              { timeout: STEP_TIMEOUT_MS },
            )
            .toBeGreaterThan(0);
        }

        // Updating Hana supersedes v1 and marks firstGen stale.
        const updatedChar = await postJson<WireRecord>(page, "/api/cs/operation", {
          project: project.id,
          operation: "char.update",
          params: { character: charId, changes: { summary: "Updated look" } },
          surface: "view",
        });
        expect(updatedChar.status).toBe(200);
        expect(
          Object.hasOwn((await stateOf(page, project)).components.proj.stale, firstGen.id),
        ).toBe(true);

        // 3. Upload PNG mask, enable agent_run=true, run /images/edits -> off-origin signed URL -> cs_media_inspect.
        editSource = firstAssetId;
        editMask = await uploadAsset(page, project.id, "mask.png", PNG_BLUE_BASE64, "image/png");
        const allowAgent = await postJson<WireRecord>(page, "/api/cs/operation", {
          project: project.id,
          operation: "image.settings",
          params: { agent_run: true },
          surface: "view",
        });
        expect(allowAgent.status).toBe(200);

        await send(page, "cs-turn:edit add lantern with mask");
        await seeText(chat, "done (edit)");
        await waitIdle(page);

        const lastEditReq = agentRequests(llm, "edit").at(-1);
        if (lastEditReq === undefined) throw new Error("Expected edit agent request.");
        const editTools = toolMessagesInTurn(lastEditReq, "edit");
        expect(editTools[0] ?? "").toMatch(/^pending\s+/);
        expect(editTools[2] ?? "").toContain('"media_type":"image/png"');

        expect(imageApi.requests).toHaveLength(2);
        const editHttp = imageApi.requests[1];
        expect(editHttp?.path).toBe("/v1/images/edits");
        expect(editHttp?.headers["authorization"]).toBe(`Bearer ${SECRET}`);
        expect(editHttp?.headers["content-type"]).toMatch(/^multipart\/form-data;/);
        if (editHttp === undefined) throw new Error("Missing edit HTTP record.");
        expect(editHttp.rawBody.includes('name="image"')).toBe(true);
        expect(editHttp.rawBody.includes('name="mask"')).toBe(true);
        expect(countPngMagic(editHttp.rawBody)).toBe(2);

        // Signed storage server must receive GET with query token and ZERO Authorization header!
        expect(storage.requests).toHaveLength(1);
        expect(storage.requests[0]?.url).toBe(`/signed/edited.png?sig=${SIGNED_SIG}`);
        expect(storage.requests[0]?.headers["authorization"]).toBeUndefined();

        // 4. Error responses (401, 500 echoing SECRET forms, and 500 on signed URL) scrub all secrets & tokens.
        imageApi.setMode("err401");
        await send(page, "cs-turn:err401 probe 401");
        await seeText(chat, "done (err401)");
        await waitIdle(page);

        imageApi.setMode("err500");
        await send(page, "cs-turn:err500 probe 500");
        await seeText(chat, "done (err500)");
        await waitIdle(page);

        imageApi.setMode("signedErr");
        await send(page, "cs-turn:signedErr probe signed error");
        await seeText(chat, "done (signedErr)");
        await waitIdle(page);

        const finalState = await stateOf(page, project);
        const failedRecords = finalState.components.proj.records.filter(
          (r) => r.operation === "image.generate" && r.status === "failed",
        );
        expect(failedRecords).toHaveLength(3);
        for (const rec of failedRecords) {
          expect(rec.error?.code).toBe("run_failed");
        }
        expect(failedRecords[1]?.error?.message).toContain("[redacted]");

        const recordsOnDisk = readFileSync(
          join(project.path, ".comfy-studio", "records.jsonl"),
          "utf8",
        );
        const pageHtml = await page.content();
        const catalogJson = JSON.stringify(catalog);
        const stateJson = JSON.stringify(finalState);
        const llmText = JSON.stringify(llm.requests);
        const logs = dsh.output();

        const forbiddenNeedles = [
          SECRET,
          SECRET.replaceAll("/", "\\/"),
          encodeURIComponent(SECRET),
          SIGNED_SIG,
        ];
        for (const haystack of [recordsOnDisk, pageHtml, catalogJson, stateJson, llmText, logs]) {
          for (const needle of forbiddenNeedles) {
            expect(haystack).not.toContain(needle);
          }
        }

        expect(llm.requests.map((request) => request.state)).not.toContain("failed");
        expect(session.issues).toEqual([]);
      },
      {
        launch: {
          env: {
            CS_IMAGE_BASE_URL: imageApi.baseURL,
            CS_IMAGE_MODEL: "gpt-image-1",
            CS_IMAGE_KEY_REF: "CS_IMAGE_API_KEY",
            CS_IMAGE_API_KEY: SECRET,
            CS_IMAGE_MODELS: "gpt-image-1:GPT Image 1,flux-pro:Flux Pro",
          },
        },
      },
    );
  } finally {
    await imageApi.close();
    await storage.close();
  }
});
