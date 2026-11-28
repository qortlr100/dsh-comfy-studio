// The document component (@cs/document, stage 2-3g, docs/archive/PLAN_2-3g.md) on a real dsh: an
// agent writes a document and edits passages of it at once; the edits apply to the text as it is
// now, so what the user changed in between survives; a delete is a proposal; the user brings a
// version back.

import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeScript } from "../harness/llm.ts";
import {
  DOC_TOOLS,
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

interface WireDocument {
  id: string;
  kind: string;
  name: string;
  chars: number;
  versions: Array<{ name: string; chars: number; actor: string; record: string }>;
}

interface WireStateBody {
  components: {
    proj: { proposals: Record<string, { operation: string; status: string }> };
    doc: { items: Record<string, WireDocument> };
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

/** The project's only document. */
async function onlyDocument(page: Page, project: ListedProject): Promise<WireDocument> {
  const [document, ...others] = Object.values((await stateOf(page, project)).components.doc.items);
  if (document === undefined || others.length > 0) {
    throw new Error("The project does not have exactly one document.");
  }
  return document;
}

const FIRST_TEXT = "# Plan\n\nstep one\nstep two\n";

test("an agent writes and edits a document at once, on the text as it is now; a delete waits for the user; a version comes back", async () => {
  const calls: Record<string, { name: string; arguments: Record<string, unknown> }> = {
    create: {
      name: "cs_doc_create",
      arguments: { name: "Plan", content: FIRST_TEXT, reason: "write the plan down" },
    },
    update: {
      name: "cs_doc_update",
      arguments: {
        doc: "plan",
        edits: [{ old_text: "step two", new_text: "step 2 (agent)" }],
        reason: "the user asked for a change",
      },
    },
    read: { name: "cs_doc_read", arguments: { doc: "Plan", reason: "check the text" } },
    remove: { name: "cs_doc_delete", arguments: { doc: "Plan", reason: "the user asked" } },
  };
  const script: FakeScript = (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Document chat" };
    const turn = turnOf(request);
    if (typeof turn !== "string") return { text: "plain reply" };
    if (afterTool(request)) return { text: `called the tool (${turn})` };
    const call = calls[turn];
    return call === undefined ? { text: "plain reply" } : { toolCalls: [call] };
  };

  await withChat(script, async ({ llm, session, page }) => {
    const project = await createProject(page);
    const chat = visibleChat(page);
    const turn = async (name: string): Promise<void> => {
      await send(page, `cs-turn:${name} do it`);
      await seeText(chat, `called the tool (${name})`);
      await waitIdle(page);
    };
    /** The text of the tool result the model got in the turn. */
    const toolResult = (name: string): string =>
      agentRequests(llm, name)
        .at(-1)
        ?.messages.findLast((message) => message.role === "tool")?.text ?? "";

    // The agent's create runs at once.
    await turn("create");
    const [offered] = agentRequests(llm, "create");
    expect(offered?.tools).toEqual(expect.arrayContaining(DOC_TOOLS));
    for (const hidden of ["cs_doc_restore", "cs_doc_import"]) {
      expect(offered?.tools).not.toContain(hidden);
    }
    const made = await onlyDocument(page, project);
    expect(made).toMatchObject({
      kind: "markdown",
      name: "Plan",
      chars: FIRST_TEXT.length,
      versions: [],
    });

    // The user changes another passage in the app.
    const edited = await postJson<{ status: string }>(page, "/api/cs/operation", {
      project: project.id,
      operation: "doc.update",
      params: { doc: made.id, edits: [{ old_text: "step one", new_text: "STEP ONE (user)" }] },
      surface: "view",
    });
    expect(edited).toMatchObject({ status: 200, body: { status: "done" } });

    // The agent's edit names a passage of the text it read earlier; it applies to the text as it
    // is now, and both changes are there.
    await turn("update");
    await turn("read");
    const read = toolResult("read");
    expect(read).toContain("STEP ONE (user)");
    expect(read).toContain("step 2 (agent)");
    const twice = await onlyDocument(page, project);
    expect(twice.versions.map((version) => version.actor)).toEqual(["agent", "user"]);
    const first = twice.versions.at(-1);
    expect(first).toMatchObject({ name: "Plan", chars: FIRST_TEXT.length });
    if (first === undefined) throw new Error("The document has no version.");

    // A delete is a proposal: the document stays.
    await turn("remove");
    expect(toolResult("remove")).toMatch(/proposed \S+: the call of cs_doc_delete/);
    const waiting = Object.values((await stateOf(page, project)).components.proj.proposals);
    expect(waiting).toEqual([
      expect.objectContaining({ operation: "doc.delete", status: "pending" }),
    ]);
    expect((await onlyDocument(page, project)).id).toBe(made.id);

    // The user brings the first text back, naming the version by its record; what it replaced is
    // kept as the newest version.
    const restored = await postJson<{ status: string }>(page, "/api/cs/operation", {
      project: project.id,
      operation: "doc.restore",
      params: { doc: made.id, record: first.record },
      surface: "view",
    });
    expect(restored).toMatchObject({ status: 200, body: { status: "done" } });
    const back = await onlyDocument(page, project);
    expect(back.chars).toBe(FIRST_TEXT.length);
    expect(back.versions).toHaveLength(3);

    expect(llm.requests.map((request) => request.state)).not.toContain("failed");
    expect(session.issues).toEqual([]);
  });
});
