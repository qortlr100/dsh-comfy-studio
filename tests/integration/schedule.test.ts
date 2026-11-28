// The schedule component (@cs/schedule, stage 2-3i, docs/archive/PLAN_2-3i.md) on a real dsh with
// its schedule service: an agent creates a schedule, which dsh stores with this project's folder
// and our agent preset; the agent lists and pauses its own schedules; deleting one is a proposal
// the user accepts. That a schedule fires at its time is dsh's part and is not tested here.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeScript } from "../harness/llm.ts";
import {
  SCHED_TOOLS,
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
import type { ListedProject } from "./chat-rig.ts";

afterEach(removeTempFiles);

interface Answer<T> {
  status: number;
  body: T;
}

interface WireStateBody {
  components: {
    proj: { proposals: Record<string, { id: string; operation: string; status: string }> };
    sched: { items: Record<string, { id: string; title: string; target: string }> };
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

/**
 * What dsh's storage holds for a schedule: the JSON files below the home's storage folder that
 * name the title, as text. Empty when there is none.
 */
function storedSchedule(home: string, title: string): string {
  const folder = join(home, "storages");
  if (!existsSync(folder)) return "";
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".json"))
    .map((name) => readFileSync(join(folder, name), "utf8"))
    .filter((text) => text.includes(title))
    .join("\n");
}

/** A one-shot far in the future, in dsh's two-line form. */
const RRULE = "DTSTART:20991231T090000Z\nRRULE:FREQ=DAILY;COUNT=1";

test("an agent creates, lists and pauses a schedule of its project; deleting it waits for the user", async () => {
  /** The schedule the first turn made, which the later tool calls name. */
  let schedule = "";
  const script: FakeScript = (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Schedule chat" };
    const turn = turnOf(request);
    if (typeof turn !== "string") return { text: "plain reply" };
    if (afterTool(request)) return { text: `called the tool (${turn})` };
    const calls: Record<string, { name: string; arguments: Record<string, unknown> }> = {
      create: {
        name: "cs_sched_create",
        arguments: {
          title: "Year-end check",
          prompt: "List the assets that still wait for review and say how many there are.",
          rrule: RRULE,
          target: "new_once",
          reason: "the user asked for a reminder",
        },
      },
      list: { name: "cs_sched_list", arguments: { reason: "see what is scheduled" } },
      pause: {
        name: "cs_sched_update",
        arguments: { schedule, active: false, reason: "the user asked to pause it" },
      },
      relist: { name: "cs_sched_list", arguments: { reason: "check the pause" } },
      remove: {
        name: "cs_sched_delete",
        arguments: { schedule, reason: "the user no longer wants it" },
      },
      // Denser than an agent may schedule.
      dense: {
        name: "cs_sched_create",
        arguments: {
          title: "Every minute",
          prompt: "Say hello.",
          rrule: "DTSTART:20200101T000000Z\nRRULE:FREQ=MINUTELY",
          reason: "try a dense rule",
        },
      },
      hourly: {
        name: "cs_sched_create",
        arguments: {
          title: "Hourly look",
          prompt: "Say how many assets wait for review.",
          rrule: "DTSTART:20200101T000000Z\nRRULE:FREQ=HOURLY",
          target: "new",
          reason: "the user asked for an hourly look",
        },
      },
    };
    const call = calls[turn];
    return call === undefined ? { text: "plain reply" } : { toolCalls: [call] };
  };

  await withChat(script, async ({ dsh, llm, session, page }) => {
    const project = await createProject(page);
    const chat = visibleChat(page);
    const turn = async (name: string): Promise<string> => {
      await send(page, `cs-turn:${name} go`);
      await seeText(chat, `called the tool (${name})`);
      await waitIdle(page);
      return (
        agentRequests(llm, name)
          .at(-1)
          ?.messages.findLast((message) => message.role === "tool")?.text ?? ""
      );
    };
    const owned = async (): Promise<Array<{ id: string; title: string; target: string }>> =>
      Object.values((await stateOf(page, project)).components.sched.items);

    // The agent's create runs at once: the project owns the schedule, and dsh holds it with this
    // project's folder and our agent preset for the session it will make.
    const created = await turn("create");
    const [offered] = agentRequests(llm, "create");
    expect(offered?.tools).toEqual(expect.arrayContaining(SCHED_TOOLS));
    // dsh's own schedule tools, which see every schedule of the home, are not in our preset.
    expect(offered?.tools).not.toContain("schedule_create");
    expect(created).not.toMatch(/^proposed /);
    const [made] = await owned();
    expect(made).toMatchObject({ title: "Year-end check", target: "new_once" });
    if (made === undefined) throw new Error("The project owns no schedule.");
    schedule = made.id;
    const stored = storedSchedule(dsh.home.dshHome, "Year-end check");
    expect(stored).not.toBe("");
    expect(stored).toContain(JSON.stringify(project.path).slice(1, -1));
    expect(stored).toContain('"comfy-studio"');

    // It lists its own schedule as dsh reports it.
    const listed = await turn("list");
    expect(listed).toContain(schedule);
    expect(listed).toContain("active");
    expect(listed).toContain("FREQ=DAILY;COUNT=1");

    // Pausing is an update, at once.
    await turn("pause");
    expect(await turn("relist")).toContain("paused");

    // Deleting is a proposal: the schedule stays until the user accepts.
    expect(await turn("remove")).toMatch(/proposed \S+: the call of cs_sched_delete/);
    expect(await owned()).toHaveLength(1);
    const [proposal] = Object.values((await stateOf(page, project)).components.proj.proposals);
    expect(proposal).toMatchObject({ operation: "sched.delete", status: "pending" });
    if (proposal === undefined) throw new Error("No proposal is listed.");
    const decided = await postJson<{ proposal: { status: string }; record: { status: string } }>(
      page,
      "/api/cs/proposal/decide",
      { project: project.id, proposal: proposal.id, decision: "accept", surface: "view" },
    );
    expect(decided).toMatchObject({
      status: 200,
      body: { proposal: { status: "accepted" }, record: { status: "done" } },
    });
    expect(await owned()).toEqual([]);
    expect(storedSchedule(dsh.home.dshHome, "Year-end check")).toBe("");

    // An agent's rule repeats at most once an hour: a denser one is refused before dsh sees it.
    expect(await turn("dense")).toContain("at most once an hour");
    expect(await owned()).toEqual([]);

    // Removing the project pauses the schedules it owns: nothing goes on starting sessions in a
    // folder that is no longer a project.
    await turn("hourly");
    expect(await owned()).toHaveLength(1);
    expect(storedSchedule(dsh.home.dshHome, "Hourly look")).toMatch(/"status":\s*"active"/);
    const removed = await postJson<{ ok: boolean }>(page, "/api/cs/projects/delete", {
      project: project.id,
    });
    expect(removed).toMatchObject({ status: 200, body: { ok: true } });
    expect(storedSchedule(dsh.home.dshHome, "Hourly look")).toMatch(/"status":\s*"paused"/);

    expect(llm.requests.map((request) => request.state)).not.toContain("failed");
    expect(session.issues).toEqual([]);
  });
});
