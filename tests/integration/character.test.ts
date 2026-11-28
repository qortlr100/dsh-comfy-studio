// The character component (@cs/character, stage 2-3e, docs/archive/PLAN_2-3e.md) on a real dsh: an
// agent's profile writes are proposals the user accepts; an accepted proposal leaves alone the
// fields the user changed after it was made; an agent adds reference images at once.

import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeScript } from "../harness/llm.ts";
import {
  CHAR_TOOLS,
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

/** A 1×1 PNG. */
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

interface Answer<T> {
  status: number;
  body: T;
}

interface WireCharacter {
  id: string;
  name: string;
  summary: string;
  appearance: string;
  references: Array<{ asset: string; role: string; note: string }>;
}

interface WireProposal {
  id: string;
  operation: string;
  status: string;
  params: Record<string, unknown>;
}

interface WireStateBody {
  components: {
    proj: { proposals: Record<string, WireProposal> };
    char: { items: Record<string, WireCharacter>; roles: Array<{ key: string; label: string }> };
  };
}

interface DecideBody {
  proposal: { status: string };
  record: { status: string; actor: string; report?: Record<string, unknown> } | null;
}

function stateOf(page: Page, project: ListedProject): Promise<WireStateBody> {
  return page.evaluate<WireStateBody>(
    `fetch("/api/cs/state?project=${project.id}").then((response) => response.json())`,
  );
}

function postBytes<T>(page: Page, path: string, base64: string): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}, {
      method: "POST",
      body: Uint8Array.from(atob(${JSON.stringify(base64)}), (c) => c.charCodeAt(0)),
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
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

/** The project's pending proposals. */
async function pending(page: Page, project: ListedProject): Promise<WireProposal[]> {
  const state = await stateOf(page, project);
  return Object.values(state.components.proj.proposals).filter(
    (proposal) => proposal.status === "pending",
  );
}

/** The project's only character. */
async function onlyCharacter(page: Page, project: ListedProject): Promise<WireCharacter> {
  const [character, ...others] = Object.values(
    (await stateOf(page, project)).components.char.items,
  );
  if (character === undefined || others.length > 0) {
    throw new Error("The project does not have exactly one character.");
  }
  return character;
}

test("an agent proposes a character and a profile change; the accepted change skips what the user edited since; references are added at once", async () => {
  /** The image the page uploaded, which the script's last tool call names. */
  let image = "";
  const calls: Record<string, { name: string; arguments: Record<string, unknown> }> = {
    create: {
      name: "cs_char_create",
      arguments: {
        name: "Hana",
        summary: "A courier",
        appearance: "short black hair",
        reason: "the user described her",
      },
    },
    update: {
      name: "cs_char_update",
      arguments: {
        character: "hana",
        changes: { summary: "A night courier", appearance: "long silver hair" },
        reason: "the user changed her look",
      },
    },
  };
  const script: FakeScript = (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Character chat" };
    const turn = turnOf(request);
    if (typeof turn !== "string") return { text: "plain reply" };
    if (afterTool(request)) return { text: `called the tool (${turn})` };
    if (turn === "refs") {
      return {
        toolCalls: [
          {
            name: "cs_char_add_references",
            arguments: {
              role: "전신",
              note: "the look to keep",
              inputs: { image: [image] },
              reason: "the user picked this image",
            },
          },
        ],
      };
    }
    const call = calls[turn];
    return call === undefined ? { text: "plain reply" } : { toolCalls: [call] };
  };

  await withChat(script, async ({ llm, session, page }) => {
    const project = await createProject(page);
    const chat = visibleChat(page);
    const decide = (proposal: string): Promise<Answer<DecideBody>> =>
      postJson<DecideBody>(page, "/api/cs/proposal/decide", {
        project: project.id,
        proposal,
        decision: "accept",
        surface: "view",
      });

    // A new project has the six reference roles and no character.
    const fresh = await stateOf(page, project);
    expect(fresh.components.char.items).toEqual({});
    expect(fresh.components.char.roles.map((role) => role.key)).toEqual([
      "closeup",
      "bust",
      "full",
      "sheet",
      "outfit",
      "expression",
    ]);

    // The agent's create is a proposal: no character until the user accepts.
    await send(page, "cs-turn:create make Hana");
    await seeText(chat, "called the tool (create)");
    await waitIdle(page);
    const [offered, afterCreate] = agentRequests(llm, "create");
    if (offered === undefined || afterCreate === undefined) {
      throw new Error("The turn made no request.");
    }
    expect(offered.tools).toEqual(expect.arrayContaining(CHAR_TOOLS));
    for (const hidden of ["cs_char_delete", "cs_char_copy", "cs_char_set_roles"]) {
      expect(offered.tools).not.toContain(hidden);
    }
    expect(afterCreate.messages.at(-1)?.text).toMatch(/^proposed \S+: the call of cs_char_create/);
    expect(Object.values((await stateOf(page, project)).components.char.items)).toEqual([]);
    const [createProposal] = await pending(page, project);
    if (createProposal === undefined) throw new Error("No proposal is listed.");
    const created = await decide(createProposal.id);
    expect(created.body).toMatchObject({
      proposal: { status: "accepted" },
      record: { status: "done", actor: "user" },
    });
    const hana = await onlyCharacter(page, project);
    expect(hana).toMatchObject({
      name: "Hana",
      summary: "A courier",
      appearance: "short black hair",
    });

    // The agent proposes two fields; the proposal stores what each field held then.
    await send(page, "cs-turn:update change her look");
    await seeText(chat, "called the tool (update)");
    await waitIdle(page);
    const [updateProposal] = await pending(page, project);
    if (updateProposal === undefined) throw new Error("No update proposal is listed.");
    expect(updateProposal).toMatchObject({
      operation: "char.update",
      params: {
        character: hana.id,
        changes: { summary: "A night courier", appearance: "long silver hair" },
        base: { summary: "A courier", appearance: "short black hair", portrait: null },
      },
    });

    // Meanwhile the user rewrites one of them in the app.
    const edited = await postJson<{ status: string }>(page, "/api/cs/operation", {
      project: project.id,
      operation: "char.update",
      params: { character: hana.id, changes: { summary: "The user's own line" } },
      surface: "view",
    });
    expect(edited).toMatchObject({ status: 200, body: { status: "done" } });

    // Accepting applies the field the user left alone and skips the one the user changed.
    const updated = await decide(updateProposal.id);
    expect(updated.body.proposal.status).toBe("accepted");
    expect(updated.body.record?.report).toMatchObject({
      changed: { appearance: "long silver hair" },
      skipped: ["summary"],
    });
    expect(await onlyCharacter(page, project)).toMatchObject({
      summary: "The user's own line",
      appearance: "long silver hair",
    });

    // The agent adds an image the user uploaded as a reference: that runs at once, and the role is
    // found by its label.
    const upload = await postBytes<{ asset: string }>(
      page,
      `/api/cs/asset/upload?project=${project.id}&name=hana.png&mime=${encodeURIComponent("image/png")}`,
      PNG_BASE64,
    );
    expect(upload.status).toBe(200);
    image = upload.body.asset;
    await send(page, "cs-turn:refs keep this look");
    await seeText(chat, "called the tool (refs)");
    await waitIdle(page);
    expect(agentRequests(llm, "refs").at(-1)?.messages.at(-1)?.text).not.toMatch(/^proposed /);
    expect((await onlyCharacter(page, project)).references).toEqual([
      { asset: image, role: "full", note: "the look to keep" },
    ]);
    expect(await pending(page, project)).toEqual([]);

    expect(llm.requests.map((request) => request.state)).not.toContain("failed");
    expect(session.issues).toEqual([]);
  });
});
