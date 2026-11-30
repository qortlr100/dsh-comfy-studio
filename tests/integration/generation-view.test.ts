// The generation view (@cs/ui-generation, stage 3-3) on a real dsh with fake generation providers
// in the catalog: an empty project, a batch run from outside that appears without a reload and
// finishes, its runs and outputs waiting for review, adopting one and all, the values it ran with,
// running it again, a batch that fails, a batch that is stopped, the filters, a value the state
// cut (no run again), and the folded layout of a narrow center.
// Spec: docs/archive/PLAN_3-3.md "생성 — @cs/ui-generation".

import { fileURLToPath } from "node:url";
import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { patchFile, removeTempFiles } from "./chat-rig.ts";
import { BROKEN_MESSAGE, BROKEN_TARGET, SLOW_TARGET } from "./fixtures/slow-provider.ts";
import { GALLERY_STEP_TIMEOUT_MS, openGallery, runOperation } from "./gallery-rig.ts";

afterEach(removeTempFiles);

const step = { timeout: GALLERY_STEP_TIMEOUT_MS };

const INSTANT_PATH = fileURLToPath(new URL("./fixtures/catalog-provider.ts", import.meta.url));
const SLOW_PATH = fileURLToPath(new URL("./fixtures/slow-provider.ts", import.meta.url));

/** A small graph in ComfyUI's API format; the fake provider runs anything. */
const GRAPH = {
  "1": { class_type: "CLIPTextEncode", inputs: { text: "a red fox" } },
  "2": { class_type: "KSampler", inputs: { seed: 7, steps: 20, positive: ["1", 0] } },
  "3": { class_type: "SaveImage", inputs: { filename_prefix: "fox", images: ["2", 0] } },
};
const GRAPH_BASE64 = Buffer.from(JSON.stringify(GRAPH)).toString("base64");

interface WireRecord {
  id: string;
  operation: string | null;
  status: string;
  actor: string;
  params: { workflow?: string; values?: Record<string, unknown>; count?: number; label?: string };
  outputs: string[];
  error?: { message: string };
  report?: { values?: Record<string, unknown>; runs?: Array<{ outputs: string[] }> };
}

interface WireStateBody {
  components: {
    proj: { records: WireRecord[] };
    asset: { items: Record<string, { review: string }> };
    workflow: {
      items: Record<string, { fields: Array<{ id: string; type: string; default: unknown }> }>;
    };
  };
}

function stateOf(page: Page, projectId: string): Promise<WireStateBody> {
  return page.evaluate<WireStateBody>(
    `fetch("/api/cs/state?project=${projectId}").then((response) => response.json())`,
  );
}

/** The project's generation records, oldest first. */
async function batches(page: Page, projectId: string): Promise<WireRecord[]> {
  const state = await stateOf(page, projectId);
  return state.components.proj.records.filter((record) => record.operation === "gen.run");
}

/** Reviews of the given assets, as the state has them. */
async function reviews(page: Page, projectId: string, ids: string[]): Promise<string[]> {
  const items = (await stateOf(page, projectId)).components.asset.items;
  return ids.map((id) => items[id]?.review ?? "none");
}

/** Put the graph file in the project's staging area; resolves with its asset id. */
async function stageGraph(page: Page, projectId: string): Promise<string> {
  const answer = await page.evaluate<{ status: number; asset: string }>(
    `fetch("/api/cs/asset/stage?project=${projectId}&name=fox.json&mime=${encodeURIComponent("application/json")}", {
      method: "POST",
      body: Uint8Array.from(atob(${JSON.stringify(GRAPH_BASE64)}), (c) => c.charCodeAt(0)),
    }).then(async (response) => ({ status: response.status, asset: (await response.json()).asset }))`,
  );
  expect(answer.status).toBe(200);
  return answer.asset;
}

function width(page: Page, selector: string): Promise<number> {
  return page.evaluate<number>(
    `Math.round(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().width)`,
  );
}

test("the generation view: batches, review, values, run again, failure, stop, filters, narrow", async () => {
  const patch = patchFile(
    [
      {
        insert: [
          { id: "cs-test-catalog-provider", name: INSTANT_PATH },
          { id: "cs-test-slow-provider", name: SLOW_PATH },
        ],
      },
    ],
    "providers.patch.yml",
  );
  const dsh = await launchDsh({ patches: [patch] });
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId } = await openGallery(page, "Generations");
      await page.locator('[data-cs-view-tab="cs-generation"]').click();
      const root = page.locator(`[data-cs-generation="${projectId}"]`);
      await root.waitFor(step);
      const row = (id: string) => root.locator(`[data-cs-gen-item="${id}"]`);
      const detail = (id: string) => root.locator(`[data-cs-gen-detail="${id}"]`);
      const outputs = root.locator("[data-cs-gen-output]");
      const itemStatus = (id: string) => row(id).getAttribute("data-cs-gen-item-status");

      // An empty project says where batches come from.
      await root.locator('[data-cs-gen-empty="none"]').waitFor(step);
      expect(await root.locator("[data-cs-gen-empty]").innerText()).toContain("워크플로");

      // A workflow to run, made from a graph file.
      const created = await runOperation(page, projectId, "workflow.create", {}, [
        { role: "file", ref: await stageGraph(page, projectId) },
      ]);
      const workflow = created.id;

      // A batch of two runs started from outside: its row appears without a reload and ends
      // done. The fake finishes at once, so the unfinished row of this batch may not be seen
      // (the slow entry below is where it is).
      const first = await runOperation(page, projectId, "gen.run", {
        workflow,
        count: 2,
        label: "foxes",
        values: { "1.text": "a blue fox" },
        target: { provider: "fake", target: "one" },
      });
      await row(first.id).waitFor(step);
      await expect.poll(() => itemStatus(first.id), step).toBe("done");
      expect(await row(first.id).innerText()).toContain("foxes");
      expect(await row(first.id).innerText()).toContain("끝남");
      expect(await root.locator("[data-cs-gen-empty]").count()).toBe(0);

      // Its detail: two runs, each with its output waiting for review, the values it ran with.
      await row(first.id).click();
      await detail(first.id).waitFor(step);
      expect(await root.locator("[data-cs-gen-detail-run]").count()).toBe(2);
      await expect.poll(() => outputs.count(), step).toBe(2);
      const [batch] = await batches(page, projectId);
      const made = batch?.outputs ?? [];
      expect(made).toHaveLength(2);
      expect(await reviews(page, projectId, made)).toEqual(["pending", "pending"]);
      for (const attribute of await outputs.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-cs-gen-output-review")),
      )) {
        expect(attribute).toBe("pending");
      }
      expect(await root.locator("[data-cs-gen-detail-seeds]").count()).toBe(2);
      expect(await root.locator("[data-cs-gen-detail-waiting]").innerText()).toContain("2");
      // The values: what the report says the batch ran with.
      expect(batch?.report?.values).toMatchObject({ "1.text": "a blue fox" });
      const valuesText = await root.locator("[data-cs-gen-detail-values]").innerText();
      expect(valuesText).toContain("a blue fox");

      // Adopting one output: the asset is adopted, its tile says so.
      const [one, two] = made;
      if (one === undefined || two === undefined) throw new Error("no outputs");
      const tileOf = (id: string) => root.locator(`[data-cs-gen-output="${id}"]`);
      await tileOf(one).locator("[data-cs-gen-output-adopt]").click();
      await expect
        .poll(() => reviews(page, projectId, [one, two]), step)
        .toEqual(["adopted", "pending"]);
      await expect
        .poll(() => tileOf(one).getAttribute("data-cs-gen-output-review"), step)
        .toBe("adopted");
      expect(await tileOf(one).innerText()).toContain("채택");

      // Adopt all: nothing of the batch waits any more, and the gallery lists both as adopted.
      await root.locator("[data-cs-gen-detail-adopt-all]").click();
      await expect
        .poll(() => reviews(page, projectId, [one, two]), step)
        .toEqual(["adopted", "adopted"]);
      await expect.poll(() => root.locator("[data-cs-gen-detail-adopt-all]").count(), step).toBe(0);
      expect(await root.locator("[data-cs-gen-detail-waiting]").count()).toBe(0);
      await page.locator('[data-cs-view-tab="cs-gallery"]').click();
      const gallery = page.locator(`[data-cs-gallery="${projectId}"]`);
      await gallery.waitFor(step);
      await expect.poll(() => gallery.locator("[data-cs-asset]").count(), step).toBe(2);
      await page.locator('[data-cs-view-tab="cs-generation"]').click();
      await root.waitFor(step);

      // Run it again with the same values: a second record with equal params, selected.
      await row(first.id).click();
      await detail(first.id).waitFor(step);
      await root.locator("[data-cs-gen-detail-rerun]").click();
      await expect.poll(async () => (await batches(page, projectId)).length, step).toBe(2);
      const [, again] = await batches(page, projectId);
      if (again === undefined) throw new Error("no second batch");
      expect(again.id).not.toBe(first.id);
      expect(again.params).toMatchObject({
        workflow,
        count: 2,
        label: "foxes",
        values: { "1.text": "a blue fox" },
      });
      await detail(again.id).waitFor(step);
      expect(await row(again.id).getAttribute("aria-current")).toBe("true");
      await expect.poll(() => itemStatus(again.id), step).toBe("done");

      // A batch that fails shows 실패 and the server's sentence.
      const broken = await runOperation(page, projectId, "gen.run", {
        workflow,
        label: "broken",
        target: { provider: "fake", target: BROKEN_TARGET },
      });
      await expect.poll(() => itemStatus(broken.id), step).toBe("failed");
      await row(broken.id).click();
      await detail(broken.id).waitFor(step);
      expect(await root.locator("[data-cs-gen-detail-tag]").innerText()).toBe("실패");
      expect(await root.locator("[data-cs-gen-detail-error]").innerText()).toContain(
        BROKEN_MESSAGE,
      );
      expect(await root.locator("[data-cs-gen-detail-run]").count()).toBe(0);

      // A batch on the slow entry stays unfinished: spinner and stop button; stopping ends it.
      const slow = await runOperation(page, projectId, "gen.run", {
        workflow,
        label: "slow",
        target: { provider: "fake", target: SLOW_TARGET },
      });
      await row(slow.id).waitFor(step);
      expect(["pending", "running"]).toContain(await itemStatus(slow.id));
      const stop = root.locator(`[data-cs-gen-stop="${slow.id}"]`);
      await stop.waitFor(step);

      // The filters, with one batch unfinished, one failed, and the rerun's outputs waiting.
      const listed = async (filter: string): Promise<string[]> => {
        await root.locator(`[data-cs-gen-filter="${filter}"]`).click();
        return root
          .locator("[data-cs-gen-item]")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-cs-gen-item") ?? ""));
      };
      expect(await listed("active")).toEqual([slow.id]);
      expect(await listed("failed")).toEqual([broken.id]);
      expect(await listed("reviewable")).toEqual([again.id]);
      expect((await listed("all")).toSorted()).toEqual(
        [first.id, again.id, broken.id, slow.id].toSorted(),
      );

      await stop.click();
      await expect.poll(() => itemStatus(slow.id), step).toBe("stopped");
      expect(await row(slow.id).innerText()).toContain("멈춤");
      await expect
        .poll(
          async () =>
            (await batches(page, projectId)).find((record) => record.id === slow.id)?.status,
          step,
        )
        .toBe("cancelled");
      expect(await root.locator(`[data-cs-gen-stop="${slow.id}"]`).count()).toBe(0);
      expect(await listed("active")).toEqual([]);
      await root.locator('[data-cs-gen-filter="all"]').click();

      // A value longer than the state reply carries whole cannot be run again from the screen.
      const long = await runOperation(page, projectId, "gen.run", {
        workflow,
        label: "long",
        values: { "1.text": "x".repeat(5000) },
        target: { provider: "fake", target: "one" },
      });
      await expect.poll(() => itemStatus(long.id), step).toBe("done");
      await row(long.id).click();
      await detail(long.id).waitFor(step);
      // A double click on 모두 채택 writes one review record, not two.
      const reviewRecords = async (): Promise<number> =>
        (await stateOf(page, projectId)).components.proj.records.filter(
          (record) => record.operation === "asset.review",
        ).length;
      const reviewsBefore = await reviewRecords();
      await root.locator("[data-cs-gen-detail-adopt-all]").dblclick();
      await expect.poll(() => root.locator("[data-cs-gen-detail-adopt-all]").count(), step).toBe(0);
      expect(await reviewRecords()).toBe(reviewsBefore + 1);
      expect(await root.locator("[data-cs-gen-detail-rerun]").isDisabled()).toBe(true);
      await root.locator("[data-cs-gen-detail-rerun-note]").waitFor(step);
      // The values list folds the long text, and "more" opens it.
      expect(await root.locator("[data-cs-gen-detail-values]").innerText()).toContain("더 보기");

      // A field the request left out takes the workflow's default of the moment. After the
      // workflow's fields changed, a batch that left a field out cannot be run again from here;
      // one that named every non-seed, non-media field still can.
      const fieldsNow = (await stateOf(page, projectId)).components.workflow.items[workflow]
        ?.fields;
      if (fieldsNow === undefined) throw new Error("no workflow fields");
      const everyValue: Record<string, unknown> = {};
      for (const field of fieldsNow) {
        if (!["seed", "image", "audio", "video"].includes(field.type)) {
          everyValue[field.id] = field.default;
        }
      }
      const bare = await runOperation(page, projectId, "gen.run", {
        workflow,
        label: "bare",
        target: { provider: "fake", target: "one" },
      });
      const full = await runOperation(page, projectId, "gen.run", {
        workflow,
        label: "full",
        values: everyValue,
        target: { provider: "fake", target: "one" },
      });
      await expect.poll(() => itemStatus(bare.id), step).toBe("done");
      await expect.poll(() => itemStatus(full.id), step).toBe("done");
      await runOperation(page, projectId, "workflow.update", {
        workflow,
        fields: fieldsNow.map((field) =>
          field.id === "1.text" ? { ...field, default: "a changed default" } : field,
        ),
      });
      await row(bare.id).click();
      await detail(bare.id).waitFor(step);
      await expect
        .poll(() => root.locator("[data-cs-gen-detail-rerun]").isDisabled(), step)
        .toBe(true);
      expect(await root.locator("[data-cs-gen-detail-rerun-note]").innerText()).toContain(
        "기본값을 알 수 없습니다",
      );
      await row(full.id).click();
      await detail(full.id).waitFor(step);
      expect(await root.locator("[data-cs-gen-detail-rerun]").isDisabled()).toBe(false);
      expect(await root.locator("[data-cs-gen-detail-rerun-note]").count()).toBe(0);

      // Narrow center: one column at a time, with a back button from the detail to the list.
      await row(first.id).click();
      await detail(first.id).waitFor(step);
      await page.setViewportSize({ width: 1500, height: 900 });
      await expect
        .poll(async () => {
          const before = await width(page, "[data-cs-generation]");
          await page.waitForTimeout(200);
          return (await width(page, "[data-cs-generation]")) === before && before < 640;
        }, step)
        .toBe(true);
      const box = (selector: string) =>
        page.evaluate<{ left: number; right: number }>(
          `(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { left: b.left, right: b.right }; })()`,
        );
      const view = await box("[data-cs-generation]");
      const inside = await box("[data-cs-gen-detail]");
      expect(inside.left).toBeGreaterThanOrEqual(view.left);
      expect(inside.right).toBeLessThanOrEqual(view.right);
      expect(await root.locator("[data-cs-gen-list]").isVisible()).toBe(false);
      await root.locator("[data-cs-gen-back]").click();
      await expect.poll(() => root.locator("[data-cs-gen-list]").isVisible(), step).toBe(true);
      expect(await root.locator("[data-cs-gen-detail]").count()).toBe(0);

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
