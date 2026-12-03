// Our agent preset (stage 1-4, decided by the user on 2026-11-28; docs/archive/PLAN_1-4.md): what the
// agent of a session made from our shell gets with the bundle as it ships. Exactly our tools and
// the dsh tools of the decision, and no shell or file tool, so the agent can change a project
// only through the project layer's operations. The same holds when the user's default in dsh's
// settings is another preset: the shell names ours on every session it creates, and puts a
// project's blank chat that one of dsh's own entry points moved to the default back on ours.
// The drama team's five role presets (stage 8-1, docs/archive/PLAN_8-1.md) give no shell or file tool
// either; only the director delegates, and each has its own persona.

import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { runHostScenario } from "../harness/host.ts";
import { FAKE_MODEL } from "../harness/llm.ts";
import type { FakeLlm, FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  DIRECTOR_DSH_TOOLS,
  DSH_SIDEBAR,
  FORBIDDEN_TOOLS,
  GENERAL_DSH_TOOLS,
  MEMO_TOOL,
  BUNDLE_TOOLS,
  PERSONA_FIRST,
  ROLE_DSH_TOOLS,
  STEP_TIMEOUT_MS,
  agentRequests,
  blankChatOnDefault,
  createProject,
  defaultPresetPatch,
  isTitleRequest,
  patchFile,
  removeTempFiles,
  seeText,
  selectedPresets,
  send,
  sessionRows,
  systemText,
  turnOf,
  userTexts,
  visibleChat,
  waitIdle,
  withChat,
} from "./chat-rig.ts";
import type { AgentPresetsResult } from "./scenarios/agent-presets.ts";

afterEach(removeTempFiles);

/** The preset id of packages/bundle/cordis.patch.yml and the shell's ids.ts. */
const PRESET = "comfy-studio";

/** What dsh gives our agent: the decision's list, nothing more. */
const DSH_TOOLS = GENERAL_DSH_TOOLS;

const EXPECTED_TOOLS = [...BUNDLE_TOOLS, MEMO_TOOL, ...DSH_TOOLS].toSorted();

/** The persona of our preset as the model reads it, with `{{model}}` filled in. */
const PERSONA =
  "You are the assistant of ComfyStudio, a studio for making images and video with ComfyUI, " +
  `powered by the ${FAKE_MODEL} model. You work in one project and change it only through ` +
  "the project's tools.";

const script: FakeScript = (request): FakeReply =>
  isTitleRequest(request) ? { text: "Preset chat" } : { text: `reply ${turnOf(request) ?? "?"}` };

const presets = new URL("./scenarios/agent-presets.ts", import.meta.url);

/** The role presets' ids (packages/roles/src/types.ts ROLE_PRESETS), the director first. */
const ROLE_PRESETS = ["cs-director", "cs-writer", "cs-planner", "cs-producer", "cs-reviewer"];

function firstOf(llm: FakeLlm, turn: string): FakeRequest {
  const [first] = agentRequests(llm, turn);
  if (first === undefined) throw new Error(`The turn ${turn} made no request.`);
  return first;
}

test("a chat made from the shell gets our preset: our tools, the decided dsh tools, our persona", async () => {
  await withChat(script, async ({ llm, session, page }) => {
    const project = await createProject(page);
    await send(page, "cs-turn:probe hello");
    await seeText(visibleChat(page), "reply probe");
    await waitIdle(page);

    const first = firstOf(llm, "probe");
    // Exactly: a shell, file or workflow tool (bash, write, edit, read, glob, grep, workflow,
    // subagent_fork, working_directory) or any other new one fails here.
    expect([...first.tools].toSorted()).toEqual(EXPECTED_TOOLS);

    // Our persona in place of dsh's coding agent, with the project rules still after it.
    const system = first.messages[0];
    expect(system?.role).toBe("system");
    const text = system?.text ?? "";
    expect(text).toContain(PERSONA);
    expect(text).not.toContain("You are a coding agent");
    expect(text).toContain("Project rules:");
    expect(text.indexOf(PERSONA)).toBeLessThan(text.indexOf("Project rules:"));
    // The working folder and the time still come with the turn.
    expect(first.messages.some((message) => message.text.includes(project.path))).toBe(true);
    expect(first.messages.some((message) => message.text.startsWith("Time sampled"))).toBe(true);

    // The project's state still comes with the first turn.
    const state = first.messages.find((message) => message.text.startsWith("Project state."));
    expect(state?.role).toBe("user");
    expect(state?.text).toContain(project.id);
    expect(session.issues).toEqual([]);
  });

  // The roster: ours is the default and activated, and dsh's own presets are still there.
  const roster = await runHostScenario<AgentPresetsResult>(presets);
  expect(roster.defaultId).toBe(PRESET);
  expect(roster.presets.map((preset) => preset.id)).toEqual(
    expect.arrayContaining([PRESET, "standard", "ptc", "minimal", "cordis", ...ROLE_PRESETS]),
  );
  expect(roster.presets.filter((preset) => preset.broken !== undefined)).toEqual([]);
});

/** What dsh's settings page writes when the user makes standard the default. */
function standardDefault(): string {
  return patchFile([
    { id: "agent-preset-registry", config: { default: PRESET, selectedDefault: "standard" } },
  ]);
}

/** Resolves true once `check` holds, false after `timeout`. Never rejects. */
async function eventually(check: () => boolean, timeout = STEP_TIMEOUT_MS): Promise<boolean> {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (check()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test("with the user's default switched to standard, chats made from the shell keep our preset", async () => {
  const userDefault = standardDefault();

  // The patch does switch dsh's default: a session made without a named preset would be standard.
  const roster = await runHostScenario<AgentPresetsResult>(presets, { patches: [userDefault] });
  expect(roster.defaultId).toBe("standard");

  await withChat(
    script,
    async ({ llm, session, page }) => {
      await createProject(page);
      await send(page, "cs-turn:first hello");
      await seeText(visibleChat(page), "reply first");
      await waitIdle(page);
      expect([...firstOf(llm, "first").tools].toSorted()).toEqual(EXPECTED_TOOLS);

      // A second chat of the project, from the navigator's new-chat button.
      const [one] = await sessionRows(page);
      await page.locator("[data-cs-navigator] [data-cs-new-chat]").first().click();
      await expect
        .poll(async () => (await sessionRows(page)).find((row) => row.active)?.id, {
          timeout: STEP_TIMEOUT_MS,
        })
        .not.toBe(one?.id);
      await send(page, "cs-turn:second hello");
      await seeText(visibleChat(page), "reply second");
      await waitIdle(page);
      expect([...firstOf(llm, "second").tools].toSorted()).toEqual(EXPECTED_TOOLS);
      expect(session.issues).toEqual([]);
    },
    { patches: [userDefault] },
  );
});

test("with the user's default switched to standard, a project's blank chat that dsh's own entry reuses goes back to our preset", async () => {
  await withChat(
    script,
    async ({ dsh, llm, session, page }) => {
      await createProject(page);
      const [chat] = await sessionRows(page);
      if (chat === undefined) throw new Error("The project has no chat row.");

      // dsh's brand by keyboard (the shell blocks only the pointer): dsh reuses the project's
      // blank chat for a new session without naming a preset, and the host moves it to the
      // user's default. The log proves that step happened, so the test sees the real path.
      await page.locator(DSH_SIDEBAR.brand).focus();
      await page.keyboard.press("Enter");
      await expect
        .poll(() => selectedPresets(dsh.home, chat.id), { timeout: STEP_TIMEOUT_MS })
        .toContain("standard");
      // The shell's correction, given time to land before the user would type. Without it the
      // turn below runs under standard and the tool list check fails.
      await eventually(() => selectedPresets(dsh.home, chat.id).at(-1) === PRESET);

      // The chat on screen is still that session, and it runs our preset.
      expect((await sessionRows(page)).find((row) => row.active)?.id).toBe(chat.id);
      await send(page, "cs-turn:brand hello");
      await seeText(visibleChat(page), "reply brand");
      await waitIdle(page);
      expect([...firstOf(llm, "brand").tools].toSorted()).toEqual(EXPECTED_TOOLS);
      expect(selectedPresets(dsh.home, chat.id).at(-1)).toBe(PRESET);
      expect(session.issues).toEqual([]);
    },
    { patches: [standardDefault()] },
  );
});

/** The roles the director delegates to in the test below, by the preset each child runs. */
const CHILD_ROLES = {
  writer: "cs-writer",
  planner: "cs-planner",
  producer: "cs-producer",
  reviewer: "cs-reviewer",
};

/**
 * What a child of the test below is asked: its role's marker, so the fake model can answer it. dsh
 * appends its own instructions to the task without a space, so the marker ends with one.
 */
const childTask = (role: string): string => `CS-PRESET-CHILD ${role} (role check)`;

/** The role of a child's request, read from the task it was given; undefined for the director. */
function childRole(request: FakeRequest): string | undefined {
  // A completion notice in the director's conversation may quote the task.
  if (systemText(request).includes(PERSONA_FIRST.director)) return undefined;
  const task = userTexts(request).find((text) => text.startsWith("CS-PRESET-CHILD "));
  return task?.split(" ")[1];
}

/** A request's tools, sorted. */
function agentTools(request: FakeRequest | undefined): string[] {
  return [...(request?.tools ?? [])].toSorted();
}

const roleScript: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) return { text: "Team chat" };
  const role = childRole(request);
  if (role !== undefined) return { text: `CS-PRESET-DONE ${role}` };
  if (turnOf(request) !== "team") return { text: "plain reply" };
  if (!request.messages.some((message) => message.role === "tool")) {
    // The director starts one child of each role at once.
    return {
      toolCalls: Object.entries(CHILD_ROLES).map(([name, preset]) => ({
        name: "subagent",
        arguments: { description: `${name} check`, prompt: childTask(name), agent_preset: preset },
      })),
    };
  }
  const back = Object.keys(CHILD_ROLES).filter((name) =>
    request.messages.some(
      (message) => message.role !== "assistant" && message.text.includes(`CS-PRESET-DONE ${name}`),
    ),
  );
  return { text: back.length === 4 ? "director saw the team" : "director waits" };
};

test("the drama team's presets: the director delegates by role, no preset has shell or file tools, each has its persona", async () => {
  await withChat(
    roleScript,
    async ({ dsh, llm, session, page }) => {
      await createProject(page);
      await blankChatOnDefault(dsh, page, "cs-director");
      await send(page, "cs-turn:team start the team");
      await seeText(visibleChat(page), "director saw the team");
      await waitIdle(page);

      const director = firstOf(llm, "team");
      expect(agentTools(director)).toEqual(
        [...BUNDLE_TOOLS, MEMO_TOOL, ...DIRECTOR_DSH_TOOLS].toSorted(),
      );
      expect(systemText(director)).toContain(PERSONA_FIRST.director);
      expect(systemText(director)).toContain("Project rules:");

      for (const role of Object.keys(CHILD_ROLES)) {
        const child = llm.requests.find((request) => childRole(request) === role);
        if (child === undefined) throw new Error(`No request of the ${role} child.`);
        // Only the director delegates: a role child has no subagent tool and none of its controls.
        expect(agentTools(child)).toEqual(
          [...BUNDLE_TOOLS, MEMO_TOOL, ...ROLE_DSH_TOOLS].toSorted(),
        );
        const persona = Reflect.get(PERSONA_FIRST, role);
        if (typeof persona !== "string") throw new Error(`No persona for ${role}.`);
        expect(systemText(child)).toContain(persona);
        expect(systemText(child)).not.toContain(PERSONA_FIRST.director);
        expect(systemText(child)).toContain("Project rules:");
      }
      for (const request of llm.requests.filter((entry) => !isTitleRequest(entry))) {
        for (const tool of FORBIDDEN_TOOLS) expect(request.tools).not.toContain(tool);
      }
      expect(llm.requests.map((request) => request.state)).not.toContain("failed");
      expect(session.issues).toEqual([]);
    },
    { patches: [defaultPresetPatch("cs-director")] },
  );
});

/** The role label the navigator shows on a chat row, or null when the row shows none. */
async function rowPreset(page: Page, sessionId: string): Promise<string | null> {
  return page.evaluate<string | null>(
    `document
      .querySelector("[data-cs-navigator] [data-cs-session=" + CSS.escape(${JSON.stringify(sessionId)}) + "]")
      ?.parentElement?.querySelector("[data-cs-session-preset]")
      ?.getAttribute("data-cs-session-preset") ?? null`,
  );
}

test("the navigator's new-chat menu starts a chat on a role preset, which the shell leaves on that preset", async () => {
  await withChat(script, async ({ dsh, llm, session, page }) => {
    await createProject(page);
    const [general] = await sessionRows(page);
    if (general === undefined) throw new Error("The project has no chat row.");
    // The general chat shows no role label.
    expect(await rowPreset(page, general.id)).toBeNull();

    // The menu lists our presets the host has, the director among them.
    await page.locator("[data-cs-navigator] [data-cs-new-chat-menu]").first().click();
    const pick = page.locator('button[role=menuitem][data-cs-new-chat-preset="cs-director"]');
    await pick.click({ timeout: STEP_TIMEOUT_MS });

    // dsh does not reuse the general blank for another preset: a new chat opens.
    await expect
      .poll(async () => (await sessionRows(page)).find((row) => row.active)?.id, {
        timeout: STEP_TIMEOUT_MS,
      })
      .not.toBe(general.id);
    const director = (await sessionRows(page)).find((row) => row.active);
    if (director === undefined) throw new Error("No chat is active.");
    await expect
      .poll(() => rowPreset(page, director.id), { timeout: STEP_TIMEOUT_MS })
      .toBe("cs-director");

    // The blank director chat stays on the director: the shell does not put it back on ours. (A
    // new blank session has no log on disk until its first turn, so the row's projection is read.)
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await rowPreset(page, director.id)).toBe("cs-director");

    await send(page, "cs-turn:menu hello");
    await seeText(visibleChat(page), "reply menu");
    await waitIdle(page);
    const first = firstOf(llm, "menu");
    expect(agentTools(first)).toEqual(
      [...BUNDLE_TOOLS, MEMO_TOOL, ...DIRECTOR_DSH_TOOLS].toSorted(),
    );
    expect(systemText(first)).toContain(PERSONA_FIRST.director);
    for (const tool of FORBIDDEN_TOOLS) expect(first.tools).not.toContain(tool);
    // The general chat kept its preset.
    expect(await rowPreset(page, general.id)).toBeNull();
    expect(selectedPresets(dsh.home, general.id)).not.toContain("cs-director");
    expect(session.issues).toEqual([]);
  });
});
