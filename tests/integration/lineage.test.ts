// End-to-end lineage and change propagation across documents, characters, generation batches, and
// proposals on a real dsh instance (stage 5-2, docs/archive/PLAN_5-2.md).

import { fileURLToPath } from "node:url";
import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  GEN_RUN_TOOL,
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
  "1": { class_type: "CLIPTextEncode", inputs: { text: "a dramatic shot" } },
  "2": { class_type: "KSampler", inputs: { seed: 7, steps: 20, positive: ["1", 0] } },
  "3": { class_type: "SaveImage", inputs: { filename_prefix: "shot", images: ["2", 0] } },
};
const GRAPH_BASE64 = Buffer.from(JSON.stringify(GRAPH)).toString("base64");

interface Answer<T> {
  status: number;
  body: T;
}

interface WireRecord {
  id: string;
  operation: string | null;
  status: string;
  actor: string;
  based_on: string | null;
  supersedes: string[];
  inputs: Array<{ role: string; ref: Record<string, unknown>; resolved_asset: string | null }>;
  outputs: string[];
}

interface WireStateBody {
  components: {
    proj: {
      records: WireRecord[];
      stale: Record<string, string>;
      superseded: Record<string, string>;
    };
  };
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

/** Tool messages emitted since the prompt starting `turn`. */
function turnToolResults(request: FakeRequest): Array<{ text: string }> {
  const start = request.messages.findLastIndex(
    (message) => message.role === "user" && message.text.startsWith("cs-turn:"),
  );
  return request.messages.slice(start + 1).filter((message) => message.role === "tool");
}

async function batches(page: Page, project: ListedProject): Promise<WireRecord[]> {
  const state = await stateOf(page, project);
  return state.components.proj.records.filter((record) => record.operation === "gen.run");
}

test("propagates upstream document, character, and retake changes across the lineage graph", async () => {
  let workflow = "";
  let shotListId = "";
  let shot1Id = "";
  let hanaId = "";

  const script: FakeScript = (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Lineage chat" };
    const turn = turnOf(request);
    const results = turnToolResults(request);

    if (turn === "setup") {
      if (results.length === 0) {
        return {
          toolCalls: [
            {
              name: "cs_doc_create",
              arguments: {
                name: "Script",
                content: "Scene 1: Hana enters in the rain.",
                reason: "create script",
              },
            },
          ],
        };
      }
      if (results.length === 1) {
        return {
          toolCalls: [
            {
              name: "cs_doc_create",
              arguments: {
                name: "Shot List",
                content: "Shot 1: wide shot of Hana",
                from: ["Script"],
                reason: "derive shot list from script",
              },
            },
          ],
        };
      }
      if (results.length === 2) {
        return {
          toolCalls: [
            {
              name: GEN_RUN_TOOL,
              arguments: {
                workflow,
                characters: ["Hana"],
                source_docs: ["Shot List"],
                label: "Shot 1",
                reason: "generate shot 1",
              },
            },
          ],
        };
      }
      return { text: "setup complete" };
    }

    if (turn === "update-script") {
      if (results.length === 0) {
        return {
          toolCalls: [
            {
              name: "cs_doc_update",
              arguments: {
                doc: "Script",
                content: "Scene 1: Hana waits inside a neon diner.",
                reason: "update script",
              },
            },
          ],
        };
      }
      if (results.length === 1) {
        return {
          toolCalls: [
            {
              name: "cs_doc_list",
              arguments: { stale: true, reason: "check stale documents" },
            },
            {
              name: "cs_gen_list",
              arguments: { stale: true, reason: "check stale generations" },
            },
          ],
        };
      }
      return { text: "script updated and stale checked" };
    }

    if (turn === "accept-stale") {
      if (results.length === 0) {
        return {
          toolCalls: [
            {
              name: "cs_proj_stale_accept",
              arguments: { record: shotListId, reason: "accept shot list as-is" },
            },
          ],
        };
      }
      return { text: "stale accepted" };
    }

    if (turn === "retake-shot1") {
      if (results.length === 0) {
        return {
          toolCalls: [
            {
              name: GEN_RUN_TOOL,
              arguments: {
                workflow,
                characters: ["Hana"],
                source_docs: ["Shot List"],
                retake_of: shot1Id,
                replace: true,
                label: "Shot 1 v2",
                reason: "retake shot 1 after Hana update",
              },
            },
          ],
        };
      }
      return { text: "retake queued" };
    }

    return { text: "plain reply" };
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

      const staged = await postBytes<{ asset: string }>(
        page,
        `/api/cs/asset/stage?project=${project.id}&name=shot.json&mime=${encodeURIComponent("application/json")}`,
        GRAPH_BASE64,
      );
      const createdWf = await postJson<{ id: string }>(page, "/api/cs/operation", {
        project: project.id,
        operation: "workflow.create",
        params: {},
        inputs: [{ role: "file", ref: staged.body.asset }],
        surface: "view",
      });
      expect(createdWf.status).toBe(200);
      workflow = createdWf.body.id;

      const allowGen = await postJson<{ id: string }>(page, "/api/cs/operation", {
        project: project.id,
        operation: "gen.settings",
        params: { agent_run: true },
        surface: "view",
      });
      expect(allowGen.status).toBe(200);

      const madeChar = await postJson<{ id: string }>(page, "/api/cs/operation", {
        project: project.id,
        operation: "char.create",
        params: { name: "Hana", summary: "Protagonist" },
        surface: "view",
      });
      expect(madeChar.status).toBe(200);
      hanaId = madeChar.body.id;

      // Turn 1: Script -> Shot List -> Shot 1.
      await send(page, "cs-turn:setup build script, shot list, and shot 1");
      await seeText(chat, "setup complete");
      await waitIdle(page);
      await expect
        .poll(async () => (await batches(page, project)).map((record) => record.status), {
          timeout: TURN_TIMEOUT_MS,
        })
        .toEqual(["done"]);

      const stateAfterSetup = await stateOf(page, project);
      const docCreates = stateAfterSetup.components.proj.records.filter(
        (record) => record.operation === "doc.create",
      );
      expect(docCreates).toHaveLength(2);
      const shotListRec = docCreates[1];
      if (shotListRec === undefined) throw new Error("Shot List record missing");
      shotListId = shotListRec.id;

      const shot1 = (await batches(page, project))[0];
      if (shot1 === undefined) throw new Error("Shot 1 batch missing");
      shot1Id = shot1.id;
      expect(shot1.inputs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: "reference",
            ref: { workflow, version: 1 },
          }),
          expect.objectContaining({
            role: "reference",
            ref: { character: hanaId, version: 1 },
            resolved_asset: null,
          }),
          expect.objectContaining({
            role: "reference",
            ref: { document: shotListId, version: 1 },
          }),
        ]),
      );

      // Downstream consumer referencing Shot 1 output `shot1#0`.
      const consumerRes = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: project.id,
        operation: "gen.run",
        params: { workflow, label: "Shot 2" },
        inputs: [{ role: "reference", ref: `${shot1Id}#0` }],
        surface: "view",
      });
      expect(consumerRes.status).toBe(200);
      const shot2Id = consumerRes.body.id;
      await expect
        .poll(async () => (await batches(page, project)).map((record) => record.status), {
          timeout: TURN_TIMEOUT_MS,
        })
        .toEqual(["done", "done"]);

      // Turn 2: Update Script -> Shot List, Shot 1, and Shot 2 turn transitively stale.
      await send(page, "cs-turn:update-script revise the script and check stale");
      await seeText(chat, "script updated and stale checked");
      await waitIdle(page);

      const staleState = await stateOf(page, project);
      const scriptUpdate = staleState.components.proj.records.find(
        (record) => record.operation === "doc.update",
      );
      if (scriptUpdate === undefined) throw new Error("doc.update record missing");
      expect(staleState.components.proj.stale[shotListId]).toBe(scriptUpdate.id);
      expect(staleState.components.proj.stale[shot1Id]).toBe(scriptUpdate.id);
      expect(staleState.components.proj.stale[shot2Id]).toBe(scriptUpdate.id);

      const lastReq = agentRequests(llm, "update-script").at(-1);
      const toolTexts = lastReq === undefined ? [] : turnToolResults(lastReq).map((t) => t.text);
      expect(toolTexts.some((text) => text.includes(shotListId))).toBe(true);
      expect(toolTexts.some((text) => text.includes(shot1Id))).toBe(true);

      // Turn 3: Accept Shot List stale -> clears Shot List and downstream Shot 1 + Shot 2.
      await send(page, "cs-turn:accept-stale accept shot list");
      await seeText(chat, "stale accepted");
      await waitIdle(page);
      const clearedState = await stateOf(page, project);
      expect(clearedState.components.proj.stale).toEqual({});

      // User updates Hana -> Shot 1 (and Shot 2) turn stale again.
      const charUpdate = await postJson<{ id: string }>(page, "/api/cs/operation", {
        project: project.id,
        operation: "char.update",
        params: { character: hanaId, changes: { appearance: "scar on cheek" } },
        surface: "view",
      });
      expect(charUpdate.status).toBe(200);
      const afterCharUpdate = await stateOf(page, project);
      expect(afterCharUpdate.components.proj.stale[shot1Id]).toBe(charUpdate.body.id);
      expect(afterCharUpdate.components.proj.stale[shot2Id]).toBe(charUpdate.body.id);

      // Turn 4: Retake Shot 1 with replace: true -> based_on + supersedes, Shot 2 stale by retake.
      await send(page, "cs-turn:retake-shot1 retake shot 1 replacing the earlier batch");
      await seeText(chat, "retake queued");
      await waitIdle(page);
      await expect
        .poll(async () => (await batches(page, project)).map((record) => record.status), {
          timeout: TURN_TIMEOUT_MS,
        })
        .toEqual(["done", "done", "done"]);

      const finalState = await stateOf(page, project);
      const shot1v2 = finalState.components.proj.records.find(
        (record) =>
          record.operation === "gen.run" && record.id !== shot1Id && record.id !== shot2Id,
      );
      if (shot1v2 === undefined) throw new Error("Shot 1 v2 missing");
      expect(shot1v2.based_on).toBe(shot1Id);
      expect(shot1v2.supersedes).toEqual([shot1Id]);
      expect(finalState.components.proj.superseded[shot1Id]).toBe(shot1v2.id);
      expect(finalState.components.proj.stale[shot1v2.id]).toBeUndefined();
      expect(finalState.components.proj.stale[shot2Id]).toBe(shot1v2.id);
      expect(shot1v2.inputs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ role: "reference", ref: { workflow, version: 1 } }),
          expect.objectContaining({ role: "reference", ref: { character: hanaId, version: 2 } }),
          expect.objectContaining({
            role: "reference",
            ref: { document: shotListId, version: 1 },
          }),
        ]),
      );

      // Replacing the selected workflow with a variant marks shot1v2 stale.
      const variantRes = await postJson<{ id: string }>(page, "/api/cs/operation", {
        project: project.id,
        operation: "workflow.save_variant",
        params: {
          workflow,
          name: "Neon Variant",
          ops: [{ op: "set", node: "1", input: "text", value: "a neon rain shot" }],
          replace: true,
        },
        surface: "view",
      });
      expect(variantRes.status).toBe(200);
      const afterWorkflowReplace = await stateOf(page, project);
      expect(afterWorkflowReplace.components.proj.stale[shot1v2.id]).toBe(variantRes.body.id);

      expect(llm.requests.map((request) => request.state)).not.toContain("failed");
      expect(session.issues).toEqual([]);
    },
    { patches: [providerPatch] },
  );
});
