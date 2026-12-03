// The drama team (stage 8-1, docs/archive/PLAN_8-1.md) on a real dsh with the fake model: the director
// delegates to role presets with the subagent tool's agent_preset, each child runs under its role's
// persona without the subagent tool, and the roles' call guard (@cs/roles over @cs/project's call
// guards) refuses what does not fit: the writer's production call, the producer's production while
// a story rejection is open (until the user resolves it through the view API), and any cs_* call of
// a child started in another folder (the project layer's folder fence). A chat of the general
// preset is held to none of the role rules.

import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  GEN_RUN_TOOL,
  PERSONA_FIRST,
  STEP_TIMEOUT_MS,
  afterTool,
  blankChatOnDefault,
  createProject,
  defaultPresetPatch,
  isTitleRequest,
  patchFile,
  removeTempFiles,
  seeText,
  send,
  sessionRows,
  systemText,
  tempDir,
  turnOf,
  userTexts,
  visibleChat,
  waitIdle,
  withChat,
} from "./chat-rig.ts";
import { postJson } from "./comfy-provider-rig.ts";

afterEach(removeTempFiles);

const PROVIDER_PATH = fileURLToPath(new URL("./fixtures/catalog-provider.ts", import.meta.url));

/** The persona of the general preset comfy-studio, as preset.test.ts reads it. */
const GENERAL_PERSONA = "You are the assistant of ComfyStudio";

/** The target the reviewer rejects for a story issue. */
const STORY_TARGET = "episode 1 script";

/** A production call: the guard answers before the operation reads its arguments. */
const GEN_RUN_ARGS = { reason: "make the first shot", workflow: "wf-missing" };

/** What the reviewer child records: a story rejection of one target. */
const REVIEW_ARGS = {
  reason: "review the script",
  items: [
    {
      target: STORY_TARGET,
      verdict: "fail",
      issues: [
        {
          severity: "major",
          category: "plot",
          detail: "The ending contradicts the setup.",
          root_stage: "story",
        },
      ],
    },
  ],
};

/** Each director turn: the role it delegates to, the child's first call, and whether it starts elsewhere. */
const PHASES = {
  write: { preset: "cs-writer", tool: GEN_RUN_TOOL, args: GEN_RUN_ARGS, elsewhere: false },
  review: { preset: "cs-reviewer", tool: "cs_review_submit", args: REVIEW_ARGS, elsewhere: false },
  held: { preset: "cs-producer", tool: GEN_RUN_TOOL, args: GEN_RUN_ARGS, elsewhere: false },
  free: { preset: "cs-producer", tool: GEN_RUN_TOOL, args: GEN_RUN_ARGS, elsewhere: false },
  fence: { preset: "cs-producer", tool: "cs_proj_state", args: {}, elsewhere: true },
} as const;

type Phase = keyof typeof PHASES;

function isPhase(name: string | undefined): name is Phase {
  return name !== undefined && Object.hasOwn(PHASES, name);
}

/**
 * The task of a phase's child, so the fake model knows which child asks. dsh appends its own
 * instructions to the task without a space, so the marker ends with one.
 */
const childTask = (phase: Phase): string => `CS-ROLE ${phase} (role step)`;

/** The phase of a child's request, from the task it was given; undefined for the director and the general chat. */
function childPhase(request: FakeRequest): Phase | undefined {
  // A completion notice in the director's conversation may quote the task.
  if (systemText(request).includes(PERSONA_FIRST.director)) return undefined;
  const task = userTexts(request).find((text) => text.startsWith("CS-ROLE "));
  const phase = task?.split(" ")[1];
  return isPhase(phase) ? phase : undefined;
}

/** The messages after the last prompt of the request's turn. */
function sinceTurn(request: FakeRequest): FakeRequest["messages"] {
  const start = request.messages.findLastIndex(
    (message) => message.role === "user" && message.text.startsWith("cs-turn:"),
  );
  return request.messages.slice(start + 1);
}

/** How many tool results the request's turn has. */
const toolResults = (request: FakeRequest): number =>
  sinceTurn(request).filter((message) => message.role === "tool").length;

function call(name: string, args: Readonly<Record<string, unknown>>): FakeReply {
  return { toolCalls: [{ name, arguments: args }] };
}

function scriptFor(elsewhere: string): FakeScript {
  return (request) => {
    if (isTitleRequest(request)) return { text: "Team chat" };
    const child = childPhase(request);
    if (child !== undefined) {
      // Each child makes its phase's call once, then reports.
      if (!request.messages.some((message) => message.role === "tool"))
        return call(PHASES[child].tool, PHASES[child].args);
      return { text: `CS-ROLE-DONE ${child}` };
    }
    const turn = turnOf(request);
    if (turn === "general") {
      // The general preset: a story rejection of its own, then a production call.
      const done = toolResults(request);
      if (done === 0)
        return call("cs_review_submit", {
          ...REVIEW_ARGS,
          items: [{ ...REVIEW_ARGS.items[0], target: "general script" }],
        });
      if (done === 1) return call(GEN_RUN_TOOL, GEN_RUN_ARGS);
      return { text: "general done" };
    }
    if (!isPhase(turn)) return { text: "plain reply" };
    if (toolResults(request) === 0) {
      const phase = PHASES[turn];
      return call("subagent", {
        description: `${turn} step`,
        prompt: childTask(turn),
        agent_preset: phase.preset,
        ...(phase.elsewhere ? { cwd: elsewhere } : {}),
      });
    }
    const back = sinceTurn(request).some(
      (message) => message.role !== "assistant" && message.text.includes(`CS-ROLE-DONE ${turn}`),
    );
    return { text: back ? `director saw ${turn}` : "director waits" };
  };
}

/** The first request of a phase's child. */
function childFirst(requests: readonly FakeRequest[], phase: Phase): FakeRequest {
  const first = requests.find((request) => childPhase(request) === phase);
  if (first === undefined) throw new Error(`The ${phase} child made no request.`);
  return first;
}

/** The result of a phase's child's tool call, as the child read it. */
function childResult(requests: readonly FakeRequest[], phase: Phase): string {
  const back = requests.find((request) => childPhase(request) === phase && afterTool(request));
  return back?.messages.at(-1)?.text ?? "";
}

/** The results of the general chat's tool calls, in order. */
function generalResults(requests: readonly FakeRequest[]): string[] {
  const last = requests.findLast((request) => turnOf(request) === "general" && afterTool(request));
  return (last === undefined ? [] : sinceTurn(last))
    .filter((message) => message.role === "tool")
    .map((message) => message.text);
}

interface StateBody {
  components: {
    review?: {
      targets: Record<string, { verdict: string; resolved_by?: string }>;
      reviews: Array<{ session?: string; parent_session?: string }>;
    };
    proj: { proposals: Record<string, { operation: string }> };
  };
}

test("the director delegates by role, the roles' guard and the folder fence refuse what does not fit, and the general preset is free", async () => {
  const elsewhere = tempDir("elsewhere");
  const providerPatch = patchFile(
    [{ insert: [{ id: "cs-test-catalog-provider", name: PROVIDER_PATH }] }],
    "provider.patch.yml",
  );

  await withChat(
    scriptFor(elsewhere),
    async ({ dsh, llm, session, page }) => {
      const project = await createProject(page);
      const director = await blankChatOnDefault(dsh, page, "cs-director");
      const chat = visibleChat(page);
      const turn = async (name: string, reply: string): Promise<void> => {
        await send(page, `cs-turn:${name} go`);
        await seeText(chat, reply);
        await waitIdle(page);
      };
      const stateOf = (): Promise<StateBody> =>
        page.evaluate<StateBody>(
          `fetch("/api/cs/state?project=${project.id}").then((response) => response.json())`,
        );
      const genProposals = async (): Promise<number> =>
        Object.values((await stateOf()).components.proj.proposals).filter(
          (proposal) => proposal.operation === "gen.run",
        ).length;

      // The director delegates to the writer: the child runs the writer's persona without the
      // subagent tool, and its production call is refused for its role, with no proposal.
      await turn("write", "director saw write");
      const writer = childFirst(llm.requests, "write");
      expect(systemText(writer)).toContain(PERSONA_FIRST.writer);
      expect(writer.tools).not.toContain("subagent");
      expect(writer.tools).toContain(GEN_RUN_TOOL);
      expect(childResult(llm.requests, "write")).toContain(
        "As the writer (cs-writer) you do not make images",
      );
      expect(await genProposals()).toBe(0);

      // The reviewer rejects the script for a story issue.
      await turn("review", "director saw review");
      expect(systemText(childFirst(llm.requests, "review"))).toContain(PERSONA_FIRST.reviewer);
      expect(childResult(llm.requests, "review")).not.toContain("you do not record");
      const key = `t:${STORY_TARGET}`;
      expect((await stateOf()).components.review?.targets[key]?.verdict).toBe("fail");
      // The child's record names the chat that delegated it (`parent_session`), so the director's chat draws it.
      const reviewed = (await stateOf()).components.review?.reviews.at(-1);
      expect(reviewed?.parent_session).toBe(director.id);
      expect(reviewed?.session).toBeDefined();
      expect(reviewed?.session).not.toBe(director.id);

      // The producer's production is held while that rejection is open, naming it and its fixer.
      await turn("held", "director saw held");
      expect(systemText(childFirst(llm.requests, "held"))).toContain(PERSONA_FIRST.producer);
      const held = childResult(llm.requests, "held");
      expect(held).toContain("Production is on hold");
      expect(held).toContain(STORY_TARGET);
      expect(held).toContain("the writer (cs-writer)");
      expect(await genProposals()).toBe(0);

      // The user marks the rejection resolved in the app; the same call is no longer held.
      const resolved = await postJson<{ status: string; actor: string }>(
        page,
        "/api/cs/operation",
        {
          project: project.id,
          operation: "review.resolve",
          params: { targets: [STORY_TARGET] },
          surface: "view",
        },
      );
      expect(resolved).toMatchObject({ status: 200, body: { status: "done", actor: "user" } });
      expect((await stateOf()).components.review?.targets[key]?.resolved_by).toBeDefined();
      await turn("free", "director saw free");
      const free = childResult(llm.requests, "free");
      expect(free).not.toBe("");
      expect(free).not.toContain("Production is on hold");
      expect(free).not.toContain("you do not make");

      // A child started in another folder is refused every cs_* tool by the folder fence.
      await turn("fence", "director saw fence");
      expect(childResult(llm.requests, "fence")).toContain(
        "A delegated agent must be started without cwd",
      );

      // A new chat from the navigator runs the general preset: no role rule holds there, even
      // with a story rejection of its own open.
      await page.locator("[data-cs-navigator] [data-cs-new-chat]").first().click();
      await expect
        .poll(async () => (await sessionRows(page)).find((row) => row.active)?.id, {
          timeout: STEP_TIMEOUT_MS,
        })
        .not.toBe(director.id);
      await turn("general", "general done");
      const general = llm.requests.find((request) => turnOf(request) === "general");
      expect(general === undefined ? "" : systemText(general)).toContain(GENERAL_PERSONA);
      const [submitted, generated] = generalResults(llm.requests);
      expect(submitted).not.toContain("you do not record");
      expect(generated).not.toBe("");
      expect(generated).not.toContain("Production is on hold");
      expect(generated).not.toContain("you do not make");

      expect(llm.requests.map((request) => request.state)).not.toContain("failed");
      expect(session.issues).toEqual([]);
    },
    { patches: [providerPatch, defaultPresetPatch("cs-director")] },
  );
}, 180_000);
