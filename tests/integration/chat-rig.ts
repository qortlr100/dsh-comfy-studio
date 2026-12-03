// What the chat tests share: dsh with the fake model and our bundle, a page, the project's chat
// as our shell draws it, and the reading of the requests the fake model got. Used by
// chat.test.ts, preset.test.ts and dsh-features.test.ts.

import { crc32, deflateSync } from "node:zlib";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "playwright-core";
import { expect } from "vitest";
import { openPage } from "../harness/browser.ts";
import type { PageSession } from "../harness/browser.ts";
import { launchDsh, tempParent } from "../harness/dsh.ts";
import type { DshInstance, LaunchOptions, TestHome } from "../harness/dsh.ts";
import { startFakeLlm } from "../harness/llm.ts";
import type { FakeLlm, FakeRequest, FakeScript } from "../harness/llm.ts";

const COMPONENT_PATH = fileURLToPath(new URL("./fixtures/memo-component.ts", import.meta.url));

/** The fixture's operation as the agent sees it: `cs_` and the name with `_` for the dot. */
export const MEMO_TOOL = "cs_probe_memo_add";

/** The project layer's own tools, registered outside every agent preset. */
export const PROJECT_TOOLS = [
  "cs_proj_create",
  "cs_proj_rename",
  "cs_proj_state",
  "cs_proj_history_list",
  "cs_proj_undo",
  "cs_proj_redo",
  "cs_proj_stale_accept",
  "cs_proj_wait",
];

/**
 * The tools of the asset component's operations (@cs/asset), which our bundle loads. The
 * operations only the user runs (asset.import, asset.review) have no tool.
 */
export const ASSET_TOOLS = [
  "cs_asset_cut_segment",
  "cs_asset_delete",
  "cs_asset_folder_create",
  "cs_asset_folder_delete",
  "cs_asset_folder_update",
  "cs_asset_grab_still",
  "cs_asset_list",
  "cs_asset_move",
  "cs_asset_tag",
];

export const AUDIOEDIT_TOOLS = ["cs_audioedit_speed", "cs_audioedit_split"];

/**
 * The tools of the workflow component's operations (@cs/workflow). The operations only the user
 * runs (workflow.create, workflow.update, workflow.copy) have no tool.
 */
export const WORKFLOW_TOOLS = [
  "cs_workflow_check_patch",
  "cs_workflow_delete",
  "cs_workflow_get",
  "cs_workflow_graph",
  "cs_workflow_import_shared",
  "cs_workflow_list",
  "cs_workflow_save_variant",
  "cs_workflow_sync_shared",
];

/**
 * The tools of the generation component's operations (@cs/generation) that are always there. The
 * setting only the user changes (gen.settings) has no tool.
 */
export const GEN_TOOLS = ["cs_gen_get", "cs_gen_list", "cs_gen_targets"];

/** The run tool, which is there only while the catalog lists a place to run on. */
export const GEN_RUN_TOOL = "cs_gen_run";

/** The workflow component's server reads (4-4, 4-5); like the run tool, there only while a place to run is listed. */
export const WORKFLOW_LOOKUP_TOOLS = [
  "cs_workflow_model_family",
  "cs_workflow_model_files",
  "cs_workflow_node",
  "cs_workflow_node_search",
  "cs_workflow_readiness",
  "cs_workflow_server_runs",
  "cs_workflow_server_saved",
];

/** The import of a server's run as a workflow (a proposal for the agent); there only while a place to run is listed. */
export const WORKFLOW_IMPORT_RUN_TOOL = "cs_workflow_import_run";

/** The import of a workflow saved on the server (4-5): a proposal for the agent; there while a place to run is listed. */
export const WORKFLOW_IMPORT_SAVED_TOOL = "cs_workflow_import_saved";

/**
 * The tools of the character component's operations (@cs/character). What only the user does
 * (delete, copy, the roles, changing a reference) has no tool.
 */
export const CHAR_TOOLS = [
  "cs_char_add_references",
  "cs_char_create",
  "cs_char_get",
  "cs_char_import_shared",
  "cs_char_list",
  "cs_char_remove_reference",
  "cs_char_sync_shared",
  "cs_char_update",
];

/**
 * The tools of the location component's operations (@cs/location). Delete is proposed (`agent: "propose"`);
 * copy, roles, and changing a reference have no tool.
 */
export const LOC_TOOLS = [
  "cs_loc_add_references",
  "cs_loc_create",
  "cs_loc_delete",
  "cs_loc_get",
  "cs_loc_import_shared",
  "cs_loc_list",
  "cs_loc_remove_reference",
  "cs_loc_sync_shared",
  "cs_loc_update",
];

/**
 * The tools of the style component's operations (@cs/style). Delete is proposed (`agent: "propose"`);
 * copy, roles, and changing a reference have no tool.
 */
export const STYLE_TOOLS = [
  "cs_style_add_references",
  "cs_style_create",
  "cs_style_delete",
  "cs_style_get",
  "cs_style_import_shared",
  "cs_style_list",
  "cs_style_remove_reference",
  "cs_style_sync_shared",
  "cs_style_update",
];

/**
 * The tools of the document component's operations (@cs/document). Bringing a version back and
 * importing an uploaded file have no tool.
 */
export const DOC_TOOLS = [
  "cs_doc_add_link",
  "cs_doc_create",
  "cs_doc_delete",
  "cs_doc_list",
  "cs_doc_read",
  "cs_doc_update",
];

/** The tools of the preset plugin (@cs/preset); they are not operations of a project. */
export const PRESET_TOOLS = ["cs_preset_create", "cs_preset_update"];

/**
 * The tools of the schedule component's operations (@cs/schedule); they are registered while
 * dsh's schedule service is mounted, which the base bundle does.
 */
export const SCHED_TOOLS = [
  "cs_sched_create",
  "cs_sched_delete",
  "cs_sched_list",
  "cs_sched_update",
];

/** The media inspection tools; `cs_media_transcribe` exists only with a configured transcription server. */
export const MEDIA_TOOLS = ["cs_media_inspect", "cs_media_view"];
export const MEDIA_TRANSCRIBE_TOOL = "cs_media_transcribe";

/** The speech synthesis tools; they exist only with a configured TTS provider. */
export const SPEECH_TOOLS = ["cs_speech_voices", "cs_speech_synthesize"];

/** The external image API tools; they exist only with a configured image API provider. */
export const IMAGE_TOOLS = ["cs_image_targets", "cs_image_generate"];

/** The Blender tools; they exist only with a configured render worker. */
export const BLENDER_TOOLS = ["cs_blender_render", "cs_blender_status"];

/** The shared library read-only list tool (@cs/library). */
export const LIBRARY_TOOLS = ["cs_library_list"];

/** The interactive canvas operation tools (@cs/canvas) plus viewport reader (@cs/ui-canvas). */
export const CANVAS_TOOLS = [
  "cs_canvas_node_position",
  "cs_canvas_node_remove",
  "cs_canvas_node_rename",
  "cs_canvas_place",
  "cs_canvas_read",
];

/** The multi-track timeline editing and export tools (@cs/timeline). */
export const TIMELINE_TOOLS = [
  "cs_timeline_clip_add",
  "cs_timeline_clip_move",
  "cs_timeline_clip_remove",
  "cs_timeline_clip_replace",
  "cs_timeline_clip_split",
  "cs_timeline_clip_trim",
  "cs_timeline_create",
  "cs_timeline_delete",
  "cs_timeline_export",
  "cs_timeline_mute",
  "cs_timeline_rename",
  "cs_timeline_sound_add",
  "cs_timeline_sound_move",
  "cs_timeline_sound_remove",
  "cs_timeline_sound_split",
  "cs_timeline_sound_track_remove",
  "cs_timeline_sound_track_rename",
  "cs_timeline_sound_trim",
  "cs_timeline_subtitle_clear",
  "cs_timeline_subtitle_set",
  "cs_timeline_track_add",
  "cs_timeline_update",
  "cs_timeline_video_track_move",
  "cs_timeline_video_track_remove",
  "cs_timeline_volume",
];

/** The review verdict tools (@cs/review). Resolving is proposed (`agent: "propose"`). */
export const REVIEW_TOOLS = ["cs_review_list", "cs_review_resolve", "cs_review_submit"];

/** Every tool of ours that reaches an agent with the bundle alone (no generation provider). */
export const BUNDLE_TOOLS = [
  ...PROJECT_TOOLS,
  ...ASSET_TOOLS,
  ...AUDIOEDIT_TOOLS,
  ...WORKFLOW_TOOLS,
  ...GEN_TOOLS,
  ...CHAR_TOOLS,
  ...LOC_TOOLS,
  ...STYLE_TOOLS,
  ...DOC_TOOLS,
  ...PRESET_TOOLS,
  ...SCHED_TOOLS,
  ...MEDIA_TOOLS,
  ...LIBRARY_TOOLS,
  ...CANVAS_TOOLS,
  ...TIMELINE_TOOLS,
  ...REVIEW_TOOLS,
];

/** The dsh tools of the general preset comfy-studio (decided in stage 1-4): no shell or file tool. */
export const GENERAL_DSH_TOOLS = [
  "ask_user_question",
  "list_agents",
  "send_message",
  "skill",
  "subagent",
  "todo_write",
  "wait_agent",
  "web_fetch",
];

/** The dsh tools of a role preset other than the director's (stage 8-1): no delegation. */
export const ROLE_DSH_TOOLS = ["ask_user_question", "skill", "todo_write", "web_fetch"];

/** The dsh tools of the director's preset (stage 8-1): delegation with model discovery. */
export const DIRECTOR_DSH_TOOLS = [
  ...ROLE_DSH_TOOLS,
  "list_agents",
  "list_subagent_models",
  "send_message",
  "subagent",
  "wait_agent",
];

/** The shell, file and job tools of dsh, which none of our presets may give (AGENTS.md). */
export const FORBIDDEN_TOOLS = [
  "bash",
  "pwsh",
  "read",
  "write",
  "edit",
  "glob",
  "grep",
  "read_image",
  "job_kill",
  "job_list",
  "job_output",
  "working_directory",
  "subagent_fork",
  "workflow",
];

/** The first sentence of each of our presets' personas (packages/bundle/cordis.patch.yml). */
export const PERSONA_FIRST = {
  director: "You are the director of the ComfyStudio drama team.",
  writer: "You are the writer of the ComfyStudio drama team.",
  planner: "You are the planner of the ComfyStudio drama team.",
  producer: "You are the producer of the ComfyStudio drama team.",
  reviewer: "You are the reviewer of the ComfyStudio drama team.",
} as const;

/** The system prompt of a request: its first message when that is the system message. */
export function systemText(request: FakeRequest): string {
  const first = request.messages[0];
  return first?.role === "system" ? first.text : "";
}

export const STEP_TIMEOUT_MS = 10_000;
/** A turn here is a few model round trips of the fake plus dsh's own work between them. */
export const TURN_TIMEOUT_MS = 20_000;

// dsh's own conversation markup, which is not a public contract. Everything the chat tests take
// from it is here; look again when the dsh version moves (docs/DSH.md "버전 올리기").
export const DSH_CHAT = {
  /** The composer's main button; its label says whether it sends or stops. English locale. */
  primary: '[data-slot="conversation.composer"] button[class*="_primary"]',
  sendLabel: "Send message",
  stopLabel: "Stop generating",
  /** The fold that holds a finished turn's steps; `data-open="true"` when unfolded. */
  process: "button[data-turn-process]",
  reasoning: '[data-variant="think"]',
  /** The tool call's view slot (public) and the tool name dsh puts on its root. */
  toolCall: (tool: string) => `[data-slot="tool.call.toolview"] [data-tool="${tool}"]`,
};

// dsh's own sidebar markup and session storage, which are not public contracts either; look
// again when the dsh version moves, like DSH_CHAT.
export const DSH_SIDEBAR = {
  /**
   * The wide sidebar's brand: dsh's New Session button, which holds our brand name. A click is
   * blocked by the shell (chrome.ts device 2); focus and Enter still press it.
   */
  brand: '[data-slot="sidebar"] button:has([data-cs-brand])',
};

/**
 * The presets a session's log recorded as `agent-preset/selected`, in order. The log is
 * `$DSH_HOME/sessions/<folder key>/<session id>/session.v4.jsonl.zstd` (seen on 0.2.2-rc.5; the
 * event is in dsh's persistence catalog). Empty while the log is missing or mid-write.
 */
export function selectedPresets(home: TestHome, sessionId: string): string[] {
  const root = join(home.dshHome, "sessions");
  if (!existsSync(root)) return [];
  for (const folder of readdirSync(root)) {
    const log = join(root, folder, sessionId, "session.v4.jsonl.zstd");
    if (!existsSync(log)) continue;
    let text: string;
    try {
      text = zstdDecompressSync(readFileSync(log)).toString("utf8");
    } catch {
      return [];
    }
    return text.split("\n").flatMap((line) => {
      if (!line.includes('"agent-preset/selected"')) return [];
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        return [];
      }
      const data: unknown =
        typeof event === "object" && event !== null ? Reflect.get(event, "data") : undefined;
      const preset: unknown =
        typeof data === "object" && data !== null ? Reflect.get(data, "agentPreset") : undefined;
      return typeof preset === "string" ? [preset] : [];
    });
  }
  return [];
}

/** What the first line of a session's log says about the session (seen on 0.2.2-rc.5). */
export interface SessionHead {
  /** The preset the session was created on; a later `agent-preset/selected` may move it. */
  agentPreset: string | null;
  /** The session that delegated this one; null for a top-level chat. */
  parentSession: string | null;
  /** `subagent` for a delegated child; null when the head names none. */
  origin: string | null;
}

/**
 * The head of a session's log (`$DSH_HOME/sessions/<folder key>/<session id>/session.v4.jsonl.zstd`, line `"type":
 * "session"`): its preset at creation and the session that delegated it. Undefined while the log is missing or
 * mid-write. A chat started on a preset from the shell's menu and a delegated child record their preset only here,
 * not as `agent-preset/selected` (see {@link selectedPresets}).
 */
export function sessionHead(home: TestHome, sessionId: string): SessionHead | undefined {
  const root = join(home.dshHome, "sessions");
  if (!existsSync(root)) return undefined;
  for (const folder of readdirSync(root)) {
    const log = join(root, folder, sessionId, "session.v4.jsonl.zstd");
    if (!existsSync(log)) continue;
    let head: unknown;
    try {
      head = JSON.parse(
        zstdDecompressSync(readFileSync(log)).toString("utf8").split("\n")[0] ?? "",
      );
    } catch {
      return undefined;
    }
    if (typeof head !== "object" || head === null || Reflect.get(head, "type") !== "session") {
      return undefined;
    }
    const text = (key: string): string | null => {
      const value: unknown = Reflect.get(head, key);
      return typeof value === "string" ? value : null;
    };
    return {
      agentPreset: text("agentPreset"),
      parentSession: text("parentSession"),
      origin: text("origin"),
    };
  }
  return undefined;
}

const dirs: string[] = [];

/** Deletes the patch files and folders made so far. Call it from `afterEach`. */
export function removeTempFiles(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}

/** A temp folder removed by `removeTempFiles`. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tempParent(), `cs-dsh-test-${prefix}-`));
  dirs.push(dir);
  return dir;
}

/** A `--patch` file with these items (JSON is YAML), removed by `removeTempFiles`. */
export function patchFile(items: unknown[], name = "test.patch.yml"): string {
  const patch = join(tempDir("patch"), name);
  writeFileSync(patch, JSON.stringify(items));
  return patch;
}

/** A patch that adds the fixture component as one row. */
export function componentPatch(): string {
  return patchFile([{ insert: [{ id: "cs-test-memo", name: COMPONENT_PATH }] }], "memo.patch.yml");
}

/**
 * The prompts of the chat tests start with `cs-turn:<name>`; scripts answer by that name. The prompt starts a line,
 * not always the message: dsh puts its note about an attached image before the text the user typed.
 */
export function turnOf(request: FakeRequest): string | undefined {
  const prompts = request.messages.flatMap((message) => {
    const name = message.role === "user" ? /^cs-turn:(\S+)/m.exec(message.text)?.[1] : undefined;
    return name === undefined ? [] : [name];
  });
  return prompts.at(-1);
}

/** True for the request that carries a tool's result back to the model. */
export function afterTool(request: FakeRequest): boolean {
  return request.messages.at(-1)?.role === "tool";
}

/** dsh asks the model for a session title in a request of its own, without tools. */
export function isTitleRequest(request: FakeRequest): boolean {
  return request.tools.length === 0;
}

/** The texts of the request's user messages: the prompts and what dsh and we add to them. */
export function userTexts(request: FakeRequest): string[] {
  return request.messages.filter((message) => message.role === "user").map((m) => m.text);
}

/** The agent's requests (no title requests) of the turn named `turn`. */
export function agentRequests(llm: FakeLlm, turn: string): FakeRequest[] {
  return llm.requests.filter((request) => !isTitleRequest(request) && turnOf(request) === turn);
}

export interface ChatRig {
  dsh: DshInstance;
  llm: FakeLlm;
  session: PageSession;
  page: Page;
}

export interface ChatOptions {
  /** More `--patch` files after the fake model's and the fixture component's. */
  patches?: readonly string[];
  /** The rest of the launch; `patches` here is ignored. */
  launch?: Omit<LaunchOptions, "patches">;
}

/** dsh with the fake model as its default model and the fixture component, and a page. */
export async function withChat(
  script: FakeScript,
  body: (rig: ChatRig) => Promise<void>,
  options: ChatOptions = {},
): Promise<void> {
  const llm = await startFakeLlm(script);
  try {
    const dsh = await launchDsh({
      ...options.launch,
      patches: [llm.patch, componentPatch(), ...(options.patches ?? [])],
    });
    try {
      const session = await openPage(dsh.url, { modelConfigured: true });
      try {
        await body({ dsh, llm, session, page: session.page });
      } finally {
        await session.close();
      }
    } finally {
      await dsh.stop();
    }
  } finally {
    await llm.close();
  }
}

export interface ListedProject {
  id: string;
  title: string;
  path: string;
}

/** Makes a project with the sidebar button and returns it once its chat can take text. */
export async function createProject(page: Page): Promise<ListedProject> {
  await page.locator("[data-cs-new-project]").click();
  await composer(visibleChat(page)).waitFor({ timeout: STEP_TIMEOUT_MS });
  const projects = await page.evaluate<ListedProject[]>(
    `fetch("/api/cs/projects").then((response) => response.json())`,
  );
  const [project] = projects;
  if (projects.length !== 1 || project === undefined) {
    throw new Error(`Expected one project, got ${projects.length}.`);
  }
  return project;
}

/** The chat tab on screen. A chat that was switched away from can linger in the DOM, hidden. */
export function visibleChat(page: Page): Locator {
  return page.locator("[data-cs-chat]:visible");
}

/** The text box of a chat tab. */
export function composer(chat: Locator): Locator {
  return chat.locator('[contenteditable="true"]').first();
}

export async function send(page: Page, prompt: string): Promise<void> {
  await composer(visibleChat(page)).click();
  await page.keyboard.type(prompt);
  await page.keyboard.press("Enter");
}

export async function seeText(
  chat: Locator,
  text: string,
  timeout = TURN_TIMEOUT_MS,
): Promise<void> {
  await chat.getByText(text, { exact: false }).first().waitFor({ timeout });
}

/** Waits until the composer offers to send again: no turn is running. */
export async function waitIdle(page: Page): Promise<void> {
  await expect
    .poll(() => visibleChat(page).locator(DSH_CHAT.primary).getAttribute("aria-label"), {
      timeout: TURN_TIMEOUT_MS,
    })
    .toBe(DSH_CHAT.sendLabel);
}

/** A patch that makes `preset` the user's default, as dsh's settings page writes it. */
export function defaultPresetPatch(preset: string): string {
  return patchFile(
    [{ id: "agent-preset-registry", config: { default: "comfy-studio", selectedDefault: preset } }],
    "default-preset.patch.yml",
  );
}

/**
 * Put the project's blank chat on the user's default preset (see {@link defaultPresetPatch}) without the shell: dsh's
 * brand pressed by keyboard reuses the blank chat for a new session that names no preset, and the host moves it to
 * the default. Waits until the session's log shows the move and the preset is still there a moment later (the shell
 * leaves a blank chat on one of our presets as it is).
 * @returns the chat's row.
 */
export async function blankChatOnDefault(
  dsh: DshInstance,
  page: Page,
  preset: string,
): Promise<SessionRow> {
  const [chat] = await sessionRows(page);
  if (chat === undefined) throw new Error("The project has no chat row.");
  await page.locator(DSH_SIDEBAR.brand).focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => selectedPresets(dsh.home, chat.id).at(-1), { timeout: STEP_TIMEOUT_MS })
    .toBe(preset);
  // A correction back to another preset would land within this time (preset.test.ts).
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  expect(selectedPresets(dsh.home, chat.id).at(-1)).toBe(preset);
  expect((await sessionRows(page)).find((row) => row.active)?.id).toBe(chat.id);
  return chat;
}

export interface SessionRow {
  id: string;
  title: string;
  active: boolean;
}

/** The chat rows the navigator lists under the open project. */
export async function sessionRows(page: Page): Promise<SessionRow[]> {
  return page.evaluate<SessionRow[]>(
    `[...document.querySelectorAll("[data-cs-navigator] [data-cs-session]")].map((row) => ({
      id: row.getAttribute("data-cs-session"),
      title: row.textContent,
      active: row.hasAttribute("data-active"),
    }))`,
  );
}

/** A PNG chunk: length, type, data and the checksum of type and data. */
function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, sum]);
}

/** A valid PNG of one colour (dsh refuses a file that is not an image; ffmpeg must be able to read it). */
export function solidPng(
  width: number,
  height: number,
  [red, green, blue]: readonly [number, number, number],
): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.concat(Array.from({ length: width }, () => Buffer.from([red, green, blue]))),
  ]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
