// The work procedures (@cs/procedures, stage 2-4, docs/archive/PLAN_2-4.md) on a real dsh: the
// model gets each procedure in its skill list and loads a text with dsh's skill tool, and every
// tool a procedure names is one the agent really has.

import { readdirSync, readFileSync } from "node:fs";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeScript } from "../harness/llm.ts";
import {
  GEN_RUN_TOOL,
  BLENDER_TOOLS,
  IMAGE_TOOLS,
  MEDIA_TRANSCRIBE_TOOL,
  SPEECH_TOOLS,
  WORKFLOW_IMPORT_RUN_TOOL,
  WORKFLOW_IMPORT_SAVED_TOOL,
  WORKFLOW_LOOKUP_TOOLS,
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

/** The procedures as the package ships them: the name and the text of every skill file. */
const SKILLS_FOLDER = new URL("../../packages/procedures/skills/", import.meta.url);
const PROCEDURES = readdirSync(SKILLS_FOLDER)
  .filter((file) => file.endsWith(".md"))
  .map((file) => ({
    name: file.slice(0, -".md".length),
    text: readFileSync(new URL(file, SKILLS_FOLDER), "utf8"),
  }));

/** One turn: the model loads a procedure and answers. */
const script: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) return { text: "Procedure chat" };
  const turn = turnOf(request);
  if (typeof turn !== "string") return { text: "plain reply" };
  if (afterTool(request)) return { text: `loaded (${turn})` };
  return { toolCalls: [{ name: "skill", arguments: { name: "cs-generate" } }] };
};

test("the procedures are in the model's skill list, load with the skill tool, and name tools the agent has", async () => {
  await withChat(script, async ({ llm, session, page }) => {
    await createProject(page);
    await send(page, "cs-turn:load go");
    await seeText(visibleChat(page), "loaded (load)");
    await waitIdle(page);

    // Every skill file is checked below; the unit test pins the files to the registered procedures, so a
    // registered procedure is always among them (the drama procedures of stage 8-3 included).
    expect(PROCEDURES.map((procedure) => procedure.name)).toEqual(
      expect.arrayContaining([
        "cs-drama-directing",
        "cs-shot-continuity",
        "cs-timeline-editing",
        "cs-locations-styles",
      ]),
    );
    const [first] = agentRequests(llm, "load");
    const listed = (first?.messages ?? [])
      .filter((message) => message.role === "user")
      .map((message) => message.text)
      .join("\n");
    for (const procedure of PROCEDURES) {
      expect(listed).toContain(`\`${procedure.name}\`: Load `);
    }

    // The skill tool answers with the procedure's text.
    const loaded = agentRequests(llm, "load")
      .at(-1)
      ?.messages.findLast((message) => message.role === "tool")?.text;
    const generate = PROCEDURES.find((procedure) => procedure.name === "cs-generate");
    expect(loaded).toContain("# Generate Images, Video or Audio");
    expect(loaded).toContain(generate?.text.trim().split("\n").at(-1));

    // Every tool a procedure names exists. The run tool and the workflow's server reads are there only
    // with a generation provider, the transcription tool only with a configured transcription server,
    // the speech tools only with a configured TTS provider, and the Blender tools only with a configured
    // render worker. The image API tools likewise exist only with a configured image provider. A tool that
    // exists only under a configuration is added here by name, never by loosening the check.
    const tools = new Set([
      ...(first?.tools ?? []),
      GEN_RUN_TOOL,
      ...WORKFLOW_LOOKUP_TOOLS,
      WORKFLOW_IMPORT_RUN_TOOL,
      WORKFLOW_IMPORT_SAVED_TOOL,
      MEDIA_TRANSCRIBE_TOOL,
      ...IMAGE_TOOLS,
      ...SPEECH_TOOLS,
      ...BLENDER_TOOLS,
    ]);
    for (const procedure of PROCEDURES) {
      const named = [...procedure.text.matchAll(/`((?:cs_)?[a-z]+(?:_[a-z]+)+)`/g)]
        .map((match) => match[1] ?? "")
        .filter((name) => name.startsWith("cs_"));
      expect(named.length, procedure.name).toBeGreaterThan(0);
      for (const name of named) expect(tools, `${procedure.name}: ${name}`).toContain(name);
    }
    // The tools of dsh that the procedures lean on.
    expect(tools).toContain("skill");

    expect(llm.requests.map((request) => request.state)).not.toContain("failed");
    expect(session.issues).toEqual([]);
  });
});
