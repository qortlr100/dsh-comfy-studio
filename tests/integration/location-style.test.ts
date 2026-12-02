// Location (@cs/location) and visual style (@cs/style) feature components on a real dsh (stage 5-3):
// agent tool exposure (including propose-only delete), proposals and partial-conflict skipping,
// adopted-only reference guard for agents, chat mentions, export folders, cross-project copy,
// and gen.run lineage + stale propagation.

import { fileURLToPath } from "node:url";
import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  LOC_TOOLS,
  STYLE_TOOLS,
  TURN_TIMEOUT_MS,
  agentRequests,
  createProject,
  isTitleRequest,
  patchFile,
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

const PROVIDER_PATH = fileURLToPath(new URL("./fixtures/catalog-provider.ts", import.meta.url));

const GRAPH = {
  "1": { class_type: "CLIPTextEncode", inputs: { text: "rainy harbor at midnight" } },
  "2": { class_type: "KSampler", inputs: { seed: 7, steps: 20, positive: ["1", 0] } },
  "3": { class_type: "SaveImage", inputs: { filename_prefix: "shot", images: ["2", 0] } },
};
const GRAPH_BASE64 = Buffer.from(JSON.stringify(GRAPH)).toString("base64");

interface Answer<T> {
  status: number;
  body: T;
}

interface WireItem {
  id: string;
  name: string;
  summary: string;
  references: Array<{ asset: string; role: string; note: string }>;
  copied_from?: { project: string; location?: string; style?: string };
}

interface WireLocation extends WireItem {
  lighting: string;
}

interface WireStyle extends WireItem {
  color_palette: string;
}

interface WireProposal {
  id: string;
  operation: string;
  status: string;
  params: Record<string, unknown>;
}

interface WireRecord {
  id: string;
  operation: string | null;
  status: string;
  inputs: Array<{ role: string; ref: Record<string, unknown>; resolved_asset: string | null }>;
  outputs: string[];
}

interface WireStateBody {
  components: {
    proj: {
      records: WireRecord[];
      proposals: Record<string, WireProposal>;
      stale: Record<string, string>;
    };
    asset: { items: Record<string, { review: string }> };
    loc: { items: Record<string, WireLocation>; roles: Array<{ key: string; label: string }> };
    style: { items: Record<string, WireStyle>; roles: Array<{ key: string; label: string }> };
  };
  assets: Array<{ id: string; name: string }>;
}

interface DecideBody {
  proposal: { status: string };
  record: { status: string; actor: string; report?: Record<string, unknown> } | null;
}

interface Download {
  status: number;
  base64: string;
}

function stateOf(page: Page, projectId: string): Promise<WireStateBody> {
  return page.evaluate<WireStateBody>(
    `fetch("/api/cs/state?project=${projectId}").then((response) => response.json())`,
  );
}

function postBytes<T>(page: Page, path: string, bytes: Buffer): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}, {
      method: "POST",
      body: Uint8Array.from(atob(${JSON.stringify(bytes.toString("base64"))}), (c) => c.charCodeAt(0)),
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

function downloadZip(page: Page, path: string): Promise<Download> {
  return page.evaluate<Download>(
    `fetch(${JSON.stringify(path)}, { cache: "no-store" }).then(async (response) => {
      const bytes = new Uint8Array(await response.arrayBuffer());
      let binary = "";
      for (let at = 0; at < bytes.length; at += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      }
      return { status: response.status, base64: btoa(binary) };
    })`,
  );
}

function readZip(bytes: Buffer): Array<{ name: string; data: Buffer }> {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("The download is not a ZIP archive.");
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const entries: Array<{ name: string; data: Buffer }> = [];
  for (let index = 0; index < count; index += 1) {
    const size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const dataAt = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    entries.push({ name, data: bytes.subarray(dataAt, dataAt + size) });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function turnToolResults(request: FakeRequest): Array<{ text: string }> {
  const start = request.messages.findLastIndex(
    (message) => message.role === "user" && message.text.startsWith("cs-turn:"),
  );
  return request.messages.slice(start + 1).filter((message) => message.role === "tool");
}

function mentionMessages(request: FakeRequest | undefined): string[] {
  return (request?.messages ?? [])
    .filter(
      (message) =>
        message.role === "user" &&
        message.text.includes("The message above points at these things of the project:"),
    )
    .map((message) => message.text);
}

async function pendingProposals(page: Page, project: ListedProject): Promise<WireProposal[]> {
  const state = await stateOf(page, project.id);
  return Object.values(state.components.proj.proposals).filter(
    (proposal) => proposal.status === "pending",
  );
}

test("locations and styles support agent proposals, adopted refs, mentions, export, copy, and generation stale", async () => {
  let pendingImage = "";
  let adoptedImage = "";

  const script: FakeScript = (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Location and style" };
    const turn = turnOf(request);
    const results = turnToolResults(request);
    if (turn === "create") {
      if (results.length === 0) {
        return {
          toolCalls: [
            {
              name: "cs_loc_create",
              arguments: {
                name: "Harbor Pier",
                summary: "Wet stone pier",
                lighting: "Foggy sodium lamps",
                prompt_tags: ["rainy pier", "sodium light"],
                reason: "create scene location",
              },
            },
            {
              name: "cs_style_create",
              arguments: {
                name: "Neo-Noir",
                summary: "High contrast night film",
                visual_style: "35mm anamorphic cinema",
                color_palette: "Cyan and warm amber",
                prompt_tags: ["35mm film", "neo-noir"],
                reason: "create visual style",
              },
            },
          ],
        };
      }
      return { text: `done (${turn})` };
    }
    if (turn === "update") {
      if (results.length === 0) {
        return {
          toolCalls: [
            {
              name: "cs_loc_update",
              arguments: {
                location: "harbor pier",
                changes: { summary: "Agent loc summary", lighting: "Moonlit waves" },
                reason: "refine location lighting",
              },
            },
            {
              name: "cs_style_update",
              arguments: {
                style: "neo-noir",
                changes: { summary: "Agent style summary", color_palette: "Silver & crimson" },
                reason: "shift palette",
              },
            },
          ],
        };
      }
      return { text: `done (${turn})` };
    }
    if (turn === "ref-pending") {
      if (results.length === 0) {
        return {
          toolCalls: [
            {
              name: "cs_loc_add_references",
              arguments: {
                role: "wide",
                note: "unadopted check",
                inputs: { image: [pendingImage] },
                reason: "try unadopted ref on location",
              },
            },
            {
              name: "cs_style_add_references",
              arguments: {
                role: "palette",
                note: "unadopted check",
                inputs: { image: [pendingImage] },
                reason: "try unadopted ref on style",
              },
            },
          ],
        };
      }
      return { text: `done (${turn})` };
    }
    if (turn === "ref-adopted") {
      if (results.length === 0) {
        return {
          toolCalls: [
            {
              name: "cs_loc_add_references",
              arguments: {
                role: "전경·와이드",
                note: "pier frame",
                inputs: { image: [adoptedImage] },
                reason: "attach adopted ref to location",
              },
            },
            {
              name: "cs_style_add_references",
              arguments: {
                role: "색감",
                note: "noir palette",
                inputs: { image: [adoptedImage] },
                reason: "attach adopted ref to style",
              },
            },
          ],
        };
      }
      return { text: `done (${turn})` };
    }
    if (turn === "delete") {
      if (results.length === 0) {
        return {
          toolCalls: [
            {
              name: "cs_loc_delete",
              arguments: { location: "Harbor Pier", reason: "retire old set" },
            },
            {
              name: "cs_style_delete",
              arguments: { style: "Neo-Noir", reason: "retire old look" },
            },
          ],
        };
      }
      return { text: `done (${turn})` };
    }
    return { text: `done (${turn ?? "plain"})` };
  };

  const providerPatch = patchFile(
    [{ insert: [{ id: "cs-test-catalog-provider", name: PROVIDER_PATH }] }],
    "provider.patch.yml",
  );

  await withChat(
    script,
    async ({ llm, session, page }) => {
      const project = await createProject(page);
      const chat = visibleChat(page);
      const decide = (proposal: string): Promise<Answer<DecideBody>> =>
        postJson<DecideBody>(page, "/api/cs/proposal/decide", {
          project: project.id,
          proposal,
          decision: "accept",
          surface: "view",
        });

      const initialState = await stateOf(page, project.id);
      expect(initialState.components.loc.roles.map((r) => r.key)).toEqual([
        "wide",
        "interior",
        "detail",
        "time-variant",
      ]);
      expect(initialState.components.style.roles.map((r) => r.key)).toEqual([
        "look",
        "palette",
        "lighting",
        "texture",
      ]);

      // 1. Agent proposes cs_loc_create and cs_style_create; tools expose LOC_TOOLS + STYLE_TOOLS (including delete).
      await send(page, "cs-turn:create create Harbor Pier and Neo-Noir");
      await seeText(chat, "done (create)");
      await waitIdle(page);

      const offered = agentRequests(llm, "create").at(-1);
      if (offered === undefined) throw new Error("Missing agent request.");
      expect(offered.tools).toEqual(expect.arrayContaining([...LOC_TOOLS, ...STYLE_TOOLS]));
      for (const hidden of [
        "cs_loc_copy",
        "cs_loc_set_roles",
        "cs_loc_set_reference",
        "cs_style_copy",
        "cs_style_set_roles",
        "cs_style_set_reference",
      ]) {
        expect(offered.tools).not.toContain(hidden);
      }

      const createProposals = await pendingProposals(page, project);
      expect(createProposals.map((p) => p.operation).toSorted()).toEqual([
        "loc.create",
        "style.create",
      ]);
      for (const proposal of createProposals) {
        expect((await decide(proposal.id)).body.proposal.status).toBe("accepted");
      }

      const afterCreate = await stateOf(page, project.id);
      const loc = Object.values(afterCreate.components.loc.items)[0];
      const style = Object.values(afterCreate.components.style.items)[0];
      if (loc === undefined || style === undefined) {
        throw new Error("Expected created location and style.");
      }

      // 2. Partial conflict skipping on concurrent user + agent update proposals.
      await send(page, "cs-turn:update refine both");
      await seeText(chat, "done (update)");
      await waitIdle(page);
      const updateProposals = await pendingProposals(page, project);
      expect(updateProposals.map((p) => p.operation).toSorted()).toEqual([
        "loc.update",
        "style.update",
      ]);

      expect(
        (
          await postJson(page, "/api/cs/operation", {
            project: project.id,
            operation: "loc.update",
            params: { location: loc.id, changes: { summary: "User loc summary" } },
            surface: "view",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await postJson(page, "/api/cs/operation", {
            project: project.id,
            operation: "style.update",
            params: { style: style.id, changes: { summary: "User style summary" } },
            surface: "view",
          })
        ).status,
      ).toBe(200);

      for (const proposal of updateProposals) {
        const res = await decide(proposal.id);
        expect(res.body.proposal.status).toBe("accepted");
        expect(res.body.record?.report?.["skipped"]).toEqual(["summary"]);
      }
      const afterUpdate = await stateOf(page, project.id);
      expect(afterUpdate.components.loc.items[loc.id]).toMatchObject({
        summary: "User loc summary",
        lighting: "Moonlit waves",
      });
      expect(afterUpdate.components.style.items[style.id]).toMatchObject({
        summary: "User style summary",
        color_palette: "Silver & crimson",
      });

      // 3. gen.run with locations/styles records lineage and yields a pending output asset.
      // Agent cannot add a pending output as a reference, and succeeds after user adoption.
      const staged = await postBytes<{ asset: string }>(
        page,
        `/api/cs/asset/stage?project=${project.id}&name=shot.json&mime=${encodeURIComponent("application/json")}`,
        Buffer.from(GRAPH_BASE64, "base64"),
      );
      const workflowRes = await postJson<{ id: string }>(page, "/api/cs/operation", {
        project: project.id,
        operation: "workflow.create",
        params: {},
        inputs: [{ role: "file", ref: staged.body.asset }],
        surface: "view",
      });
      expect(workflowRes.status).toBe(200);
      const genRes = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: project.id,
        operation: "gen.run",
        params: {
          workflow: workflowRes.body.id,
          locations: ["harbor pier"],
          styles: ["neo-noir"],
          label: "Scene 1",
        },
        surface: "view",
      });
      expect(genRes.status).toBe(200);
      const batchId = genRes.body.id;
      await expect
        .poll(
          async () =>
            (await stateOf(page, project.id)).components.proj.records.find((r) => r.id === batchId)
              ?.status,
          { timeout: TURN_TIMEOUT_MS },
        )
        .toBe("done");

      const afterGen = await stateOf(page, project.id);
      const genRecord = afterGen.components.proj.records.find((r) => r.id === batchId);
      const outputAsset = genRecord?.outputs[0];
      if (outputAsset === undefined) throw new Error("Missing gen.run output asset.");
      const outputFile = afterGen.assets.find((asset) => asset.id === outputAsset);
      if (outputFile === undefined) throw new Error("Missing output file entry.");
      expect(afterGen.components.asset.items[outputAsset]?.review).toBe("pending");
      expect(genRecord?.inputs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: "reference",
            ref: { location: loc.id, version: 3 },
            resolved_asset: null,
          }),
          expect.objectContaining({
            role: "reference",
            ref: { style: style.id, version: 3 },
            resolved_asset: null,
          }),
        ]),
      );
      pendingImage = outputAsset;
      adoptedImage = outputAsset;

      await send(page, "cs-turn:ref-pending try pending ref");
      await seeText(chat, "done (ref-pending)");
      await waitIdle(page);
      const refPendingReq = agentRequests(llm, "ref-pending").at(-1);
      if (refPendingReq === undefined) throw new Error("Missing ref-pending request.");
      const pendingResults = turnToolResults(refPendingReq);
      expect(pendingResults).toHaveLength(2);
      for (const toolResult of pendingResults) {
        expect(toolResult.text).toContain("Only adopted assets");
      }

      expect(
        (
          await postJson(page, "/api/cs/operation", {
            project: project.id,
            operation: "asset.review",
            params: { review: "adopted" },
            inputs: [{ role: "asset", ref: adoptedImage }],
            surface: "view",
          })
        ).status,
      ).toBe(200);

      await send(page, "cs-turn:ref-adopted add adopted refs");
      await seeText(chat, "done (ref-adopted)");
      await waitIdle(page);
      const afterRefs = await stateOf(page, project.id);
      expect(afterRefs.components.loc.items[loc.id]?.references).toEqual([
        { asset: adoptedImage, role: "wide", note: "pier frame" },
      ]);
      expect(afterRefs.components.style.items[style.id]?.references).toEqual([
        { asset: adoptedImage, role: "palette", note: "noir palette" },
      ]);
      expect(afterRefs.components.proj.stale[batchId]).toBeTruthy();

      // 4. Chat mentions cs:location/<id> and cs:style/<id> reach the LLM.
      await send(
        page,
        `cs-turn:mention shoot at @[Harbor](cs:location/${loc.id}) in @[Noir](cs:style/${style.id})`,
      );
      await seeText(chat, "done (mention)");
      await waitIdle(page);
      const [mentionBlock] = mentionMessages(agentRequests(llm, "mention").at(-1));
      expect(mentionBlock).toContain(`location ${loc.id}: "Harbor Pier"`);
      expect(mentionBlock).toContain("Prompt tags: rainy pier, sodium light");
      expect(mentionBlock).toContain("cs_loc_get");
      expect(mentionBlock).toContain(`style ${style.id}: "Neo-Noir"`);
      expect(mentionBlock).toContain("Visual style: 35mm anamorphic cinema");
      expect(mentionBlock).toContain("cs_style_get");

      // 5. Export includes locations/ and styles/ folders.
      const exported = await downloadZip(page, `/api/cs/export?project=${project.id}`);
      expect(exported.status).toBe(200);
      const zipEntries = readZip(Buffer.from(exported.base64, "base64"));
      const entryNames = zipEntries.map((entry) => entry.name);
      expect(entryNames).toContain("locations/Harbor Pier/profile.md");
      expect(entryNames).toContain(`locations/Harbor Pier/wide/${outputFile.name}`);
      expect(entryNames).toContain("styles/Neo-Noir/profile.md");
      expect(entryNames).toContain(`styles/Neo-Noir/palette/${outputFile.name}`);

      // 6. Cross-project loc.copy and style.copy.
      const otherId = await page.evaluate<string>(
        `fetch("/api/cs/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "Second Episode" }),
        }).then((response) => response.json()).then((item) => item.id)`,
      );
      expect(
        (
          await postJson(page, "/api/cs/operation", {
            project: otherId,
            operation: "loc.copy",
            params: { from_project: project.id, location: loc.id },
            surface: "view",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await postJson(page, "/api/cs/operation", {
            project: otherId,
            operation: "style.copy",
            params: { from_project: project.id, style: style.id },
            surface: "view",
          })
        ).status,
      ).toBe(200);
      const otherState = await stateOf(page, otherId);
      expect(Object.values(otherState.components.loc.items)[0]).toMatchObject({
        name: "Harbor Pier",
        copied_from: { project: project.id, location: loc.id },
      });
      expect(Object.values(otherState.components.style.items)[0]).toMatchObject({
        name: "Neo-Noir",
        copied_from: { project: project.id, style: style.id },
      });

      // 7. Deletion proposals turn a downstream generation batch stale once accepted.
      const batch2Res = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: project.id,
        operation: "gen.run",
        params: {
          workflow: workflowRes.body.id,
          locations: [loc.id],
          styles: [style.id],
          label: "Scene 2",
        },
        surface: "view",
      });
      expect(batch2Res.status).toBe(200);
      const batch2Id = batch2Res.body.id;
      await expect
        .poll(
          async () =>
            (await stateOf(page, project.id)).components.proj.records.find((r) => r.id === batch2Id)
              ?.status,
          { timeout: TURN_TIMEOUT_MS },
        )
        .toBe("done");

      await send(page, "cs-turn:delete retire set and look");
      await seeText(chat, "done (delete)");
      await waitIdle(page);
      const deleteProposals = await pendingProposals(page, project);
      expect(deleteProposals.map((p) => p.operation).toSorted()).toEqual([
        "loc.delete",
        "style.delete",
      ]);
      for (const proposal of deleteProposals) {
        expect((await decide(proposal.id)).body.proposal.status).toBe("accepted");
      }

      const finalState = await stateOf(page, project.id);
      expect(finalState.components.loc.items[loc.id]).toBeUndefined();
      expect(finalState.components.style.items[style.id]).toBeUndefined();
      expect(finalState.components.proj.stale[batch2Id]).toBeTruthy();

      expect(llm.requests.map((r) => r.state)).not.toContain("failed");
      expect(session.issues).toEqual([]);
    },
    { patches: [providerPatch] },
  );
});
