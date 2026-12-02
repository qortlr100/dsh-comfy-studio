// Cross-episode shared library (@cs/library) and project sync/import on a real dsh (stage 5-4):
// owner-only auth (401 unauthenticated), publish/list/item/rename/delete and content-addressed blob
// storage & cleanup, agent cs_library_list + proposal card acceptance in EP02, self-contained
// asset copies, gen.run lineage + sync_shared stale propagation, and undo/redo reversal.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { LIBRARY_ROUTES } from "@cs/library/types";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import {
  CHAR_TOOLS,
  LIBRARY_TOOLS,
  LOC_TOOLS,
  STEP_TIMEOUT_MS,
  STYLE_TOOLS,
  TURN_TIMEOUT_MS,
  WORKFLOW_TOOLS,
  agentRequests,
  createProject,
  isTitleRequest,
  patchFile,
  removeTempFiles,
  seeText,
  send,
  solidPng,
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

interface WireSharedItemInfo {
  id: string;
  kind: "workflow" | "character" | "location" | "style";
  name: string;
  summary: string;
  rev: number;
  blob_count: number;
  origin?: { project: string; item: string };
}

interface WireSharedItem extends WireSharedItemInfo {
  payload: Record<string, unknown>;
  blobs: Record<string, { sha256: string; mime: string; name: string; size_bytes: number }>;
}

interface WireWorkflow {
  id: string;
  name: string;
  description: string;
  graph: string;
  shared_id?: string;
  shared_rev?: number;
}

interface WireEntity {
  id: string;
  name: string;
  summary: string;
  appearance?: string;
  portrait: string | null;
  references: Array<{ asset: string; role: string; note: string }>;
  shared_id?: string;
  shared_rev?: number;
}

interface WireLocation extends WireEntity {
  lighting: string;
}

interface WireStyle extends WireEntity {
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
  outputs: string[];
  report?: Record<string, unknown>;
}

interface WireStateBody {
  components: {
    proj: {
      records: WireRecord[];
      proposals: Record<string, WireProposal>;
      stale: Record<string, string>;
    };
    workflow: { items: Record<string, WireWorkflow> };
    char: { items: Record<string, WireEntity>; roles: Array<{ key: string; label: string }> };
    loc: { items: Record<string, WireLocation> };
    style: { items: Record<string, WireStyle> };
  };
}

function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function stateOf(page: Page, projectId: string): Promise<WireStateBody> {
  return page.evaluate<WireStateBody>(
    `fetch("/api/cs/state?project=${projectId}", { cache: "no-store" }).then((response) => response.json())`,
  );
}

function getJson<T>(page: Page, path: string): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}, { cache: "no-store" }).then(async (response) => ({
      status: response.status,
      body: await response.json(),
    }))`,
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

function postBytes<T>(page: Page, path: string, bytes: Buffer): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}, {
      method: "POST",
      body: Uint8Array.from(atob(${JSON.stringify(bytes.toString("base64"))}), (c) => c.charCodeAt(0)),
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
}

async function stageAsset(
  page: Page,
  projectId: string,
  name: string,
  mime: string,
  bytes: Buffer,
): Promise<string> {
  const res = await postBytes<{ asset: string }>(
    page,
    `/api/cs/asset/stage?project=${projectId}&name=${encodeURIComponent(name)}&mime=${encodeURIComponent(mime)}`,
    bytes,
  );
  expect(res.status).toBe(200);
  return res.body.asset;
}

async function pendingProposals(page: Page, projectId: string): Promise<WireProposal[]> {
  const state = await stateOf(page, projectId);
  return Object.values(state.components.proj.proposals).filter(
    (proposal) => proposal.status === "pending",
  );
}

function turnToolResults(request: FakeRequest): Array<{ text: string }> {
  const start = request.messages.findLastIndex(
    (message) => message.role === "user" && /^cs-turn:/m.test(message.text),
  );
  return request.messages.slice(start + 1).filter((message) => message.role === "tool");
}

test("shared library lifecycle: auth, publish, agent import card, sync stale propagation, and undo/redo", async () => {
  let sharedCharId = "";
  let ep02CharId = "";

  const script: FakeScript = (request): FakeReply => {
    if (isTitleRequest(request)) return { text: "Shared Library Episode" };
    const turn = turnOf(request);
    const results = turnToolResults(request);
    if (turn === "import") {
      if (results.length === 0) {
        return { toolCalls: [{ name: "cs_library_list", arguments: { kind: "character" } }] };
      }
      if (results.length === 1) {
        return {
          toolCalls: [
            {
              name: "cs_char_import_shared",
              arguments: { shared_id: sharedCharId, reason: "bring heroine Sora into EP02" },
            },
          ],
        };
      }
      return { text: "done (import)" };
    }
    if (turn === "sync") {
      if (results.length === 0) {
        return {
          toolCalls: [
            {
              name: "cs_char_sync_shared",
              arguments: { character: ep02CharId, reason: "sync updated Sora from EP01" },
            },
          ],
        };
      }
      return { text: "done (sync)" };
    }
    return { text: `done (${turn ?? "plain"})` };
  };

  const providerPatch = patchFile(
    [{ insert: [{ id: "cs-test-catalog-provider", name: PROVIDER_PATH }] }],
    "provider.patch.yml",
  );

  await withChat(
    script,
    async ({ dsh, llm, session, page }) => {
      // 1. Owner-only authentication on /api/cs/library/*.
      const unauthOrigin = new URL(dsh.url).origin;
      const unauth = await fetch(`${unauthOrigin}${LIBRARY_ROUTES.list}`);
      expect(unauth.status).toBe(401);

      // 2. Active EP02 project in UI + EP01 source project created via HTTP API.
      const ep02 = await createProject(page);
      const chat = visibleChat(page);
      const ep01Answer = await postJson<ListedProject>(page, "/api/cs/projects", { title: "EP01" });
      expect(ep01Answer.status).toBe(200);
      const ep01 = ep01Answer.body;

      // 3. Populate EP01 with a workflow, character (portrait + custom-role ref), location, and style.
      const graphBytes = Buffer.from(GRAPH_BASE64, "base64");
      const graphAsset = await stageAsset(
        page,
        ep01.id,
        "hero.json",
        "application/json",
        graphBytes,
      );
      const wfCreate = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: ep01.id,
        operation: "workflow.create",
        params: { name: "Hero Shot", description: "Harbor night template" },
        inputs: [{ role: "file", ref: graphAsset }],
        surface: "view",
      });
      expect(wfCreate.status).toBe(200);
      const ep01WfId = wfCreate.body.id;

      const charPortraitBytes = solidPng(8, 8, [220, 40, 40]);
      const charRefBytes = solidPng(8, 8, [240, 120, 40]);
      const locPortraitBytes = solidPng(8, 8, [40, 160, 220]);
      const stylePortraitBytes = solidPng(8, 8, [180, 60, 220]);
      const charPortrait = await stageAsset(
        page,
        ep01.id,
        "sora.png",
        "image/png",
        charPortraitBytes,
      );
      const charRef = await stageAsset(page, ep01.id, "sora-coat.png", "image/png", charRefBytes);
      const locPortrait = await stageAsset(
        page,
        ep01.id,
        "pier.png",
        "image/png",
        locPortraitBytes,
      );
      const stylePortrait = await stageAsset(
        page,
        ep01.id,
        "noir.png",
        "image/png",
        stylePortraitBytes,
      );

      const charCreate = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: ep01.id,
        operation: "char.create",
        params: {
          name: "Sora",
          summary: "Time courier",
          prompt_tags: ["silver hair"],
        },
        inputs: [{ role: "portrait", ref: charPortrait }],
        surface: "view",
      });
      expect(charCreate.status).toBe(200);
      const ep01CharId = charCreate.body.id;

      const charAddRef = await postJson(page, "/api/cs/operation", {
        project: ep01.id,
        operation: "char.add_references",
        params: { character: ep01CharId, role: "Armor Ref", note: "coat collar" },
        inputs: [{ role: "image", ref: charRef }],
        surface: "view",
      });
      expect(charAddRef.status).toBe(200);

      const locCreate = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: ep01.id,
        operation: "loc.create",
        params: {
          name: "Harbor Pier",
          summary: "Rainy midnight pier",
          lighting: "Sodium streetlamps",
          prompt_tags: ["wet concrete"],
        },
        inputs: [{ role: "portrait", ref: locPortrait }],
        surface: "view",
      });
      expect(locCreate.status).toBe(200);
      const ep01LocId = locCreate.body.id;

      const styleCreate = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: ep01.id,
        operation: "style.create",
        params: {
          name: "Neo-Noir",
          summary: "35mm anamorphic cinema",
          color_palette: "Crimson & teal",
          prompt_tags: ["anamorphic lens"],
        },
        inputs: [{ role: "portrait", ref: stylePortrait }],
        surface: "view",
      });
      expect(styleCreate.status).toBe(200);
      const ep01StyleId = styleCreate.body.id;

      // 4. Publish all four items from EP01 and verify global storage + blobs on disk.
      const pubWf = await postJson<{ item: WireSharedItem }>(page, LIBRARY_ROUTES.publish, {
        kind: "workflow",
        project: ep01.id,
        item: ep01WfId,
      });
      const pubChar = await postJson<{ item: WireSharedItem }>(page, LIBRARY_ROUTES.publish, {
        kind: "character",
        project: ep01.id,
        item: ep01CharId,
      });
      const pubLoc = await postJson<{ item: WireSharedItem }>(page, LIBRARY_ROUTES.publish, {
        kind: "location",
        project: ep01.id,
        item: ep01LocId,
      });
      const pubStyle = await postJson<{ item: WireSharedItem }>(page, LIBRARY_ROUTES.publish, {
        kind: "style",
        project: ep01.id,
        item: ep01StyleId,
      });
      expect(pubWf.status).toBe(200);
      expect(pubChar.status).toBe(200);
      expect(pubLoc.status).toBe(200);
      expect(pubStyle.status).toBe(200);

      const sharedWf = pubWf.body.item;
      const sharedChar = pubChar.body.item;
      const sharedLoc = pubLoc.body.item;
      const sharedStyle = pubStyle.body.item;
      sharedCharId = sharedChar.id;

      for (const item of [sharedWf, sharedChar, sharedLoc, sharedStyle]) {
        expect(item.id).toMatch(/^lib-[a-z0-9]{10}$/);
        expect(item.rev).toBe(1);
        expect(
          existsSync(join(dsh.home.dshHome, "storages", "cs_library", "items", `${item.id}.json`)),
        ).toBe(true);
        for (const sha of Object.keys(item.blobs)) {
          expect(existsSync(join(dsh.home.dshHome, "cs-library-blobs", sha))).toBe(true);
        }
      }

      const listAll = await getJson<{ items: WireSharedItemInfo[] }>(page, LIBRARY_ROUTES.list);
      expect(listAll.status).toBe(200);
      expect(listAll.body.items).toHaveLength(4);
      const listFiltered = await getJson<{ items: WireSharedItemInfo[] }>(
        page,
        `${LIBRARY_ROUTES.list}?kind=workflow&query=Hero`,
      );
      expect(listFiltered.status).toBe(200);
      expect(listFiltered.body.items.map((item) => item.id)).toEqual([sharedWf.id]);
      const charDetail = await getJson<{ item: WireSharedItem }>(
        page,
        `${LIBRARY_ROUTES.item}?id=${sharedChar.id}`,
      );
      expect(charDetail.status).toBe(200);
      expect(Object.keys(charDetail.body.item.blobs).length).toBe(2);

      // 5. In EP02 chat, agent uses cs_library_list and proposes cs_char_import_shared;
      //    user accepts via the chat proposal card UI.
      await send(page, "cs-turn:import check the shared library and bring Sora to EP02");
      await seeText(chat, "done (import)");
      await waitIdle(page);

      const importRequests = agentRequests(llm, "import");
      const offered = importRequests[0];
      const afterList = importRequests[1];
      if (offered === undefined || afterList === undefined) {
        throw new Error("Missing import turn LLM requests.");
      }
      expect(offered.tools).toEqual(
        expect.arrayContaining([
          ...LIBRARY_TOOLS,
          ...WORKFLOW_TOOLS,
          ...CHAR_TOOLS,
          ...LOC_TOOLS,
          ...STYLE_TOOLS,
        ]),
      );
      for (const forbidden of ["cs_library_publish", "cs_library_rename", "cs_library_delete"]) {
        expect(offered.tools).not.toContain(forbidden);
      }
      const [listToolResult] = turnToolResults(afterList);
      expect(listToolResult?.text).toContain(sharedChar.id);
      expect(listToolResult?.text).toContain("Sora");

      const [importProposal] = await pendingProposals(page, ep02.id);
      if (importProposal === undefined) throw new Error("Expected char.import_shared proposal.");
      expect(importProposal.operation).toBe("char.import_shared");
      expect(importProposal.params["shared_name"]).toBe("Sora");

      const importCard = chat.locator(
        `[data-cs-turn-tail] [data-cs-proposal="${importProposal.id}"]`,
      );
      await importCard.waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await importCard.textContent()).toContain("공용 캐릭터 가져오기");
      expect(await importCard.textContent()).toContain("Sora");
      await importCard.locator("[data-cs-proposal-accept]").click();
      await expect
        .poll(() => importCard.getAttribute("data-cs-proposal-status"), {
          timeout: STEP_TIMEOUT_MS,
        })
        .toBe("accepted");

      const afterCharImport = await stateOf(page, ep02.id);
      const importedChar = Object.values(afterCharImport.components.char.items).find(
        (item) => item.shared_id === sharedChar.id,
      );
      if (importedChar === undefined) throw new Error("Expected imported character in EP02.");
      ep02CharId = importedChar.id;
      expect(importedChar.shared_rev).toBe(1);
      expect(afterCharImport.components.char.roles.some((role) => role.label === "Armor Ref")).toBe(
        true,
      );

      // 6. Import workflow, location, and style directly as user, verify duplicate refusal,
      //    and verify self-contained asset blobs inside EP02's folder.
      const wfImport = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: ep02.id,
        operation: "workflow.import_shared",
        params: { shared_id: sharedWf.id },
        surface: "view",
      });
      const locImport = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: ep02.id,
        operation: "loc.import_shared",
        params: { shared_id: sharedLoc.id },
        surface: "view",
      });
      const styleImport = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: ep02.id,
        operation: "style.import_shared",
        params: { shared_id: sharedStyle.id },
        surface: "view",
      });
      expect(wfImport.status).toBe(200);
      expect(locImport.status).toBe(200);
      expect(styleImport.status).toBe(200);

      const dupImport = await postJson<{ code: string }>(page, "/api/cs/operation", {
        project: ep02.id,
        operation: "workflow.import_shared",
        params: { shared_id: sharedWf.id },
        surface: "view",
      });
      expect(dupImport.status).toBe(400);
      expect(dupImport.body.code).toBe("invalid_params");

      const afterImports = await stateOf(page, ep02.id);
      const ep02Wf = Object.values(afterImports.components.workflow.items)[0];
      const ep02Loc = Object.values(afterImports.components.loc.items)[0];
      const ep02Style = Object.values(afterImports.components.style.items)[0];
      if (ep02Wf === undefined || ep02Loc === undefined || ep02Style === undefined) {
        throw new Error("Expected all four shared items imported in EP02.");
      }

      const expectedEp02Assets = [
        ep02Wf.graph,
        importedChar.portrait,
        importedChar.references[0]?.asset,
        ep02Loc.portrait,
        ep02Style.portrait,
      ];
      for (const assetId of expectedEp02Assets) {
        expect(assetId).toBeTruthy();
        if (assetId !== null && assetId !== undefined) {
          expect(existsSync(join(ep02.path, ".comfy-studio", "assets", "objects", assetId))).toBe(
            true,
          );
        }
      }

      // 7. Run gen.run in EP02 referencing all four imported shared items.
      const genRes = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: ep02.id,
        operation: "gen.run",
        params: {
          workflow: ep02Wf.id,
          characters: [importedChar.name],
          locations: [ep02Loc.name],
          styles: [ep02Style.name],
          label: "EP02 Shot 1",
        },
        surface: "view",
      });
      expect(genRes.status).toBe(200);
      const batchId = genRes.body.id;
      await expect
        .poll(
          async () =>
            (await stateOf(page, ep02.id)).components.proj.records.find((r) => r.id === batchId)
              ?.status,
          { timeout: TURN_TIMEOUT_MS },
        )
        .toBe("done");
      expect((await stateOf(page, ep02.id)).components.proj.stale).toEqual({});

      // 8. Modify EP01 items and republish rev 2; also test rename/delete & blob garbage collection.
      const wfVariant = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: ep01.id,
        operation: "workflow.save_variant",
        params: {
          workflow: ep01WfId,
          name: "Hero Shot v2",
          description: "Dawn harbor update",
          ops: [{ op: "set", node: "1", input: "text", value: "dawn harbor at sunrise" }],
        },
        surface: "view",
      });
      expect(wfVariant.status).toBe(200);

      expect(
        (
          await postJson(page, "/api/cs/operation", {
            project: ep01.id,
            operation: "char.update",
            params: {
              character: ep01CharId,
              changes: { summary: "Seasoned time courier", appearance: "Long winter coat" },
            },
            surface: "view",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await postJson(page, "/api/cs/operation", {
            project: ep01.id,
            operation: "loc.update",
            params: { location: ep01LocId, changes: { lighting: "Golden dawn mist" } },
            surface: "view",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await postJson(page, "/api/cs/operation", {
            project: ep01.id,
            operation: "style.update",
            params: { style: ep01StyleId, changes: { color_palette: "Amber & slate" } },
            surface: "view",
          })
        ).status,
      ).toBe(200);

      const repubWf = await postJson<{ item: WireSharedItem }>(page, LIBRARY_ROUTES.publish, {
        kind: "workflow",
        project: ep01.id,
        item: wfVariant.body.id,
        id: sharedWf.id,
      });
      const repubChar = await postJson<{ item: WireSharedItem }>(page, LIBRARY_ROUTES.publish, {
        kind: "character",
        project: ep01.id,
        item: ep01CharId,
      });
      const repubLoc = await postJson<{ item: WireSharedItem }>(page, LIBRARY_ROUTES.publish, {
        kind: "location",
        project: ep01.id,
        item: ep01LocId,
      });
      const repubStyle = await postJson<{ item: WireSharedItem }>(page, LIBRARY_ROUTES.publish, {
        kind: "style",
        project: ep01.id,
        item: ep01StyleId,
      });
      expect(repubWf.body.item.rev).toBe(2);
      expect(repubChar.body.item.rev).toBe(2);
      expect(repubLoc.body.item.rev).toBe(2);
      expect(repubStyle.body.item.rev).toBe(2);

      // Rename + delete of an extra shared item cleans up its unreferenced blob without touching EP02.
      const tempPngBytes = solidPng(8, 8, [42, 99, 173]);
      const tempSha = sha256Of(tempPngBytes);
      const tempPng = await stageAsset(page, ep01.id, "temp-extra.png", "image/png", tempPngBytes);
      const tempCreate = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: ep01.id,
        operation: "char.create",
        params: { name: "Temp Extra", summary: "One-scene extra" },
        inputs: [{ role: "portrait", ref: tempPng }],
        surface: "view",
      });
      expect(tempCreate.status).toBe(200);
      const tempPub = await postJson<{ item: WireSharedItem }>(page, LIBRARY_ROUTES.publish, {
        kind: "character",
        project: ep01.id,
        item: tempCreate.body.id,
      });
      expect(tempPub.status).toBe(200);
      expect(existsSync(join(dsh.home.dshHome, "cs-library-blobs", tempSha))).toBe(true);

      const renamed = await postJson<{ item: WireSharedItem }>(page, LIBRARY_ROUTES.rename, {
        id: tempPub.body.item.id,
        name: "Temp Extra Renamed",
      });
      expect(renamed.status).toBe(200);
      expect(renamed.body.item.rev).toBe(2);
      expect(renamed.body.item.name).toBe("Temp Extra Renamed");

      const deleted = await postJson<{ deleted: string }>(page, LIBRARY_ROUTES.delete, {
        id: tempPub.body.item.id,
      });
      expect(deleted.status).toBe(200);
      expect(deleted.body.deleted).toBe(tempPub.body.item.id);
      expect(
        existsSync(
          join(dsh.home.dshHome, "storages", "cs_library", "items", `${tempPub.body.item.id}.json`),
        ),
      ).toBe(false);
      expect(existsSync(join(dsh.home.dshHome, "cs-library-blobs", tempSha))).toBe(false);

      // 9. In EP02, accept agent cs_char_sync_shared proposal via card UI and sync the other three,
      //    then verify stale propagation and up-to-date refusal.
      await send(page, "cs-turn:sync sync Sora to shared rev 2");
      await seeText(chat, "done (sync)");
      await waitIdle(page);

      const [syncProposal] = await pendingProposals(page, ep02.id);
      if (syncProposal === undefined) throw new Error("Expected char.sync_shared proposal.");
      expect(syncProposal.operation).toBe("char.sync_shared");

      // Edit appearance in EP02 after the agent proposed char.sync_shared; user edit must survive acceptance.
      expect(
        (
          await postJson(page, "/api/cs/operation", {
            project: ep02.id,
            operation: "char.update",
            params: { character: ep02CharId, changes: { appearance: "Short midnight bob" } },
            surface: "view",
          })
        ).status,
      ).toBe(200);

      const syncCard = chat.locator(`[data-cs-turn-tail] [data-cs-proposal="${syncProposal.id}"]`);
      await syncCard.waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await syncCard.textContent()).toContain("공용 캐릭터 동기화");
      await syncCard.locator("[data-cs-proposal-accept]").click();
      await expect
        .poll(() => syncCard.getAttribute("data-cs-proposal-status"), { timeout: STEP_TIMEOUT_MS })
        .toBe("accepted");

      expect(
        (
          await postJson(page, "/api/cs/operation", {
            project: ep02.id,
            operation: "workflow.sync_shared",
            params: { workflow: ep02Wf.id },
            surface: "view",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await postJson(page, "/api/cs/operation", {
            project: ep02.id,
            operation: "loc.sync_shared",
            params: { location: ep02Loc.id },
            surface: "view",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await postJson(page, "/api/cs/operation", {
            project: ep02.id,
            operation: "style.sync_shared",
            params: { style: ep02Style.id },
            surface: "view",
          })
        ).status,
      ).toBe(200);

      const dupSync = await postJson<{ code: string }>(page, "/api/cs/operation", {
        project: ep02.id,
        operation: "style.sync_shared",
        params: { style: ep02Style.id },
        surface: "view",
      });
      expect(dupSync.status).toBe(400);
      expect(dupSync.body.code).toBe("invalid_params");

      const afterSync = await stateOf(page, ep02.id);
      expect(afterSync.components.workflow.items[ep02Wf.id]).toMatchObject({
        name: "Hero Shot v2",
        shared_rev: 2,
      });
      expect(afterSync.components.char.items[ep02CharId]).toMatchObject({
        summary: "Seasoned time courier",
        appearance: "Short midnight bob",
        shared_rev: 2,
      });
      const charSyncRec = afterSync.components.proj.records.find(
        (r) => r.operation === "char.sync_shared",
      );
      expect(charSyncRec?.report?.["skipped"]).toEqual(["appearance"]);
      expect(afterSync.components.loc.items[ep02Loc.id]).toMatchObject({
        lighting: "Golden dawn mist",
        shared_rev: 2,
      });
      expect(afterSync.components.style.items[ep02Style.id]).toMatchObject({
        color_palette: "Amber & slate",
        shared_rev: 2,
      });
      expect(afterSync.components.proj.stale[batchId]).toBeTruthy();

      // 10. Undo all four syncs + intervening user edit -> rev 1 and stale cleared; redo -> rev 2 and stale restored.
      for (let step = 0; step < 5; step += 1) {
        expect((await postJson(page, "/api/cs/undo", { project: ep02.id })).status).toBe(200);
      }
      const afterUndo = await stateOf(page, ep02.id);
      expect(afterUndo.components.workflow.items[ep02Wf.id]).toMatchObject({
        name: "Hero Shot",
        shared_rev: 1,
      });
      expect(afterUndo.components.char.items[ep02CharId]).toMatchObject({
        summary: "Time courier",
        appearance: "",
        shared_rev: 1,
      });
      expect(afterUndo.components.loc.items[ep02Loc.id]).toMatchObject({
        lighting: "Sodium streetlamps",
        shared_rev: 1,
      });
      expect(afterUndo.components.style.items[ep02Style.id]).toMatchObject({
        color_palette: "Crimson & teal",
        shared_rev: 1,
      });
      expect(afterUndo.components.proj.stale[batchId]).toBeUndefined();

      for (let step = 0; step < 5; step += 1) {
        expect((await postJson(page, "/api/cs/redo", { project: ep02.id })).status).toBe(200);
      }
      const afterRedo = await stateOf(page, ep02.id);
      expect(afterRedo.components.workflow.items[ep02Wf.id]?.shared_rev).toBe(2);
      expect(afterRedo.components.char.items[ep02CharId]).toMatchObject({
        appearance: "Short midnight bob",
        shared_rev: 2,
      });
      expect(afterRedo.components.loc.items[ep02Loc.id]?.shared_rev).toBe(2);
      expect(afterRedo.components.style.items[ep02Style.id]?.shared_rev).toBe(2);
      expect(afterRedo.components.proj.stale[batchId]).toBeTruthy();

      // The only browser console entries are the two expected 400 refusals (duplicate import_shared
      // and already-synced sync_shared).
      expect(session.issues).toEqual(
        [400, 400].map((status): unknown => expect.stringContaining(`status of ${String(status)}`)),
      );
    },
    { patches: [providerPatch] },
  );
});
