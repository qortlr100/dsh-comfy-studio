// The second goal (stage 8-3, docs/archive/PLAN_8-3.md "종단 간 시험", docs/PLAN_DRAMA.md "5. 두 번째 목표"): in a chat
// the user asks the director for a two-shot drama scene, and the team makes it end to end on a real dsh with the
// fake model, a fake ComfyUI server that renders short real videos, a fake TTS server and real ffmpeg. The director
// delegates each phase to a role preset (writer, planner, producer, reviewer); the writer's synopsis and script, the
// planner's shot list and its character and location proposals (accepted by the user on their cards in the director's
// chat), the producer's shot 1, the
// last frame of shot 1 as the input of shot 2, one dialogue line, a timeline with the two clips, the line and a
// subtitle; the reviewer's rejection of shot 2 for a production issue, the producer's retake that supersedes it and
// swaps the clip, the reviewer's pass (both verdicts' cards in the director's chat); the producer's export to an MP4 checked with ffprobe. Then the views: the
// canvas nodes and lineage edges, the timeline editor and the gallery. The records show who made what: every
// production record comes from a producer child's session, every verdict from a reviewer child's.
//
// The fake model does not judge: each role's calls are a fixed table, and the ids a later call needs come from
// earlier tool results (inside one child) or from the facts a child reports back to the director, who passes them
// on in the next child's task (across children and turns). Whether a real model reads the procedures and picks
// these calls is not seen here.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { makeSpeechWav } from "../../packages/catalog/src/testing/fake-provider.ts";
import type { FakeMessage, FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  GEN_RUN_TOOL,
  PERSONA_FIRST,
  STEP_TIMEOUT_MS,
  TURN_TIMEOUT_MS,
  createProject,
  isTitleRequest,
  removeTempFiles,
  seeText,
  sessionHead,
  send,
  sessionRows,
  systemText,
  turnOf,
  userTexts,
  visibleChat,
  waitIdle,
  withChat,
} from "./chat-rig.ts";
import type { ListedProject } from "./chat-rig.ts";
import { listen, startFakeComfy } from "./comfy-fake.ts";
import type { FakeComfy } from "./comfy-fake.ts";
import {
  MEDIA_GRAPH,
  SAMPLER_GRAPH,
  assetBytes,
  catalogOf,
  importWorkflow,
  postJson,
  registerServer,
  timingPatch,
} from "./comfy-provider-rig.ts";
import { GALLERY_WIDE_VIEWPORT } from "./gallery-rig.ts";

const HAS_FFMPEG =
  spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempFiles();
});

const step = { timeout: STEP_TIMEOUT_MS };
/** A phase turn: one or more children, each a handful of model round trips and background runs. */
const PHASE_TIMEOUT_MS = TURN_TIMEOUT_MS * 3;

/** Seconds of each rendered shot; the export should last about two of them. */
const SHOT_SEC = 1.5;

// ---------------------------------------------------------------------------------------------------------------
// Generated media and the fake servers

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "cs-it-drama-"));
  scratchDirs.push(dir);
  return dir;
}

/** A short silent H.264 clip of one colour, as an image-to-video workflow would save it. */
function makeShot(dir: string, name: string, color: string): Uint8Array {
  const out = join(dir, name);
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `color=c=${color}:s=320x240:r=24:d=${String(SHOT_SEC)}`,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      out,
    ],
    { stdio: "pipe" },
  );
  return Uint8Array.from(readFileSync(out));
}

interface FakeTts {
  baseURL: string;
  /** The texts the server was asked to speak. */
  texts: string[];
  close(): Promise<void>;
}

/** An OpenAI-compatible `/v1/audio/speech` that answers every request with a short WAV. */
async function startFakeTts(): Promise<FakeTts> {
  const texts: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      try {
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const input: unknown =
          typeof body === "object" && body !== null ? Reflect.get(body, "input") : undefined;
        texts.push(typeof input === "string" ? input : "");
      } catch {
        texts.push("");
      }
      const wav = makeSpeechWav(900, 520);
      response.writeHead(200, { "content-type": "audio/wav", "content-length": wav.byteLength });
      response.end(Buffer.from(wav));
    });
  });
  const port = await listen(server);
  return {
    baseURL: `http://127.0.0.1:${String(port)}/v1`,
    texts,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** The voice the fake TTS lists (`CS_TTS_VOICES`). */
const VOICE = "cs-voice-a";

// ---------------------------------------------------------------------------------------------------------------
// The team's script: a table of calls per role phase

/** The phases the director hands out, each to one role preset. */
const PHASE_PRESET = {
  story: "cs-writer",
  direction: "cs-planner",
  production: "cs-producer",
  review: "cs-reviewer",
  retake: "cs-producer",
  recheck: "cs-reviewer",
  export: "cs-producer",
} as const;

type Phase = keyof typeof PHASE_PRESET;

function isPhase(name: string | undefined): name is Phase {
  return name !== undefined && Object.hasOwn(PHASE_PRESET, name);
}

/** The user's turns: the phases the director runs one after another, and how it ends the turn. */
const TURNS: Readonly<Record<string, { phases: readonly Phase[]; reply: string }>> = {
  story: { phases: ["story"], reply: "STORY READY: please confirm the synopsis and the script." },
  direction: {
    phases: ["direction"],
    reply: "DIRECTION READY: please approve Mina and the Rooftop.",
  },
  production: { phases: ["production"], reply: "PRODUCTION READY: two shots, a line, a timeline." },
  review: { phases: ["review", "retake", "recheck"], reply: "REVIEW PASSED after one retake." },
  export: { phases: ["export"], reply: "EXPORT READY: the episode is in the gallery." },
};

const SYNOPSIS = "Synopsis";
const SCRIPT = "Episode 1 script";
const SHOT_LIST = "Shot list";
const CHARACTER = "Mina";
const LOCATION = "Rooftop";
const LINE = "The city never sleeps.";
/** The lineage every shot records: who, where, and the document it follows. */
const LINEAGE = { characters: [CHARACTER], locations: [LOCATION], source_docs: [SHOT_LIST] };

/** Facts passed along by text: `key=value` words. */
type Facts = Readonly<Record<string, string>>;

function factsIn(texts: readonly string[]): Facts {
  const facts: Record<string, string> = {};
  for (const text of texts) {
    for (const match of text.matchAll(/\b([a-z][a-z0-9]*)=([A-Za-z0-9_-]+)/g)) {
      const [, key, value] = match;
      if (key !== undefined && value !== undefined) facts[key] = value;
    }
  }
  return facts;
}

/** What one step of a child sees: the results of its earlier calls, in order, and the facts of its task. */
interface Seen {
  results: readonly string[];
  facts: Facts;
}

/** The record a background call answered with (`pending <record>: …`). */
function recordOf(result: string | undefined): string {
  const id = /^pending\s+(\S+):/m.exec(result ?? "")?.[1];
  if (id === undefined) throw new Error(`No pending record in: ${result ?? "(none)"}`);
  return id;
}

/** The audio asset a `cs_proj_wait` result lists (`- <role>: <asset> (audio/…) <url>`). */
function audioOf(result: string | undefined): string {
  const id = /^- \S+: (\S+) \(audio\//m.exec(result ?? "")?.[1];
  if (id === undefined) throw new Error(`No audio output in: ${result ?? "(none)"}`);
  return id;
}

function fact(facts: Facts, key: string): string {
  const value = facts[key];
  if (value === undefined) throw new Error(`The task has no fact ${key}.`);
  return value;
}

interface Call {
  name: string;
  args: Record<string, unknown>;
}

/** One child's calls in order, each from what it has seen; then its report with facts for the director. */
interface ChildScript {
  calls: ReadonlyArray<(seen: Seen) => Call>;
  report: (seen: Seen) => string;
}

const reason = (text: string) => ({ reason: text });

const CHILDREN: Readonly<Record<Phase, ChildScript>> = {
  story: {
    calls: [
      // Not the writer's job: the roles' guard refuses it (the negative of the role rules).
      () => ({ name: GEN_RUN_TOOL, args: { workflow: "wf-any", ...reason("try a shot") } }),
      () => ({
        name: "cs_doc_create",
        args: {
          name: SYNOPSIS,
          content: "Mina climbs to the rooftop at dusk and decides to stay in the city.",
          ...reason("write the synopsis"),
        },
      }),
      () => ({
        name: "cs_doc_create",
        args: {
          name: SCRIPT,
          content: `INT. STAIRWELL - Mina climbs.\nEXT. ROOFTOP - Mina: "${LINE}"`,
          from: [SYNOPSIS],
          ...reason("write the episode script"),
        },
      }),
    ],
    report: () => "story drafted",
  },
  direction: {
    calls: [
      () => ({
        name: "cs_doc_create",
        args: {
          name: SHOT_LIST,
          content:
            "1. Wide, Mina reaches the rooftop (independent).\n" +
            "2. Medium, Mina looks at the city (continue_previous).",
          from: [SCRIPT],
          ...reason("break the script into shots"),
        },
      }),
      () => ({
        name: "cs_char_create",
        args: { name: CHARACTER, summary: "A courier who loves the city.", ...reason("cast Mina") },
      }),
      () => ({
        name: "cs_loc_create",
        args: { name: LOCATION, summary: "A flat rooftop over the city.", ...reason("the set") },
      }),
    ],
    report: () => "shots planned",
  },
  production: {
    calls: [
      ({ facts }) => ({
        name: GEN_RUN_TOOL,
        args: {
          workflow: fact(facts, "shotonewf"),
          values: { "6.text": "Mina reaches the rooftop at dusk, wide shot" },
          label: "Shot 1",
          ...LINEAGE,
          ...reason("shot 1"),
        },
      }),
      ({ results }) => ({ name: "cs_proj_wait", args: { records: [recordOf(results[0])] } }),
      ({ results }) => ({
        name: "cs_asset_grab_still",
        args: {
          at: "last",
          inputs: { video: [`${recordOf(results[0])}#0`] },
          ...reason("the last frame of shot 1 starts shot 2"),
        },
      }),
      ({ results }) => ({ name: "cs_proj_wait", args: { records: [recordOf(results[2])] } }),
      ({ results, facts }) => ({
        name: GEN_RUN_TOOL,
        args: {
          workflow: fact(facts, "shottwowf"),
          inputs: { media: [`${recordOf(results[2])}#0`] },
          media_fields: ["1.image"],
          label: "Shot 2",
          ...LINEAGE,
          ...reason("shot 2 continues shot 1"),
        },
      }),
      () => ({
        name: "cs_speech_synthesize",
        args: {
          text: LINE,
          voice: VOICE,
          label: "Mina line 1",
          characters: [CHARACTER],
          source_docs: [SCRIPT],
          ...reason("Mina's line"),
        },
      }),
      ({ results }) => ({
        name: "cs_proj_wait",
        args: { records: [recordOf(results[4]), recordOf(results[5])] },
      }),
      ({ results }) => ({
        name: "cs_timeline_create",
        args: {
          name: "EP01",
          inputs: { clip: [`${recordOf(results[0])}#0`, `${recordOf(results[4])}#0`] },
          ...reason("cut the two shots"),
        },
      }),
      ({ results }) => ({
        name: "cs_timeline_sound_add",
        args: { timeline: "t1", asset: audioOf(results[6]), start_sec: 0.3, ...reason("the line") },
      }),
      () => ({
        name: "cs_timeline_subtitle_set",
        args: {
          timeline: "t1",
          subtitles: [{ speaker: CHARACTER, text: LINE, start_sec: 0.3, end_sec: 1.4 }],
          ...reason("subtitle the line"),
        },
      }),
    ],
    report: ({ results }) =>
      `shots made shotone=${recordOf(results[0])} still=${recordOf(results[2])} ` +
      `shottwo=${recordOf(results[4])} line=${recordOf(results[5])}`,
  },
  review: {
    calls: [
      ({ facts }) => ({
        name: "cs_media_inspect",
        args: { inputs: { source: [`${fact(facts, "shottwo")}#0`] }, ...reason("check shot 2") },
      }),
      ({ facts }) => ({
        name: "cs_review_submit",
        args: {
          summary: "Shot 2 breaks continuity with shot 1.",
          items: [
            { target: `cs:record/${fact(facts, "shotone")}`, verdict: "pass" },
            {
              target: "Shot 2",
              verdict: "fail",
              issues: [
                {
                  severity: "major",
                  category: "continuity",
                  detail: "The colour jumps at the cut.",
                  fix: "Retake shot 2 from the last frame of shot 1.",
                  root_stage: "production",
                },
              ],
            },
          ],
          ...reason("review the first cut"),
        },
      }),
    ],
    report: () => "shot 2 rejected stage=production",
  },
  retake: {
    calls: [
      ({ facts }) => ({
        name: GEN_RUN_TOOL,
        args: {
          workflow: fact(facts, "shottwowf"),
          inputs: { media: [`${fact(facts, "still")}#0`] },
          media_fields: ["1.image"],
          label: "Shot 2 retake",
          retake_of: fact(facts, "shottwo"),
          replace: true,
          ...LINEAGE,
          ...reason("retake shot 2"),
        },
      }),
      ({ results }) => ({ name: "cs_proj_wait", args: { records: [recordOf(results[0])] } }),
      ({ results }) => ({
        name: "cs_timeline_clip_replace",
        args: {
          clip: "cl2",
          inputs: { clip: [`${recordOf(results[0])}#0`] },
          ...reason("swap in the retake"),
        },
      }),
    ],
    report: ({ results }) => `retaken retake=${recordOf(results[0])}`,
  },
  recheck: {
    calls: [
      ({ facts }) => ({
        name: "cs_media_inspect",
        args: { inputs: { source: [`${fact(facts, "retake")}#0`] }, ...reason("check the retake") },
      }),
      () => ({
        name: "cs_review_submit",
        args: {
          summary: "The retake holds the cut.",
          items: [{ target: "Shot 2", verdict: "pass" }],
          ...reason("review the retake"),
        },
      }),
    ],
    report: () => "retake passed",
  },
  export: {
    calls: [
      () => ({ name: "cs_timeline_export", args: { timeline: "t1", ...reason("render EP01") } }),
      ({ results }) => ({ name: "cs_proj_wait", args: { records: [recordOf(results[0])] } }),
    ],
    report: ({ results }) => `exported export=${recordOf(results[0])}`,
  },
};

/** A child's task names its phase and the facts it needs; it ends with words dsh may glue its own text to. */
function childTask(phase: Phase, facts: Facts): string {
  const words = Object.entries(facts).map(([key, value]) => `${key}=${value}`);
  return ["CS-ROLE", phase, ...words, "(role step)"].join(" ");
}

const doneMarker = (phase: Phase): string => `CS-ROLE-DONE ${phase} `;

/** The phase of a child's request, from its task; undefined for the director. */
function childPhase(request: FakeRequest): Phase | undefined {
  // A completion notice in the director's conversation may quote the task.
  if (systemText(request).includes(PERSONA_FIRST.director)) return undefined;
  const phase = userTexts(request)
    .find((text) => text.startsWith("CS-ROLE "))
    ?.split(" ")[1];
  return isPhase(phase) ? phase : undefined;
}

/** The messages after the request's last user prompt. */
function sinceTurn(request: FakeRequest): readonly FakeMessage[] {
  const start = request.messages.findLastIndex(
    (message) => message.role === "user" && /^cs-turn:/m.test(message.text),
  );
  return request.messages.slice(start + 1);
}

function call({ name, args }: Call): FakeReply {
  return { toolCalls: [{ name, arguments: args }] };
}

function childReply(phase: Phase, request: FakeRequest): FakeReply {
  const results = request.messages.filter((message) => message.role === "tool").map((m) => m.text);
  const task = userTexts(request).filter((text) => text.startsWith("CS-ROLE "));
  const seen: Seen = { results, facts: factsIn(task) };
  const script = CHILDREN[phase];
  const next = script.calls[results.length];
  return next === undefined
    ? { text: `${doneMarker(phase)}${script.report(seen)}` }
    : call(next(seen));
}

/**
 * The director: in each user turn it hands the turn's phases to their roles one at a time, waits for each report,
 * and passes the facts of the user's prompts and the children's reports so far on to the next child.
 */
function directorReply(request: FakeRequest): FakeReply {
  const name = turnOf(request);
  const turn = name === undefined ? undefined : TURNS[name];
  if (turn === undefined) return { text: "plain reply" };
  const since = sinceTurn(request);
  const started = since.filter((message) =>
    message.toolCalls.some((toolCall) => toolCall.name === "subagent"),
  ).length;
  const reported = turn.phases.filter((phase) =>
    since.some(
      (message) => message.role !== "assistant" && message.text.includes(doneMarker(phase)),
    ),
  ).length;
  if (started > reported) return { text: "director waits" };
  const phase = turn.phases[reported];
  if (phase === undefined) return { text: turn.reply };
  const known = request.messages
    .filter((message) => message.role !== "assistant" && message.role !== "system")
    .map((message) => message.text)
    .filter((text) => /^cs-turn:/m.test(text) || text.includes("CS-ROLE-DONE "));
  return call({
    name: "subagent",
    args: {
      description: `${phase} step`,
      prompt: childTask(phase, factsIn(known)),
      agent_preset: PHASE_PRESET[phase],
    },
  });
}

const script: FakeScript = (request) => {
  if (isTitleRequest(request)) return { text: "Rooftop drama" };
  const phase = childPhase(request);
  return phase === undefined ? directorReply(request) : childReply(phase, request);
};

// ---------------------------------------------------------------------------------------------------------------
// Reading the project

interface WireRecord {
  id: string;
  operation: string | null;
  status: string;
  actor: string;
  session: string | null;
  params: Record<string, unknown>;
  inputs: Array<{ role: string; ref: Record<string, unknown>; resolved_asset?: string | null }>;
  outputs: string[];
  based_on: string | null;
  supersedes: string[];
}

interface WireState {
  assets: Array<{ id: string; mime: string; name: string }>;
  components: {
    proj: {
      records: WireRecord[];
      stale: Record<string, string>;
      proposals: Record<
        string,
        {
          id: string;
          operation: string;
          status: string;
          session: string | null;
          parent_session?: string;
        }
      >;
    };
    asset: { items: Record<string, { review: string }> };
    char?: { items: Record<string, { name: string }> };
    loc?: { items: Record<string, { name: string }> };
    review?: { targets: Record<string, { verdict: string }> };
    timeline: {
      timelines: Array<{
        id: string;
        clips: Array<{ id: string; asset: string | null; source: { record: string } | null }>;
        sounds: Array<{ id: string; asset: string }>;
        subtitles: Array<{ speaker: string; text: string }>;
      }>;
    };
    canvas: { nodes: Record<string, { kind: string; item_id?: string; versions: string[] }> };
  };
}

function stateOf(page: Page, project: ListedProject): Promise<WireState> {
  return page.evaluate<WireState>(
    `fetch("/api/cs/state?project=${project.id}", { cache: "no-store" }).then((r) => r.json())`,
  );
}

/** A record line of the project's log: who made which operation's record. */
interface LoggedRecord {
  operation: string | null;
  session: string | null;
}

/**
 * The record lines of the project's log (`.comfy-studio/records.jsonl`), update lines left out. Records outside the
 * history (the verdicts) are there though the state does not list them.
 */
function loggedRecords(project: ListedProject): LoggedRecord[] {
  const text = readFileSync(join(project.path, ".comfy-studio", "records.jsonl"), "utf8");
  return text.split("\n").flatMap((line) => {
    const value: unknown = line.trim() === "" ? null : JSON.parse(line);
    if (typeof value !== "object" || value === null || !("operation" in value)) return [];
    const field = (key: string): string | null => {
      const raw: unknown = Reflect.get(value, key);
      return typeof raw === "string" ? raw : null;
    };
    return [{ operation: field("operation"), session: field("session") }];
  });
}

function recordsOf(state: WireState, operation: string): WireRecord[] {
  return state.components.proj.records.filter((record) => record.operation === operation);
}

function only<T>(items: readonly T[], what: string): T {
  if (items.length !== 1 || items[0] === undefined) {
    throw new Error(`Expected one ${what}, got ${String(items.length)}.`);
  }
  return items[0];
}

/** The assets a record took in under `role`. */
function inputAssets(record: WireRecord, role: string): Array<string | null | undefined> {
  return record.inputs.filter((input) => input.role === role).map((input) => input.resolved_asset);
}

/** The ffprobe facts of a file: stream kinds and the container's duration. */
function probe(path: string): { streams: string[]; duration: number } {
  const out = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "stream=codec_type:format=duration", "-of", "json", path],
    { encoding: "utf8" },
  );
  const parsed: unknown = JSON.parse(out);
  const streams: unknown =
    typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "streams") : [];
  const format: unknown =
    typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "format") : {};
  return {
    streams: (Array.isArray(streams) ? streams : []).map((entry: unknown) =>
      String(typeof entry === "object" && entry !== null ? Reflect.get(entry, "codec_type") : ""),
    ),
    duration: Number(
      typeof format === "object" && format !== null ? Reflect.get(format, "duration") : NaN,
    ),
  };
}

async function openView(page: Page, view: string): Promise<void> {
  const tab = page.locator(`[data-cs-view-tab="${view}"]`);
  await tab.click(step);
  await expect.poll(() => tab.getAttribute("aria-selected"), step).toBe("true");
}

async function runTurn(page: Page, chat: Locator, name: string, prompt: string): Promise<void> {
  const turn = TURNS[name];
  if (turn === undefined) throw new Error(`No turn ${name}.`);
  await send(page, `cs-turn:${name} ${prompt}`);
  await seeText(chat, turn.reply, PHASE_TIMEOUT_MS);
  await waitIdle(page);
}

// ---------------------------------------------------------------------------------------------------------------

const testWithFfmpeg = HAS_FFMPEG ? test : test.skip;

testWithFfmpeg(
  "the director's team makes a two-shot drama scene from the chat to an exported MP4 in the views",
  async () => {
    const dir = scratch();
    // The renders the fake ComfyUI server hands out, in order: shot 1, shot 2, the retake of shot 2.
    const renders = [
      makeShot(dir, "shot1.mp4", "blue"),
      makeShot(dir, "shot2.mp4", "green"),
      makeShot(dir, "shot2b.mp4", "teal"),
    ];
    let rendered = 0;
    const comfy: FakeComfy = await startFakeComfy({
      steps: 2,
      stepDelayMs: 20,
      output: () => {
        const bytes = renders[rendered++];
        return bytes === undefined ? null : { ext: "mp4", bytes };
      },
    });
    const tts = await startFakeTts();
    try {
      await withChat(
        script,
        async ({ dsh, llm, session, page }) => {
          await page.setViewportSize(GALLERY_WIDE_VIEWPORT);
          const project = await createProject(page);
          const state = (): Promise<WireState> => stateOf(page, project);
          const asUser = async (operation: string, params: Record<string, unknown>) => {
            const answer = await postJson<{ status: string }>(page, "/api/cs/operation", {
              project: project.id,
              operation,
              params,
              surface: "view",
            });
            expect(answer).toMatchObject({ status: 200, body: { status: "done" } });
          };

          // 1. The user's setup: a registered server, two workflows (text to video, image to video), agents may
          // run generations and speech without asking. Then a director chat from the shell's menu.
          await registerServer(page, comfy.url);
          await expect
            .poll(
              async () => (await catalogOf(page)).map((entry) => entry.primitive).toSorted(),
              step,
            )
            .toEqual(["graph", "speech"]);
          const shotOneWf = await importWorkflow(page, project.id, SAMPLER_GRAPH, "shot-t2v");
          const shotTwoWf = await importWorkflow(page, project.id, MEDIA_GRAPH, "shot-i2v");
          await asUser("gen.settings", { agent_run: true });
          await asUser("speech.settings", { agent_run: true });

          const blank = (await sessionRows(page)).find((row) => row.active);
          await page.locator("[data-cs-navigator] [data-cs-new-chat-menu]").first().click();
          await page
            .locator('button[role=menuitem][data-cs-new-chat-preset="cs-director"]')
            .click(step);
          await expect
            .poll(async () => (await sessionRows(page)).find((row) => row.active)?.id, step)
            .not.toBe(blank?.id);
          const director = (await sessionRows(page)).find((row) => row.active);
          if (director === undefined) throw new Error("No chat is active.");
          const chat = visibleChat(page);

          /**
           * The role preset of the director's child whose session made a record; undefined for a record of any
           * other session (the user's, the director's own).
           */
          const presetOf = (record: { session: string | null }): string | null | undefined => {
            const head =
              record.session === null ? undefined : sessionHead(dsh.home, record.session);
            return head?.parentSession === director.id ? head.agentPreset : undefined;
          };

          // 2. Story: the writer drafts the synopsis and the script from it; its production call is refused.
          await runTurn(page, chat, "story", "Make a two-shot rooftop scene with one line.");
          expect(sessionHead(dsh.home, director.id)?.agentPreset).toBe("cs-director");
          const writer = llm.requests.find((request) => childPhase(request) === "story");
          expect(writer === undefined ? "" : systemText(writer)).toContain(PERSONA_FIRST.writer);
          const refused = llm.requests.find(
            (request) =>
              childPhase(request) === "story" && request.messages.at(-1)?.role === "tool",
          );
          expect(refused?.messages.at(-1)?.text).toContain(
            "As the writer (cs-writer) you do not make images",
          );
          let now = await state();
          expect(recordsOf(now, "gen.run")).toEqual([]);
          expect(Object.values(now.components.proj.proposals)).toEqual([]);
          const docs = recordsOf(now, "doc.create");
          const synopsis = only(
            docs.filter((record) => record.params["name"] === SYNOPSIS),
            "synopsis",
          );
          const episode = only(
            docs.filter((record) => record.params["name"] === SCRIPT),
            "script",
          );
          expect(JSON.stringify(episode.inputs)).toContain(synopsis.id);
          expect(docs.map(presetOf)).toEqual(["cs-writer", "cs-writer"]);

          // 3. Direction: the planner's shot list follows the script; Mina and the Rooftop are proposals the
          // user accepts in the director's chat, where the tail of its last turn draws the pending proposals of
          // the children it delegated to.
          await runTurn(page, chat, "direction", "The story is good, go on.");
          now = await state();
          const shotList = only(
            recordsOf(now, "doc.create").filter((record) => record.params["name"] === SHOT_LIST),
            "shot list",
          );
          expect(JSON.stringify(shotList.inputs)).toContain(episode.id);
          const proposals = Object.values(now.components.proj.proposals);
          expect(proposals.map((proposal) => proposal.operation).toSorted()).toEqual([
            "char.create",
            "loc.create",
          ]);
          const delegatedProposals = chat.locator('[data-cs-delegated="proposals"]');
          for (const proposal of proposals) {
            expect(proposal.parent_session).toBe(director.id);
            expect(proposal.session).not.toBe(director.id);
            const card = delegatedProposals.locator(`[data-cs-proposal="${proposal.id}"]`);
            await card.waitFor(step);
            await card.locator("[data-cs-proposal-accept]").click(step);
            // A decided proposal leaves the group.
            await card.waitFor({ ...step, state: "detached" });
          }
          await delegatedProposals.waitFor({ ...step, state: "detached" });
          await expect
            .poll(async () => {
              const after = await state();
              return [
                Object.values(after.components.char?.items ?? {}).map((item) => item.name),
                Object.values(after.components.loc?.items ?? {}).map((item) => item.name),
              ];
            }, step)
            .toEqual([[CHARACTER], [LOCATION]]);

          // 4. Production: shot 1, its last frame, shot 2 from that frame, the line, the timeline.
          await runTurn(
            page,
            chat,
            "production",
            `Shoot it. shotonewf=${shotOneWf} shottwowf=${shotTwoWf}`,
          );
          now = await state();
          const [shotOne, shotTwo] = recordsOf(now, "gen.run");
          const still = only(recordsOf(now, "asset.grab_still"), "still");
          const line = only(recordsOf(now, "speech.synthesize"), "line");
          if (shotOne === undefined || shotTwo === undefined)
            throw new Error("Two shots expected.");
          for (const record of [shotOne, shotTwo, still, line]) {
            expect(record).toMatchObject({ status: "done", actor: "agent" });
            expect(presetOf(record)).toBe("cs-producer");
          }
          expect(still.session).toBe(shotOne.session);
          expect(still.session).not.toBe(director.id);
          // Lineage: the still comes from shot 1's video, shot 2 from the still; both shots name Mina, the Rooftop
          // and the shot list.
          expect(inputAssets(still, "video")).toEqual([shotOne.outputs[0]]);
          expect(inputAssets(shotTwo, "media")).toEqual([still.outputs[0]]);
          for (const shot of [shotOne, shotTwo]) {
            const refs = JSON.stringify(shot.inputs.filter((input) => input.role === "reference"));
            expect(refs).toContain('"character"');
            expect(refs).toContain('"location"');
            expect(refs).toContain('"document"');
          }
          expect(comfy.uploads).toHaveLength(1);
          expect(tts.texts).toEqual([LINE]);
          const [timeline] = now.components.timeline.timelines;
          expect(timeline?.clips.map((clip) => [clip.source?.record, clip.asset])).toEqual([
            [shotOne.id, shotOne.outputs[0]],
            [shotTwo.id, shotTwo.outputs[0]],
          ]);
          expect(timeline?.sounds.map((sound) => sound.asset)).toEqual([line.outputs[0]]);
          expect(timeline?.subtitles).toEqual([
            expect.objectContaining({ speaker: CHARACTER, text: LINE }),
          ]);

          // 5. Review: the reviewer rejects shot 2 for production, the producer retakes it (superseding shot 2)
          // and swaps the clip, the reviewer passes the retake.
          await runTurn(page, chat, "review", "Check the cut.");
          now = await state();
          // Verdicts are records outside the history: the state does not list them, the project's log does.
          const reviews = loggedRecords(project).filter(
            (record) => record.operation === "review.submit",
          );
          expect(reviews).toHaveLength(2);
          for (const review of reviews) expect(presetOf(review)).toBe("cs-reviewer");
          const retake = recordsOf(now, "gen.run")[2];
          if (retake === undefined) throw new Error("The retake is missing.");
          expect(retake).toMatchObject({
            status: "done",
            based_on: shotTwo.id,
            supersedes: [shotTwo.id],
          });
          expect(presetOf(retake)).toBe("cs-producer");
          expect(retake.session).not.toBe(shotOne.session);
          expect(now.components.review?.targets["t:shot 2"]?.verdict).toBe("pass");
          expect(
            now.components.timeline.timelines[0]?.clips.map((clip) => [
              clip.source?.record,
              clip.asset,
            ]),
          ).toEqual([
            [shotOne.id, shotOne.outputs[0]],
            [retake.id, retake.outputs[0]],
          ]);
          // Superseding shot 2 marked the timeline that used it stale, by the retake.
          const laidOut = only(recordsOf(now, "timeline.create"), "timeline");
          expect(now.components.proj.stale[laidOut.id]).toBe(retake.id);
          // The director's chat draws the reviewer children's verdicts after its last turn, newest last: the
          // rejection, whose Shot 2 row the later review covered, then the pass of the retake.
          const reviewCards = chat.locator('[data-cs-delegated="reviews"] [data-cs-review-card]');
          await expect
            .poll(async () => {
              const verdicts: Array<string | null> = [];
              for (const card of await reviewCards.all()) {
                verdicts.push(await card.getAttribute("data-cs-review-verdict"));
              }
              return verdicts;
            }, step)
            .toEqual(["fail", "pass"]);
          const shotTwoRow = (index: number): Locator =>
            reviewCards.nth(index).locator('[data-cs-review-item="Shot 2"]');
          expect(await shotTwoRow(0).getAttribute("data-cs-review-mark")).toBe("superseded");
          expect(await shotTwoRow(1).getAttribute("data-cs-review-item-verdict")).toBe("pass");
          expect(await shotTwoRow(1).getAttribute("data-cs-review-mark")).toBe("settled");
          expect(
            await reviewCards
              .nth(0)
              .locator(`[data-cs-review-item="cs:record/${shotOne.id}"]`)
              .getAttribute("data-cs-review-item-verdict"),
          ).toBe("pass");

          // 6. Export: the producer renders the timeline; the MP4 has both streams and lasts both shots.
          await runTurn(page, chat, "export", "Render the episode.");
          now = await state();
          const exported = only(recordsOf(now, "timeline.export"), "export");
          expect(exported.status).toBe("done");
          expect(presetOf(exported)).toBe("cs-producer");
          const mp4 = exported.outputs[0];
          if (mp4 === undefined) throw new Error("The export made no MP4.");
          expect(now.assets.find((asset) => asset.id === mp4)?.mime).toBe("video/mp4");
          const file = join(dir, "episode.mp4");
          writeFileSync(file, await assetBytes(page, mp4));
          const facts = probe(file);
          expect(facts.streams.toSorted()).toEqual(["audio", "video"]);
          expect(facts.duration).toBeGreaterThan(SHOT_SEC * 2 - 0.3);
          expect(facts.duration).toBeLessThan(SHOT_SEC * 2 + 0.3);

          // 7. The views.

          // The canvas: the documents, Mina, the Rooftop, the shots and the timeline, joined by lineage edges.
          await openView(page, "cs-canvas");
          const canvas = page.locator(`[data-cs-canvas="${project.id}"]`);
          await canvas.waitFor(step);
          const nodes = Object.entries(now.components.canvas.nodes);
          /** The canvas node of one kind whose item or versions name `id`. */
          const nodeOf = (kind: string, id: string): string => {
            const found = nodes.filter(
              ([, node]) =>
                node.kind === kind && (node.item_id === id || node.versions.includes(id)),
            );
            return only(found, `${kind} node of ${id}`)[0];
          };
          const idOf = (
            items: Record<string, { name: string }> | undefined,
            name: string,
          ): string =>
            only(
              Object.entries(items ?? {}).filter(([, item]) => item.name === name),
              name,
            )[0];
          const node = {
            synopsis: nodeOf("document", synopsis.id),
            script: nodeOf("document", episode.id),
            shotList: nodeOf("document", shotList.id),
            mina: nodeOf("character", idOf(now.components.char?.items, CHARACTER)),
            rooftop: nodeOf("location", idOf(now.components.loc?.items, LOCATION)),
            shotOne: nodeOf("generation", shotOne.id),
            shotTwo: nodeOf("generation", shotTwo.id),
            line: nodeOf("speech", line.id),
            timeline: nodeOf("timeline", "t1"),
          };
          // The retake stacks on shot 2's card as its next version.
          expect(nodeOf("generation", retake.id)).toBe(node.shotTwo);
          for (const id of Object.values(node)) {
            await canvas.locator(`[data-cs-canvas-node="${id}"]`).waitFor(step);
          }
          const edges = await canvas
            .locator("[data-cs-canvas-edge]")
            .evaluateAll((paths) => paths.map((path) => path.getAttribute("data-cs-canvas-edge")));
          expect(edges).toEqual(
            expect.arrayContaining([
              `${node.synopsis}>${node.script}`,
              `${node.script}>${node.shotList}`,
              `${node.shotList}>${node.shotOne}`,
              `${node.mina}>${node.shotOne}`,
              `${node.rooftop}>${node.shotOne}`,
              // Through the still: shot 2 continues shot 1.
              `${node.shotOne}>${node.shotTwo}`,
              `${node.mina}>${node.line}`,
              `${node.script}>${node.line}`,
              `${node.shotOne}>${node.timeline}`,
              `${node.shotTwo}>${node.timeline}`,
              `${node.line}>${node.timeline}`,
            ]),
          );

          // The timeline editor: two clips, the line, the subtitle and the exported MP4's link.
          await openView(page, "cs-timeline");
          const editor = page.locator('[data-cs-timeline-editor="t1"]');
          await editor.waitFor(step);
          await editor.locator('[data-cs-clip="cl1"]').waitFor(step);
          await editor.locator('[data-cs-clip="cl2"]').waitFor(step);
          await editor.locator('[data-cs-sound="sd1"]').waitFor(step);
          const cue = editor.locator('[data-cs-timeline-subtitle-chip="0"]');
          await cue.waitFor(step);
          expect(await cue.getAttribute("title")).toBe(`${CHARACTER}: ${LINE}`);
          await editor.locator("[data-cs-timeline-exported-mp4]").waitFor(step);

          // The gallery: the MP4 waits for review among the pending assets.
          await openView(page, "cs-gallery");
          const gallery = page.locator(`[data-cs-gallery="${project.id}"]`);
          await gallery.locator('[data-cs-gallery-filter="pending"]').click(step);
          await gallery.locator(`[data-cs-asset="${mp4}"]`).waitFor(step);

          // Every call of the team went through but the writer's refused one.
          const failed = new Set(
            llm.requests.flatMap((request) =>
              request.messages
                .filter((message) => message.role === "tool" && /^Error\b/.test(message.text))
                .map((message) => message.text),
            ),
          );
          expect([...failed]).toEqual([expect.stringContaining("As the writer (cs-writer)")]);
          expect(llm.requests.map((request) => request.state)).not.toContain("failed");
          expect(session.issues).toEqual([]);
        },
        {
          patches: [timingPatch()],
          launch: {
            env: {
              CS_TTS_BASE_URL: tts.baseURL,
              CS_TTS_MODEL: "cs-test-tts",
              CS_TTS_VOICES: `${VOICE}:Voice A`,
            },
          },
        },
      );
    } finally {
      await tts.close();
      await comfy.close();
    }
  },
  240_000,
);
