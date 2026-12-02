// External OpenAI-compatible TTS (@cs/tts-provider, @cs/speech, stage 6-1, docs/PLAN_6-1.md)
// on a real dsh: default launch without CS_TTS_* hides speech tools; with CS_TTS_* set, the
// agent lists voices, reads character voice_hint mentions, proposes dialogue (accepted via UI card),
// runs immediately after speech.settings turns on agent_run, inspects/transcribes generated WAV
// audio, and never leaks CS_TTS_KEY_REF secrets on 401/500 failures across records, API, UI, or logs.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { makeSpeechWav } from "../../packages/catalog/src/testing/fake-provider.ts";
import { startTranscribeServer } from "../../packages/media/src/testing/transcribe-server.ts";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  SPEECH_TOOLS,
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

const HAS_FFMPEG =
  spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

const SECRET = "cs-tts-secret-key-987654/abc";

afterEach(removeTempFiles);

type TtsServerMode = "wav" | "err401" | "err500";

interface TtsRecordedRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown> | null;
}

interface FakeTtsServer {
  baseURL: string;
  port: number;
  requests: TtsRecordedRequest[];
  setMode(mode: TtsServerMode): void;
  close(): Promise<void>;
}

async function startFakeTtsServer(): Promise<FakeTtsServer> {
  let currentMode: TtsServerMode = "wav";
  const requests: TtsRecordedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let parsedBody: Record<string, unknown> | null = null;
      try {
        const value: unknown = JSON.parse(raw);
        if (typeof value === "object" && value !== null && !Array.isArray(value)) {
          parsedBody = Object.fromEntries(Object.entries(value));
        }
      } catch {
        parsedBody = null;
      }
      requests.push({
        method: req.method ?? "",
        path: req.url ?? "",
        headers: req.headers,
        body: parsedBody,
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
      const wav = makeSpeechWav(250);
      res.writeHead(200, {
        "content-type": "audio/wav",
        "content-length": String(wav.byteLength),
      });
      res.end(Buffer.from(wav));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("Fake TTS server has no port.");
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
  duration_sec?: number | null;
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
    speech?: { settings: { agent_run: boolean } };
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

function userMessagesInTurn(request: FakeRequest): string[] {
  return request.messages.filter((message) => message.role === "user").map((m) => m.text);
}

const UNCONFIGURED_SCRIPT: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) return { text: "Speech unconfigured" };
  return { text: "ready" };
};

const CONFIGURED_SCRIPT: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) return { text: "Speech studio" };
  const turn = turnOf(request);
  if (turn === undefined) return { text: "plain reply" };
  const toolsDone = toolMessagesInTurn(request, turn);

  if (turn === "voices") {
    if (toolsDone.length === 0) {
      return { toolCalls: [{ name: "cs_speech_voices", arguments: { reason: "list voices" } }] };
    }
    return { text: "listed voices" };
  }
  if (turn === "mention") {
    return { text: "read voice hint" };
  }
  if (turn === "propose") {
    if (toolsDone.length === 0) {
      return {
        toolCalls: [
          {
            name: "cs_speech_synthesize",
            arguments: {
              text: "Hello Hana",
              voice: "nova",
              label: "Scene 1 Line",
              characters: ["Hana"],
              reason: "synthesize dialogue",
            },
          },
        ],
      };
    }
    return { text: "proposed dialogue" };
  }
  if (turn === "immediate") {
    if (toolsDone.length === 0) {
      return {
        toolCalls: [
          {
            name: "cs_speech_synthesize",
            arguments: {
              text: "Second take",
              voice: "alloy",
              label: "Take 2",
              reason: "run immediately",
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
      const assetMatch = /^- audio:\s+(\S+)\s+/m.exec(toolsDone[1] ?? "");
      const assetId = assetMatch?.[1] ?? "";
      return {
        toolCalls: [
          {
            name: "cs_media_inspect",
            arguments: { inputs: { source: [assetId] }, reason: "inspect wav" },
          },
        ],
      };
    }
    if (toolsDone.length === 3 && HAS_FFMPEG) {
      const assetMatch = /^- audio:\s+(\S+)\s+/m.exec(toolsDone[1] ?? "");
      const assetId = assetMatch?.[1] ?? "";
      return {
        toolCalls: [
          {
            name: "cs_media_transcribe",
            arguments: { inputs: { source: assetId }, reason: "transcribe wav" },
          },
        ],
      };
    }
    return { text: "done (immediate)" };
  }
  if (turn === "err401" || turn === "err500") {
    if (toolsDone.length === 0) {
      return {
        toolCalls: [
          {
            name: "cs_speech_synthesize",
            arguments: {
              text: `Error probe ${turn}`,
              voice: "alloy",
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

test("default launch without TTS config hides speech tools while keeping speech.settings operation", async () => {
  await withChat(UNCONFIGURED_SCRIPT, async ({ llm, session, page }) => {
    await createProject(page);
    const operations = await page.evaluate<Array<{ name: string; agent: string }>>(
      `fetch("/api/cs/operations").then((response) => response.json())`,
    );
    expect(operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "speech.settings", agent: "none" })]),
    );
    expect(operations.map((op) => op.name)).not.toContain("speech.voices");
    expect(operations.map((op) => op.name)).not.toContain("speech.synthesize");

    const chat = visibleChat(page);
    await send(page, "cs-turn:check verify hidden tools");
    await seeText(chat, "ready");
    await waitIdle(page);

    const [first] = agentRequests(llm, "check");
    const tools = first?.tools ?? [];
    for (const speechTool of SPEECH_TOOLS) {
      expect(tools).not.toContain(speechTool);
    }
    expect(tools).not.toContain("cs_speech_settings");
    expect(llm.requests.map((request) => request.state)).not.toContain("failed");
    expect(session.issues).toEqual([]);
  });
});

test("configured TTS server runs voices, voice_hint mentions, proposal card, immediate run, media inspection, and scrubs secrets on 401/500", async () => {
  const tts = await startFakeTtsServer();
  const transcribe = await startTranscribeServer();
  transcribe.answer = () => ({
    body: {
      text: "Hello Hana",
      language: "en",
      segments: [{ start: 0, end: 0.25, text: "Hello Hana" }],
    },
  });

  try {
    await withChat(
      CONFIGURED_SCRIPT,
      async ({ dsh, llm, session, page }) => {
        const project = await createProject(page);
        const chat = visibleChat(page);

        // Catalog entry exposes model and configured voices without address or secret.
        const catalog = await page.evaluate<
          Array<{
            primitive: string;
            provider: string;
            target: string;
            facts: { model?: string; voices?: Array<{ id: string; label: string }> } | null;
          }>
        >(`fetch("/api/cs/catalog").then((response) => response.json())`);
        const speechEntry = catalog.find(
          (entry) => entry.primitive === "speech" && entry.provider === "tts",
        );
        expect(speechEntry).toMatchObject({
          primitive: "speech",
          provider: "tts",
          target: "default",
          facts: {
            model: "tts-1",
            voices: [
              { id: "alloy", label: "Alloy" },
              { id: "nova", label: "Nova" },
            ],
          },
        });
        expect(JSON.stringify(catalog)).not.toContain(tts.baseURL);
        expect(JSON.stringify(catalog)).not.toContain(SECRET);

        // 1. cs_speech_voices tool lists target + voices without address or secret.
        await send(page, "cs-turn:voices list voices");
        await seeText(chat, "listed voices");
        await waitIdle(page);
        const voiceReqs = agentRequests(llm, "voices");
        expect(voiceReqs[0]?.tools).toEqual(expect.arrayContaining(SPEECH_TOOLS));
        expect(voiceReqs[0]?.tools).not.toContain("cs_speech_settings");
        const voicesToolText = toolMessagesInTurn(voiceReqs.at(-1)!, "voices").at(-1) ?? "";
        expect(voicesToolText).toContain("tts");
        expect(voicesToolText).toContain("alloy");
        expect(voicesToolText).toContain("nova");
        expect(voicesToolText).not.toContain(tts.baseURL);
        expect(voicesToolText).not.toContain(String(tts.port));
        expect(voicesToolText).not.toContain(SECRET);

        // 2. Create character Hana with voice_hint, then mention her in chat.
        const createdChar = await postJson<WireRecord>(page, "/api/cs/operation", {
          project: project.id,
          operation: "char.create",
          params: { name: "Hana", summary: "Lead voice", voice_hint: "nova calm" },
          surface: "view",
        });
        expect(createdChar.status).toBe(200);
        const charId = createdChar.body.id;

        await send(page, `cs-turn:mention use @[Hana](cs:character/${charId})`);
        await seeText(chat, "read voice hint");
        await waitIdle(page);
        const mentionText = userMessagesInTurn(agentRequests(llm, "mention")[0]!).join("\n");
        expect(mentionText).toContain("Voice hint: nova calm");

        // 3. Default agent_run=false -> proposal card rendered in chat -> accept triggers WAV synthesis.
        await send(page, "cs-turn:propose speak Hana line");
        await seeText(chat, "proposed dialogue");
        await waitIdle(page);
        expect(tts.requests).toHaveLength(0);

        const proposalsBefore = Object.values(
          (await stateOf(page, project)).components.proj.proposals,
        );
        const synthProposal = proposalsBefore.find((p) => p.operation === "speech.synthesize");
        expect(synthProposal).toMatchObject({ status: "pending" });
        if (synthProposal === undefined) throw new Error("Expected a speech proposal.");

        const card = tailCard(chat, synthProposal.id);
        await card.waitFor({ timeout: STEP_TIMEOUT_MS });
        const cardText = (await card.textContent()) ?? "";
        expect(cardText).toContain("음성");
        expect(cardText).toContain("대사");
        expect(cardText).toContain("nova");
        expect(cardText).toContain("Hello Hana");
        await card.locator("[data-cs-proposal-accept]").click();

        await expect
          .poll(
            async () =>
              (await stateOf(page, project)).components.proj.records
                .filter((r) => r.operation === "speech.synthesize")
                .map((r) => r.status),
            { timeout: TURN_TIMEOUT_MS },
          )
          .toEqual(["done"]);

        expect(tts.requests).toHaveLength(1);
        expect(tts.requests[0]?.headers["authorization"]).toBe(`Bearer ${SECRET}`);
        expect(tts.requests[0]?.body).toEqual({
          model: "tts-1",
          input: "Hello Hana",
          voice: "nova",
          response_format: "wav",
        });

        const stateAfterFirst = await stateOf(page, project);
        const firstSynth = stateAfterFirst.components.proj.records.find(
          (r) => r.operation === "speech.synthesize",
        );
        if (firstSynth === undefined) throw new Error("Missing first speech record.");
        expect(firstSynth.outputs).toHaveLength(1);
        const wavAssetId = firstSynth.outputs[0]!;
        expect(stateAfterFirst.components.asset.items[wavAssetId]).toMatchObject({
          origin: "output",
          review: "pending",
        });
        const wavMeta = stateAfterFirst.assets.find((a) => a.id === wavAssetId);
        expect(wavMeta?.mime).toBe("audio/wav");
        if (HAS_FFMPEG) {
          await expect
            .poll(
              async () =>
                (await stateOf(page, project)).assets.find((a) => a.id === wavAssetId)
                  ?.duration_sec ?? 0,
              { timeout: STEP_TIMEOUT_MS },
            )
            .toBeGreaterThan(0);
        }
        expect(firstSynth.inputs).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ role: "reference", ref: { character: charId, version: 1 } }),
          ]),
        );

        // Updating Hana supersedes v1 and marks firstSynth stale.
        const updatedChar = await postJson<WireRecord>(page, "/api/cs/operation", {
          project: project.id,
          operation: "char.update",
          params: { character: charId, changes: { voice_hint: "alloy crisp" } },
          surface: "view",
        });
        expect(updatedChar.status).toBe(200);
        expect(
          Object.hasOwn((await stateOf(page, project)).components.proj.stale, firstSynth.id),
        ).toBe(true);

        // 4. Turn agent_run=true -> next synthesis runs at once -> inspect + transcribe.
        const allowAgent = await postJson<WireRecord>(page, "/api/cs/operation", {
          project: project.id,
          operation: "speech.settings",
          params: { agent_run: true },
          surface: "view",
        });
        expect(allowAgent.status).toBe(200);

        await send(page, "cs-turn:immediate run second take");
        await seeText(chat, "done (immediate)");
        await waitIdle(page);

        const immediateTools = toolMessagesInTurn(
          agentRequests(llm, "immediate").at(-1)!,
          "immediate",
        );
        expect(immediateTools[0] ?? "").toMatch(/^pending\s+/);
        expect(immediateTools[2] ?? "").toContain('"media_type":"audio/wav"');
        if (HAS_FFMPEG) {
          expect(immediateTools[3] ?? "").toContain("Hello Hana");
          expect(transcribe.requests).toHaveLength(1);
        }
        expect(
          Object.values((await stateOf(page, project)).components.proj.proposals),
        ).toHaveLength(1);

        // 5. Error responses (401 and 500 echoing raw/escaped/encoded SECRET) must scrub all forms.
        tts.setMode("err401");
        await send(page, "cs-turn:err401 probe 401");
        await seeText(chat, "done (err401)");
        await waitIdle(page);

        tts.setMode("err500");
        await send(page, "cs-turn:err500 probe 500");
        await seeText(chat, "done (err500)");
        await waitIdle(page);

        const finalState = await stateOf(page, project);
        const failedRecords = finalState.components.proj.records.filter(
          (r) => r.operation === "speech.synthesize" && r.status === "failed",
        );
        expect(failedRecords).toHaveLength(2);
        for (const rec of failedRecords) {
          expect(rec.error?.code).toBe("run_failed");
        }
        expect(failedRecords[1]?.error?.message).toContain("[redacted]");

        // Complete secret redaction audit across every observable channel.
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
            CS_TTS_BASE_URL: tts.baseURL,
            CS_TTS_MODEL: "tts-1",
            CS_TTS_KEY_REF: "CS_TTS_API_KEY",
            CS_TTS_API_KEY: SECRET,
            CS_TTS_VOICES: "alloy:Alloy,nova:Nova",
            CS_TRANSCRIBE_BASE_URL: transcribe.baseURL,
            CS_TRANSCRIBE_MODEL: "whisper-1",
          },
        },
      },
    );
  } finally {
    await tts.close();
    await transcribe.close();
  }
});
