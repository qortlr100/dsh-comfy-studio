// Chat references (stage 2-5, docs/archive/PLAN_2-5.md) on a real dsh: what the user points at in a
// chat message with a cs: mention reaches the model, once, as IDs with what the owning component
// says about each (@cs/chat-references and the components' mention kinds); and an image the user
// attaches in a project's chat becomes an asset of the project whose ID the model learns in the
// same turn (@cs/asset).

import { crc32, deflateSync } from "node:zlib";
import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  agentRequests,
  createProject,
  DSH_CHAT,
  isTitleRequest,
  removeTempFiles,
  seeText,
  send,
  TURN_TIMEOUT_MS,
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
  assets: { id: string; mime: string; name: string }[];
  components: {
    doc: { items: Record<string, { id: string; name: string }> };
    char: { items: Record<string, { id: string; name: string }> };
    asset: { items: Record<string, { origin: string; review: string }> };
  };
}

/** A PNG chunk: length, type, data and the checksum of type and data. */
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, sum]);
}

/** A valid 2×2 PNG of one colour (dsh refuses a file that is not an image). */
function png(red: number, green: number, blue: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(2, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = [0, red, green, blue, red, green, blue];
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([...row, ...row]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Attach a file through the composer's own file input, and wait until dsh stored it and the composer offers to send
 * (the send button stays disabled while an upload is on its way).
 */
async function attach(page: Page, name: string, buffer: Buffer): Promise<void> {
  const chat = visibleChat(page);
  const stored = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/session/uploadFileBinary",
  );
  await chat.locator('input[type="file"]').setInputFiles({ name, mimeType: "image/png", buffer });
  expect((await stored).status()).toBe(200);
  await expect
    .poll(() => chat.locator(DSH_CHAT.primary).isEnabled(), { timeout: TURN_TIMEOUT_MS })
    .toBe(true);
}

/** The text of the user-role messages of a request. */
function userText(request: FakeRequest | undefined): string {
  return (request?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => message.text)
    .join("\n");
}

/** The asset ID of the one asset line after `marker` in a text. */
function assetAfter(text: string, marker: string): string {
  const at = text.lastIndexOf(marker);
  if (at < 0) throw new Error(`The request does not hold ${JSON.stringify(marker)}.`);
  const found = /- asset: ([0-9a-f]{64}) \(image\/png\)/u.exec(text.slice(at));
  if (found?.[1] === undefined) throw new Error("No asset line follows the marker.");
  return found[1];
}

function stateOf(page: Page, project: ListedProject): Promise<WireStateBody> {
  return page.evaluate<WireStateBody>(
    `fetch("/api/cs/state?project=${project.id}").then((response) => response.json())`,
  );
}

function runAsUser(
  page: Page,
  project: ListedProject,
  operation: string,
  params: Record<string, unknown>,
): Promise<Answer<{ status: string }>> {
  return page.evaluate<Answer<{ status: string }>>(
    `fetch("/api/cs/operation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: ${JSON.stringify(JSON.stringify({ project: project.id, operation, params, surface: "view" }))},
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
}

/** The mention messages of a request: the user-role messages that start with the block's head. */
function mentionMessages(request: FakeRequest | undefined): string[] {
  return (request?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => message.text)
    .filter((text) => text.includes("The message above points at these things of the project:"));
}

const script: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) return { text: "Mention chat" };
  const turn = turnOf(request);
  return { text: typeof turn === "string" ? `answered (${turn})` : "plain reply" };
};

test("a cs: mention in the user's message reaches the model as what its owner says about the thing, once", async () => {
  await withChat(script, async ({ llm, session, page }) => {
    const project = await createProject(page);
    const chat = visibleChat(page);

    // The user has a document and a character.
    const madeDoc = await runAsUser(page, project, "doc.create", {
      name: "Plot",
      content: "Once upon a time a fox found a lantern.",
    });
    expect(madeDoc).toMatchObject({ status: 200, body: { status: "done" } });
    const madeChar = await runAsUser(page, project, "char.create", {
      name: "Mia",
      summary: "A courier",
      prompt_tags: ["red coat", "short hair"],
      restrictions: "Never smiles",
    });
    expect(madeChar).toMatchObject({ status: 200, body: { status: "done" } });
    const state = await stateOf(page, project);
    const [doc] = Object.values(state.components.doc.items);
    const [character] = Object.values(state.components.char.items);
    if (doc === undefined || character === undefined) throw new Error("The project is not set up.");

    // A message that points at both, and at something that does not exist.
    await send(
      page,
      `cs-turn:point compare @[the plot](cs:document/${doc.id}) with @[Mia](cs:character/${character.id}) and @[gone](cs:document/nothing-here)`,
    );
    await seeText(chat, "answered (point)");
    await waitIdle(page);

    const [pointed] = agentRequests(llm, "point");
    const [block, ...more] = mentionMessages(pointed);
    expect(more).toEqual([]);
    if (block === undefined) throw new Error("The request has no mention message.");
    expect(block).toContain(`- the plot (cs:document/${doc.id}):`);
    expect(block).toContain(`document ${doc.id}: "Plot"`);
    expect(block).toContain("Once upon a time a fox found a lantern.");
    expect(block).toContain(`- Mia (cs:character/${character.id}):`);
    expect(block).toContain(`character ${character.id}: "Mia"`);
    expect(block).toContain("Prompt tags: red coat, short hair");
    expect(block).toContain("Restrictions: Never smiles");
    expect(block).toContain("cs_char_get");
    expect(block).toContain('Nothing in this project has the document "nothing-here".');

    // A later message without a mention gets no new block, and the earlier one is not repeated.
    await send(page, "cs-turn:plain and now something else");
    await seeText(chat, "answered (plain)");
    await waitIdle(page);
    expect(mentionMessages(agentRequests(llm, "plain").at(-1))).toHaveLength(1);

    expect(llm.requests.map((request) => request.state)).not.toContain("failed");
    expect(session.issues).toEqual([]);
  });
});

test("an image attached in a project's chat becomes an asset, and the model learns its ID in that turn", async () => {
  await withChat(script, async ({ llm, session, page }) => {
    const project = await createProject(page);
    const chat = visibleChat(page);

    // The message that starts the chat carries an image: the project state message lists the import.
    await attach(page, "fox.png", png(200, 80, 20));
    await send(page, "cs-turn:first what is in this picture");
    await seeText(chat, "answered (first)");
    await waitIdle(page);
    const [first] = agentRequests(llm, "first");
    const firstText = userText(first);
    // The record is the user's, made from the chat.
    expect(firstText).toContain("(user in chat): imported 1 asset");
    const fox = assetAfter(firstText, "Finished records of this conversation");

    // A later message with another image: the project update message of that turn lists it.
    await attach(page, "owl.png", png(20, 80, 200));
    await send(page, "cs-turn:second and in this one");
    await seeText(chat, "answered (second)");
    await waitIdle(page);
    const second = agentRequests(llm, "second").at(-1);
    const owl = assetAfter(userText(second), "Project updates since your last step:");
    expect(owl).not.toBe(fox);

    // Both are in the library as the user's adopted imports, brought in from the chat.
    const state = await stateOf(page, project);
    expect(state.components.asset.items[fox]).toMatchObject({
      origin: "import",
      review: "adopted",
    });
    expect(state.components.asset.items[owl]).toMatchObject({
      origin: "import",
      review: "adopted",
    });
    expect(state.assets.filter((asset) => asset.id === fox || asset.id === owl)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: fox, name: "fox.png", mime: "image/png" }),
        expect.objectContaining({ id: owl, name: "owl.png", mime: "image/png" }),
      ]),
    );
    // A message without an attachment imports nothing.
    await send(page, "cs-turn:third thanks");
    await seeText(chat, "answered (third)");
    await waitIdle(page);
    expect(Object.keys((await stateOf(page, project)).components.asset.items)).toHaveLength(2);

    expect(llm.requests.map((request) => request.state)).not.toContain("failed");
    expect(session.issues).toEqual([]);
  });
});
