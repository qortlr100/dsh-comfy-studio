// The preset plugin (@cs/preset, stage 2-3f, docs/archive/PLAN_2-3f.md) on a real dsh: presets
// live in the dsh home's storage domain and reach the agent as dsh skills (the list) and, for an
// inline preset, as a system-prompt section; an agent's change is a proposal the user accepts,
// told to the agent at its next step; with auto-improve on, an edits-only change applies at once.

import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  PRESET_TOOLS,
  afterTool,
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

afterEach(removeTempFiles);

interface Answer<T> {
  status: number;
  body: T;
}

interface WirePreset {
  id: string;
  name: string;
  content: string;
  rev: string;
  inline: boolean;
  auto_improve: boolean;
  kinds?: string[];
  roles?: string[];
  families?: string[];
}

interface WireTemplates {
  presets: WirePreset[];
  created: string[];
  skipped: string[];
}

interface WireProposal {
  id: string;
  action: string;
  preset: string | null;
  status: string;
  turn: string | null;
}

function getJson<T>(page: Page, path: string): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}).then(async (response) => ({ status: response.status, body: await response.json() }))`,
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

/** The text of every message of a role in a request, joined. */
function textOf(request: FakeRequest | undefined, role: string): string {
  return (request?.messages ?? [])
    .filter((message) => message.role === role)
    .map((message) => message.text)
    .join("\n\n");
}

const RULES = "# Fox rules\n\nUse red fur.\nKeep the tail bushy.\n";

test("presets reach the agent as skills and an inline section; an agent's change waits for the user, and applies at once under auto-improve", async () => {
  const calls: Record<string, { name: string; arguments: Record<string, unknown> }> = {
    propose: {
      name: "cs_preset_update",
      arguments: {
        preset: "fox rules",
        edits: [{ old_text: "red fur", new_text: "orange fur" }],
        note: "the user corrected the colour",
      },
    },
    tag: {
      name: "cs_preset_update",
      arguments: {
        preset: "Fox rules",
        edits: [{ old_text: "bright orange fur", new_text: "bright orange fur, white chest" }],
        kinds: ["character"],
        note: "tag it",
      },
    },
    auto: {
      name: "cs_preset_update",
      arguments: {
        preset: "Fox rules",
        edits: [{ old_text: "orange fur", new_text: "bright orange fur" }],
        note: "confirmed on the last run",
      },
    },
  };
  const script: FakeScript = (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Preset chat" };
    const turn = turnOf(request);
    if (typeof turn !== "string") return { text: "plain reply" };
    if (afterTool(request)) return { text: `called the tool (${turn})` };
    const call = calls[turn];
    return call === undefined ? { text: `nothing to call (${turn})` } : { toolCalls: [call] };
  };

  await withChat(script, async ({ llm, session, page }) => {
    await createProject(page);
    const chat = visibleChat(page);
    const turn = async (name: string, done: string): Promise<void> => {
      await send(page, `cs-turn:${name} go`);
      await seeText(chat, `${done} (${name})`);
      await waitIdle(page);
    };
    const preset = async (id: string): Promise<WirePreset> =>
      (await getJson<WirePreset>(page, `/api/cs/preset?id=${id}`)).body;
    const proposals = async (status: string): Promise<WireProposal[]> =>
      (await getJson<WireProposal[]>(page, `/api/cs/preset/proposals?status=${status}`)).body;

    // No preset yet: nothing of ours in the system prompt.
    const empty = await getJson<{ presets: WirePreset[]; family_choices: Array<{ id: string }> }>(
      page,
      "/api/cs/presets",
    );
    expect(empty.body.presets).toEqual([]);
    expect(empty.body.family_choices.map((choice) => choice.id)).toContain("sdxl");

    // The user saves a rule to read on demand and a note that is always in context.
    const rules = await postJson<WirePreset>(page, "/api/cs/preset", {
      name: "Fox rules",
      description: "How foxes are drawn in this studio",
      content: RULES,
    });
    expect(rules.status).toBe(200);
    expect(rules.body).toMatchObject({ name: "Fox rules", inline: false, auto_improve: false });
    const memo = await postJson<WirePreset>(page, "/api/cs/preset", {
      name: "Memo",
      content: "The user likes autumn colours.",
      inline: true,
    });
    expect(memo.status).toBe(200);
    // A second preset with the same name is refused.
    const clash = await postJson<{ code: string }>(page, "/api/cs/preset", {
      name: " fox RULES ",
      content: "x",
    });
    expect(clash).toMatchObject({ status: 409, body: { code: "name_taken" } });

    // What the model gets: the tools, both presets in the skill list, and the inline one's text in
    // the system prompt (the other one's text is read on demand).
    await turn("look", "nothing to call");
    const [looked] = agentRequests(llm, "look");
    expect(looked?.tools).toEqual(expect.arrayContaining([...PRESET_TOOLS, "skill"]));
    const listed = textOf(looked, "user");
    expect(listed).toContain(
      `\`preset-${rules.body.id}\`: Fox rules — How foxes are drawn in this studio`,
    );
    expect(listed).toContain(`\`preset-${memo.body.id}\`: Memo`);
    const system = textOf(looked, "system");
    expect(system).toContain(`## Memo (preset-${memo.body.id}, rev ${memo.body.rev})`);
    expect(system).toContain("The user likes autumn colours.");
    expect(system).not.toContain("Keep the tail bushy.");

    // The agent's change is a proposal: the preset stays as it is.
    await turn("propose", "called the tool");
    const proposed = agentRequests(llm, "propose")
      .at(-1)
      ?.messages.findLast((message) => message.role === "tool")?.text;
    expect(proposed).toMatch(/waits as proposal/);
    const [waiting] = await proposals("pending");
    expect(waiting).toMatchObject({ action: "update", preset: rules.body.id, status: "pending" });
    if (waiting === undefined) throw new Error("No proposal is listed.");
    expect((await preset(rules.body.id)).content).toBe(RULES);

    // The user accepts: the text changes, a version holds the old one, and the agent is told at
    // its next step, once.
    const decided = await postJson<{ proposal: WireProposal; preset: WirePreset | null }>(
      page,
      "/api/cs/preset/proposal/decide",
      { id: waiting.id, decision: "accept" },
    );
    expect(decided).toMatchObject({ status: 200, body: { proposal: { status: "accepted" } } });
    const accepted = await preset(rules.body.id);
    expect(accepted.content).toBe(RULES.replace("red fur", "orange fur"));
    expect(accepted.rev).not.toBe(rules.body.rev);
    const versions = await getJson<Array<{ seq: number; source: string }>>(
      page,
      `/api/cs/preset/versions?id=${rules.body.id}`,
    );
    expect(versions.body).toEqual([expect.objectContaining({ seq: 1, source: "agent" })]);
    // Deciding again changes nothing.
    const again = await postJson<{ proposal: WireProposal }>(
      page,
      "/api/cs/preset/proposal/decide",
      { id: waiting.id, decision: "reject" },
    );
    expect(again.body.proposal.status).toBe("accepted");

    await turn("told", "nothing to call");
    const told = textOf(agentRequests(llm, "told").at(-1), "user");
    expect(told).toContain("Decisions on your preset proposals since your last step:");
    expect(told).toContain(`proposal ${waiting.id}`);
    expect(told).toContain(accepted.rev);

    // With auto-improve on, an edits-only change of that preset applies at once.
    const switched = await postJson<WirePreset>(page, "/api/cs/preset/update", {
      id: rules.body.id,
      auto_improve: true,
    });
    expect(switched).toMatchObject({ status: 200, body: { auto_improve: true } });
    await turn("auto", "called the tool");
    const applied = agentRequests(llm, "auto")
      .at(-1)
      ?.messages.findLast((message) => message.role === "tool")?.text;
    expect(applied).toMatch(/Applied without approval/);
    expect((await preset(rules.body.id)).content).toContain("bright orange fur");
    expect(await proposals("pending")).toEqual([]);
    const [automatic] = await proposals("auto");
    expect(automatic).toMatchObject({ preset: rules.body.id, status: "auto" });
    expect(automatic?.turn).not.toBeNull();
    // The decision message is not repeated.
    const later = agentRequests(llm, "auto")
      .at(0)
      ?.messages.filter((message) => message.text.includes("Decisions on your preset proposals"));
    expect(later).toHaveLength(1);

    // A call that carries a tag is a proposal even though auto-improve is on for this preset.
    await turn("tag", "called the tool");
    const [tagged] = await proposals("pending");
    expect(tagged).toMatchObject({
      preset: rules.body.id,
      status: "pending",
      kinds: ["character"],
    });
    expect((await preset(rules.body.id)).content).not.toContain("white chest");
    const tagDecided = await postJson<{ preset: WirePreset | null }>(
      page,
      "/api/cs/preset/proposal/decide",
      { id: tagged?.id, decision: "accept" },
    );
    expect(tagDecided.body.preset).toMatchObject({ kinds: ["character"] });

    // The built-in presets: two notes always loaded, and the drama recipes as tagged skills. The
    // notes are always loaded and start with automatic improvement off: no
    // mark yet, and an agent's edit of one is a proposal. Once the user switches one on, the
    // section marks it as the agent's own notes, apart from the user's rules.
    const templates = await postJson<WireTemplates>(page, "/api/cs/preset/templates", {});
    expect(templates.status).toBe(200);
    const recipeNames = [
      "캐릭터 시트 레시피",
      "장소·세트 일관성 레시피",
      "연속 샷(I2V) 연출 레시피",
    ];
    expect(templates.body.created).toEqual(["사용자 메모", "작업 메모", ...recipeNames]);
    expect(templates.body.skipped).toEqual([]);
    expect(templates.body.presets.map((made) => made.auto_improve)).toEqual(Array(5).fill(false));
    // Pressing it again makes nothing new and says what it skipped.
    const second = await postJson<WireTemplates>(page, "/api/cs/preset/templates", {});
    expect(second.body).toMatchObject({ presets: [], created: [], skipped: expect.any(Array) });
    expect(second.body.skipped).toHaveLength(5);
    await turn("notes", "nothing to call");
    const [userNotes, , sheet] = templates.body.presets;
    // The skill list of the agent's request carries the structured context line of each recipe.
    const skillList = textOf(agentRequests(llm, "notes").at(-1), "user");
    expect(skillList).toContain(`\`preset-${String(sheet?.id)}\`: 캐릭터 시트 레시피`);
    expect(skillList).toContain("For: kinds character; roles producer.");
    expect(skillList).toContain("For: kinds shot; roles planner, producer.");
    const plain = textOf(agentRequests(llm, "notes").at(-1), "system");
    expect(plain).toContain(`## 사용자 메모 (preset-${String(userNotes?.id)}, rev `);
    expect(plain).not.toContain("notes you maintain");
    const notesOn = await postJson<WirePreset>(page, "/api/cs/preset/update", {
      id: userNotes?.id,
      auto_improve: true,
    });
    expect(notesOn).toMatchObject({ status: 200, body: { auto_improve: true } });
    await turn("marked", "nothing to call");
    const withNotes = textOf(agentRequests(llm, "marked").at(-1), "system");
    expect(withNotes).toContain(`## 사용자 메모 (preset-${String(userNotes?.id)}, rev `);
    expect(withNotes).toContain("notes you maintain");
    expect(withNotes).toContain(`## Memo (preset-${memo.body.id}, rev ${memo.body.rev})`);

    expect(llm.requests.map((request) => request.state)).not.toContain("failed");
    // The page's only complaint is the refusal this test asked for (the name that is taken).
    expect(session.issues).toEqual([expect.stringContaining("status of 409")]);
  });
});
