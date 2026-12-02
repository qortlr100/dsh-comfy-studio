// The workflow view (@cs/ui-workflow, stage 3-3) on a real dsh. With the fake generation
// provider in the catalog: import a graph file through the file input, edit the name, the
// description, the default place and the exposed fields (only what changed is sent), see a change
// made from outside arrive (and the notice that keeps a draft), run the form (only the changed
// values go, an uploaded image fills the image field, the server's refusal shows under the
// button), copy from another project, delete, and fold to one column. Without a provider: the
// run section says there is no place to run and the button is off.
// Spec: docs/archive/PLAN_3-3.md "워크플로 — @cs/ui-workflow".

import { fileURLToPath } from "node:url";
import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { patchFile, removeTempFiles } from "./chat-rig.ts";
import {
  GALLERY_STEP_TIMEOUT_MS,
  PNG_RED_BASE64,
  openGallery,
  runOperation,
  uploadAsset,
} from "./gallery-rig.ts";

afterEach(removeTempFiles);

const step = { timeout: GALLERY_STEP_TIMEOUT_MS };

const PROVIDER_PATH = fileURLToPath(new URL("./fixtures/catalog-provider.ts", import.meta.url));

/** A small graph in ComfyUI's API format: a prompt, a sampler with a seed and steps, an image loader. */
const GRAPH = {
  "1": { class_type: "CLIPTextEncode", inputs: { text: "a red fox" } },
  "2": { class_type: "KSampler", inputs: { seed: 7, steps: 20, positive: ["1", 0] } },
  "3": { class_type: "SaveImage", inputs: { filename_prefix: "fox", images: ["2", 0] } },
  "4": { class_type: "LoadImage", inputs: { image: "in.png" } },
};
const GRAPH_JSON = JSON.stringify(GRAPH);

interface Field {
  id: string;
  label: string;
  type: string;
  default: string | number | boolean;
  min?: number;
  max?: number;
  options?: string[];
}

interface WorkflowFacts {
  id: string;
  name: string;
  description: string;
  graph: string;
  fields: Field[];
  target: { provider: string; target: string } | null;
}

interface WireRecord {
  id: string;
  operation: string | null;
  status: string;
  params: Record<string, unknown>;
  inputs: { role: string; resolved_asset: string | null }[];
}

interface StateBody {
  components: {
    workflow: { items: Record<string, WorkflowFacts> };
    proj: { records: WireRecord[] };
  };
}

function stateOf(page: Page, projectId: string): Promise<StateBody> {
  return page.evaluate<StateBody>(
    `fetch("/api/cs/state?project=${projectId}").then((response) => response.json())`,
  );
}

/** The project's workflows, by name. */
async function workflowsOf(page: Page, projectId: string): Promise<WorkflowFacts[]> {
  return Object.values((await stateOf(page, projectId)).components.workflow.items);
}

/** The one workflow with this name; fails the test when there is not exactly one. */
async function workflowNamed(page: Page, projectId: string, name: string): Promise<WorkflowFacts> {
  const found = (await workflowsOf(page, projectId)).filter((item) => item.name === name);
  if (found.length !== 1 || found[0] === undefined) {
    throw new Error(`Expected one workflow named ${name}, found ${String(found.length)}.`);
  }
  return found[0];
}

/** The records of one operation, oldest first. */
async function recordsOf(page: Page, projectId: string, operation: string): Promise<WireRecord[]> {
  const state = await stateOf(page, projectId);
  return state.components.proj.records.filter((record) => record.operation === operation);
}

/** The keys of the params of the last record of an operation. */
async function lastParamKeys(page: Page, projectId: string, operation: string): Promise<string[]> {
  const last = (await recordsOf(page, projectId, operation)).at(-1);
  return Object.keys(last?.params ?? {}).toSorted();
}

function width(page: Page, selector: string): Promise<number> {
  return page.evaluate<number>(
    `Math.round(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().width)`,
  );
}

/** Open the workflow tab of the open project. */
async function openWorkflowView(page: Page, projectId: string): Promise<Locator> {
  await page.locator('[data-cs-view-tab="cs-workflow"]').click();
  const root = page.locator(`[data-cs-workflow="${projectId}"]`);
  await root.waitFor(step);
  return root;
}

/** Import the test graph through the view's file input; resolves with the new workflow. */
async function importGraph(
  page: Page,
  root: Locator,
  projectId: string,
  fileName: string,
  name: string,
): Promise<WorkflowFacts> {
  await root.locator("[data-cs-wf-file-input]").setInputFiles({
    name: fileName,
    mimeType: "application/json",
    buffer: Buffer.from(GRAPH_JSON, "utf8"),
  });
  await expect
    .poll(async () => (await workflowsOf(page, projectId)).some((item) => item.name === name), step)
    .toBe(true);
  return workflowNamed(page, projectId, name);
}

/** The view's tabs: `info`, `fields` or `run`. */
function tab(page: Page, name: "info" | "fields" | "run"): Locator {
  return page.locator(`[id="cs-wf-tab-${name}"]`);
}

/** The input inside a number field whose handle is on its root. */
function numberInput(root: Locator, handle: string, key: string): Locator {
  return root.locator(`[${handle}="${key}"] input`);
}

test("the workflow view: import, edit, fields, outside changes, run, copy, delete", async () => {
  const providerPatch = patchFile(
    [{ insert: [{ id: "cs-test-catalog-provider", name: PROVIDER_PATH }] }],
    "provider.patch.yml",
  );
  const dsh = await launchDsh({ patches: [providerPatch] });
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId } = await openGallery(page, "Workflows");
      const root = await openWorkflowView(page, projectId);

      // Empty: the list says so. Import a graph file: the workflow is made and its detail opens.
      await root.locator("[data-cs-wf-list]").waitFor({ state: "detached", ...step });
      const made = await importGraph(page, root, projectId, "fox.json", "fox");
      expect(made.fields.map((field) => field.id)).toEqual([
        "1.text",
        "2.seed",
        "2.steps",
        "4.image",
      ]);
      await root.locator(`[data-cs-wf-detail="${made.id}"]`).waitFor(step);
      await expect.poll(() => root.locator(`[data-cs-wf-item="${made.id}"]`).count(), step).toBe(1);

      // The template exposes no ranges and reads the image loader's input as text: set the kinds
      // from outside, the way the agent would.
      await runOperation(page, projectId, "workflow.update", {
        workflow: made.id,
        fields: made.fields.map((field) =>
          field.id === "2.steps"
            ? { ...field, min: 1, max: 50 }
            : field.id === "4.image"
              ? { ...field, type: "image" }
              : field,
        ),
      });

      // Wait until the view has that change (the run form then offers a picker for the image
      // field): a draft begun before it arrives would, rightly, be told the workflow was changed
      // elsewhere, and its save would be locked.
      await root.locator('[data-cs-wf-run-pick="4.image"]').waitFor(step);

      // Information: rename and describe; each save sends only what changed.
      await tab(page, "info").click();
      const nameInput = root.locator("[data-cs-wf-name]");
      const save = root.locator("[data-cs-wf-info-save]");
      await nameInput.waitFor(step);
      expect(await save.isDisabled()).toBe(true);
      await nameInput.fill("   ");
      await root.locator("[role=alert]").first().waitFor(step);
      expect(await save.isDisabled()).toBe(true);
      await nameInput.fill("Fox runner");
      await save.click();
      await expect
        .poll(
          async () =>
            (await workflowsOf(page, projectId)).some((item) => item.name === "Fox runner"),
          step,
        )
        .toBe(true);
      expect(await lastParamKeys(page, projectId, "workflow.update")).toEqual(["name", "workflow"]);
      await expect.poll(() => save.isDisabled(), step).toBe(true);
      await root.locator("[data-cs-wf-description]").fill("A fox template");
      await save.click();
      await expect
        .poll(async () => (await workflowNamed(page, projectId, "Fox runner")).description, step)
        .toBe("A fox template");
      expect(await lastParamKeys(page, projectId, "workflow.update")).toEqual([
        "description",
        "workflow",
      ]);
      await expect
        .poll(() => root.locator("[data-cs-wf-title]").innerText(), step)
        .toBe("Fox runner");
      expect(await root.locator("[data-cs-wf-notice]").count()).toBe(0);

      // The default place: choose the fake server, saved at once.
      await root.locator("[data-cs-wf-target]").click();
      await page.getByRole("menuitem", { name: /Fake server/ }).click();
      await expect
        .poll(async () => (await workflowNamed(page, projectId, "Fox runner")).target, step)
        .toEqual({ provider: "fake", target: "one" });
      expect(await lastParamKeys(page, projectId, "workflow.update")).toEqual([
        "target",
        "workflow",
      ]);
      await expect
        .poll(() => root.locator("[data-cs-wf-target]").innerText(), step)
        .toContain("Fake server");

      // A change from outside arrives while there is no draft.
      await runOperation(page, projectId, "workflow.update", {
        workflow: made.id,
        name: "Outside name",
      });
      await expect.poll(() => nameInput.inputValue(), step).toBe("Outside name");
      expect(await root.locator("[data-cs-wf-notice]").count()).toBe(0);

      // With a draft, the draft stays and the notice shows; "load" drops the draft.
      await root.locator("[data-cs-wf-description]").fill("my draft");
      await runOperation(page, projectId, "workflow.update", {
        workflow: made.id,
        description: "outside description",
      });
      await root.locator("[data-cs-wf-notice]").waitFor(step);
      expect(await root.locator("[data-cs-wf-description]").inputValue()).toBe("my draft");
      await root.locator("[data-cs-wf-notice-load]").click();
      await expect
        .poll(() => root.locator("[data-cs-wf-description]").inputValue(), step)
        .toBe("outside description");
      await expect.poll(() => root.locator("[data-cs-wf-notice]").count(), step).toBe(0);

      // "Keep mine" keeps the draft and the next save overwrites the outside text.
      await root.locator("[data-cs-wf-description]").fill("mine again");
      await runOperation(page, projectId, "workflow.update", {
        workflow: made.id,
        description: "outside 2",
      });
      await root.locator("[data-cs-wf-notice]").waitFor(step);
      await root.locator("[data-cs-wf-notice-keep]").click();
      await expect.poll(() => root.locator("[data-cs-wf-notice]").count(), step).toBe(0);
      expect(await root.locator("[data-cs-wf-description]").inputValue()).toBe("mine again");
      await save.click();
      await expect
        .poll(async () => (await workflowNamed(page, projectId, "Outside name")).description, step)
        .toBe("mine again");
      await expect.poll(() => save.isDisabled(), step).toBe(true);
      expect(await root.locator("[data-cs-wf-notice]").count()).toBe(0);

      // Exposed fields: edit a label and a default, and save the whole list.
      await tab(page, "fields").click();
      const fieldList = root.locator("[data-cs-wf-field-list]");
      await fieldList.waitFor(step);
      expect(await root.locator("[data-cs-wf-field]").count()).toBe(4);
      expect(await root.locator("[data-cs-wf-fields-note]").innerText()).not.toBe("");
      const textLabel = root.locator('[data-cs-wf-field="1.text"] [data-cs-wf-field-label]');
      await textLabel.fill("Prompt");
      const stepsInput = root.locator(
        '[data-cs-wf-field="2.steps"] [data-cs-wf-field-default] input',
      );
      await stepsInput.fill("25");
      await stepsInput.press("Enter");
      await root.locator("[data-cs-wf-fields-save]").click();
      await expect
        .poll(
          async () => (await workflowNamed(page, projectId, "Outside name")).fields[0]?.label,
          step,
        )
        .toBe("Prompt");
      const saved = await workflowNamed(page, projectId, "Outside name");
      expect(saved.fields.find((field) => field.id === "2.steps")?.default).toBe(25);
      expect(saved.fields.find((field) => field.id === "2.steps")?.max).toBe(50);
      expect(await lastParamKeys(page, projectId, "workflow.update")).toEqual([
        "fields",
        "workflow",
      ]);
      const sentFields = (await recordsOf(page, projectId, "workflow.update")).at(-1)?.params[
        "fields"
      ];
      expect(Array.isArray(sentFields) ? sentFields.length : 0).toBe(4);
      await expect
        .poll(() => root.locator("[data-cs-wf-fields-save]").isDisabled(), step)
        .toBe(true);
      expect(await root.locator("[data-cs-wf-notice]").count()).toBe(0);

      // A field moved down and then taken out; "되돌리기" drops the draft.
      await root.locator('[data-cs-wf-field="1.text"] [data-cs-wf-field-down]').click();
      expect(
        await root
          .locator("[data-cs-wf-field]")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-cs-wf-field"))),
      ).toEqual(["2.seed", "1.text", "2.steps", "4.image"]);
      await root.locator('[data-cs-wf-field="2.seed"] [data-cs-wf-field-remove]').click();
      expect(await root.locator("[data-cs-wf-field]").count()).toBe(3);
      await root.locator("[data-cs-wf-fields-revert]").click();
      expect(await root.locator("[data-cs-wf-field]").count()).toBe(4);
      expect(
        await root.locator('[data-cs-wf-field="1.text"] [data-cs-wf-field-label]').inputValue(),
      ).toBe("Prompt");

      // A refused value is shown beside the field and cannot be saved.
      // A minimum past the maximum is refused.
      const minInput = root.locator(
        '[data-cs-wf-field="2.steps"] [data-cs-wf-field-range="min"] input',
      );
      await minInput.fill("90");
      await minInput.press("Enter");
      await root.locator('[data-cs-wf-field="2.steps"] [data-cs-wf-field-problem]').waitFor(step);
      expect(await root.locator("[data-cs-wf-fields-save]").isDisabled()).toBe(true);
      await root.locator("[data-cs-wf-fields-revert]").click();

      // A draft of the fields meets a change from outside: the notice, then "load".
      await textLabel.fill("Prompt draft");
      await runOperation(page, projectId, "workflow.update", {
        workflow: made.id,
        description: "outside 3",
      });
      await root.locator("[data-cs-wf-notice]").waitFor(step);
      expect(await textLabel.inputValue()).toBe("Prompt draft");
      await root.locator("[data-cs-wf-notice-load]").click();
      await expect.poll(() => textLabel.inputValue(), step).toBe("Prompt");

      // Two parts drafted (the name, the field list) and one changed from outside: until the
      // notice is answered, no part is saved and the default place cannot be chosen.
      await textLabel.fill("Prompt two");
      await tab(page, "info").click();
      await nameInput.fill("Two parts");
      const prior = await workflowNamed(page, projectId, "Outside name");
      await runOperation(page, projectId, "workflow.update", {
        workflow: made.id,
        fields: prior.fields.map((field) =>
          field.id === "1.text" ? { ...field, label: "Outside label" } : field,
        ),
      });
      await root.locator("[data-cs-wf-notice]").waitFor(step);
      expect(await save.isDisabled()).toBe(true);
      expect(await root.locator("[data-cs-wf-target]").isDisabled()).toBe(true);
      await tab(page, "fields").click();
      expect(await root.locator("[data-cs-wf-fields-save]").isDisabled()).toBe(true);
      expect(await textLabel.inputValue()).toBe("Prompt two");
      await root.locator("[data-cs-wf-notice-keep]").click();
      await expect.poll(() => root.locator("[data-cs-wf-notice]").count(), step).toBe(0);
      expect(await root.locator("[data-cs-wf-fields-save]").isDisabled()).toBe(false);
      await root.locator("[data-cs-wf-fields-revert]").click();
      await expect.poll(() => textLabel.inputValue(), step).toBe("Outside label");
      await tab(page, "info").click();
      expect(await save.isDisabled()).toBe(false);
      expect(await root.locator("[data-cs-wf-target]").isDisabled()).toBe(false);
      await root.locator("[data-cs-wf-info-revert]").click();
      await expect.poll(() => nameInput.inputValue(), step).toBe("Outside name");

      // Run: the form is built from the saved fields.
      await tab(page, "run").click();
      const text = root.locator('[data-cs-wf-run-field="1.text"]');
      await text.waitFor(step);
      expect(await text.inputValue()).toBe("a red fox");
      expect(await root.locator("[data-cs-wf-no-target]").count()).toBe(0);
      expect(await root.locator("[data-cs-wf-run-submit]").isDisabled()).toBe(false);
      expect(await root.locator("[data-cs-wf-run-target]").innerText()).toContain("Fake server");
      expect(await root.locator('[data-cs-wf-run-slider="2.steps"]').count()).toBe(1);
      const random = root.locator('[data-cs-wf-run-random="2.seed"] [role=switch]');
      expect(await random.getAttribute("aria-checked")).toBe("true");
      expect(await numberInput(root, "data-cs-wf-run-number", "2.seed").isDisabled()).toBe(true);

      // Change the text and the steps, the count, and pick an uploaded image for the image field.
      const image = await uploadAsset(page, projectId, "ref.png", PNG_RED_BASE64);
      await text.fill("a blue fox");
      const runSteps = numberInput(root, "data-cs-wf-run-number", "2.steps");
      await runSteps.fill("30");
      await runSteps.press("Enter");
      const countInput = root.locator("[data-cs-wf-run-count] input");
      await countInput.fill("2");
      await countInput.press("Enter");
      await root.locator('[data-cs-wf-run-pick="4.image"]').click();
      await page.locator(`[data-cs-media-picker-item="${image}"] [role=button]`).click();
      await page.locator("[data-cs-media-picker-confirm]").click();
      await root.locator(`[data-cs-wf-run-media="${image}"]`).waitFor(step);

      // The form survives switching tabs.
      await tab(page, "info").click();
      await tab(page, "run").click();
      expect(await text.inputValue()).toBe("a blue fox");

      // An invalid call is refused by the server's check and sends nothing.
      const label = root.locator("[data-cs-wf-run-label]");
      await label.fill("x".repeat(101));
      await root.locator("[data-cs-wf-run-submit]").click();
      await root.locator("[data-cs-wf-run-problem]").first().waitFor(step);
      expect((await recordsOf(page, projectId, "gen.run")).length).toBe(0);
      expect(await root.locator("[data-cs-wf-run-started]").count()).toBe(0);

      // A valid one runs: the batch is a pending record at first. It names every value it runs
      // with (a later edit of a default must not change what running it again does), and no
      // seed while the seed is random.
      await label.fill("blue foxes");
      await root.locator("[data-cs-wf-run-submit]").click();
      await root.locator("[data-cs-wf-run-started]").waitFor(step);
      expect(await root.locator("[data-cs-wf-run-problem]").count()).toBe(0);
      const [batch] = await recordsOf(page, projectId, "gen.run");
      if (batch === undefined) throw new Error("No gen.run record.");
      expect(batch.params["workflow"]).toBe(made.id);
      expect(batch.params["values"]).toEqual({ "1.text": "a blue fox", "2.steps": 30 });
      expect(batch.params["count"]).toBe(2);
      expect(batch.params["label"]).toBe("blue foxes");
      expect(batch.params["media_fields"]).toEqual(["4.image"]);
      expect(batch.params["target"]).toEqual({ provider: "fake", target: "one" });
      expect(batch.inputs.map((input) => [input.role, input.resolved_asset])).toEqual([
        ["media", image],
        ["reference", made.graph],
      ]);

      // A fixed seed always goes, even when it equals the default; the reset puts the form back.
      await random.click();
      await expect
        .poll(() => numberInput(root, "data-cs-wf-run-number", "2.seed").isDisabled(), step)
        .toBe(false);
      await root.locator("[data-cs-wf-run-submit]").click();
      await expect
        .poll(async () => (await recordsOf(page, projectId, "gen.run")).length, step)
        .toBe(2);
      const second = (await recordsOf(page, projectId, "gen.run")).at(-1);
      expect(second?.params["values"]).toEqual({
        "1.text": "a blue fox",
        "2.steps": 30,
        "2.seed": 7,
      });
      await root.locator("[data-cs-wf-run-reset]").click();
      await expect.poll(() => text.inputValue(), step).toBe("a red fox");
      expect(await root.locator(`[data-cs-wf-run-media="${image}"]`).count()).toBe(0);
      expect(await root.locator("[data-cs-wf-run-started]").count()).toBe(0);

      // A pick whose asset was deleted from the library cannot be run: the form says which field.
      await root.locator('[data-cs-wf-run-pick="4.image"]').click();
      await page.locator(`[data-cs-media-picker-item="${image}"] [role=button]`).click();
      await page.locator("[data-cs-media-picker-confirm]").click();
      await root.locator(`[data-cs-wf-run-media="${image}"]`).waitFor(step);
      expect(await root.locator("[data-cs-wf-run-submit]").isDisabled()).toBe(false);
      await runOperation(page, projectId, "asset.delete", {}, [{ role: "asset", ref: image }]);
      await root.locator("[data-cs-wf-run-unusable]").waitFor(step);
      expect(await root.locator("[data-cs-wf-run-submit]").isDisabled()).toBe(true);
      expect(await root.locator(`[data-cs-wf-run-media="${image}"]`).count()).toBe(0);
      await root.locator('[data-cs-wf-run-clear="4.image"]').click();
      await expect.poll(() => root.locator("[data-cs-wf-run-unusable]").count(), step).toBe(0);
      expect(await root.locator("[data-cs-wf-run-submit]").isDisabled()).toBe(false);

      // A field taken out from outside leaves the form without it; the rest stays.
      await text.fill("kept text");
      const current = await workflowNamed(page, projectId, "Outside name");
      await runOperation(page, projectId, "workflow.update", {
        workflow: made.id,
        fields: current.fields.filter((field) => field.id !== "2.steps"),
      });
      await expect
        .poll(
          () =>
            root
              .locator('[data-cs-wf-run-field="2.steps"], [data-cs-wf-run-number="2.steps"]')
              .count(),
          step,
        )
        .toBe(0);
      expect(await text.inputValue()).toBe("kept text");

      // Copy from another project through the dialog.
      const other = await page.evaluate<string>(
        `fetch("/api/cs/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "Other project" }),
        }).then((response) => response.json()).then((project) => project.id)`,
      );
      const staged = await page.evaluate<{ asset: string }>(
        `fetch("/api/cs/asset/stage?project=${other}&name=rook.json&mime=application%2Fjson", {
          method: "POST",
          body: ${JSON.stringify(GRAPH_JSON)},
        }).then((response) => response.json())`,
      );
      await runOperation(page, other, "workflow.create", { name: "Rook flow" }, [
        { role: "file", ref: staged.asset },
      ]);
      await root.locator("[data-cs-wf-copy]").click();
      await page.locator("[data-cs-wf-copy-project]").click();
      await page.getByRole("menuitem", { name: "Other project" }).click();
      await page.locator("[data-cs-wf-copy-workflow]").click();
      await page.getByRole("menuitem", { name: /Rook flow/ }).click();
      await page.locator("[data-cs-wf-copy-submit]").click();
      await page.locator("[data-cs-wf-copy-dialog]").waitFor({ state: "detached", ...step });
      await expect
        .poll(
          async () =>
            (await workflowsOf(page, projectId)).some((item) => item.name === "Rook flow"),
          step,
        )
        .toBe(true);
      const copied = await workflowNamed(page, projectId, "Rook flow");
      expect(copied.target).toBeNull();
      await root.locator(`[data-cs-wf-detail="${copied.id}"]`).waitFor(step);

      // The search narrows the list.
      await root.locator("[data-cs-wf-search]").fill("rook");
      await expect.poll(() => root.locator("[data-cs-wf-item]").count(), step).toBe(1);
      await root.locator("[data-cs-wf-search]").fill("");
      await expect.poll(() => root.locator("[data-cs-wf-item]").count(), step).toBe(2);

      // Narrow center: one column at a time, with a back button from the detail to the list.
      await page.setViewportSize({ width: 1500, height: 900 });
      await expect
        .poll(async () => {
          const before = await width(page, "[data-cs-workflow]");
          await page.waitForTimeout(200);
          return (await width(page, "[data-cs-workflow]")) === before && before < 640;
        }, step)
        .toBe(true);
      const view = await page.evaluate<{ left: number; right: number }>(
        `(() => { const b = document.querySelector("[data-cs-workflow]").getBoundingClientRect(); return { left: b.left, right: b.right }; })()`,
      );
      const detail = await page.evaluate<{ left: number; right: number }>(
        `(() => { const b = document.querySelector("[data-cs-wf-detail]").getBoundingClientRect(); return { left: b.left, right: b.right }; })()`,
      );
      expect(detail.left).toBeGreaterThanOrEqual(view.left);
      expect(detail.right).toBeLessThanOrEqual(view.right);
      expect(await root.locator("[data-cs-wf-list]").isVisible()).toBe(false);
      await tab(page, "fields").click();
      const narrowField = await page.evaluate<boolean>(
        `(() => { const view = document.querySelector("[data-cs-workflow]").getBoundingClientRect(); return Array.from(document.querySelectorAll("[data-cs-wf-field]")).every((node) => node.getBoundingClientRect().right <= view.right + 1); })()`,
      );
      expect(narrowField).toBe(true);
      await root.locator("[data-cs-wf-back]").click();
      await expect.poll(() => root.locator("[data-cs-wf-list]").isVisible(), step).toBe(true);
      expect(await root.locator("[data-cs-wf-detail]").count()).toBe(0);
      await root.locator(`[data-cs-wf-item="${made.id}"]`).click();
      await root.locator(`[data-cs-wf-detail="${made.id}"]`).waitFor(step);
      await page.setViewportSize({ width: 2400, height: 1000 });

      // Delete behind the confirm dialog: cancel keeps it, accept removes it.
      await tab(page, "info").click();
      await root.locator("[data-cs-wf-delete]").click();
      await page.locator("[data-cs-confirm-cancel]").click();
      await page.locator("[data-cs-confirm-accept]").waitFor({ state: "detached", ...step });
      expect((await workflowsOf(page, projectId)).length).toBe(2);
      await root.locator("[data-cs-wf-delete]").click();
      await page.locator("[data-cs-confirm-accept]").click();
      await expect.poll(() => root.locator(`[data-cs-wf-item="${made.id}"]`).count(), step).toBe(0);
      expect((await workflowsOf(page, projectId)).some((item) => item.id === made.id)).toBe(false);
      expect(await root.locator("[data-cs-wf-detail]").count()).toBe(0);

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});

test("without a generation provider the run section has no place to run", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const { projectId } = await openGallery(page, "No provider");
      const root = await openWorkflowView(page, projectId);
      const made = await importGraph(page, root, projectId, "fox.json", "fox");
      await root.locator(`[data-cs-wf-detail="${made.id}"]`).waitFor(step);

      await root.locator("[data-cs-wf-no-target]").waitFor(step);
      expect(await root.locator("[data-cs-wf-run-submit]").isDisabled()).toBe(true);
      expect(await root.locator("[data-cs-wf-run-target]").count()).toBe(0);
      // The form is still drawn: the user can see what the workflow takes.
      expect(await root.locator('[data-cs-wf-run-field="1.text"]').count()).toBe(1);
      // The default place has nothing to choose from either.
      await tab(page, "info").click();
      await root.locator("[data-cs-wf-target]").waitFor(step);

      // The choices of a select field are exact strings: taking one out leaves the one that
      // differs only by case, and a choice with a comma and spaces is added as it is typed.
      await runOperation(page, projectId, "workflow.update", {
        workflow: made.id,
        fields: made.fields.map((field) =>
          field.id === "1.text"
            ? {
                ...field,
                type: "select",
                default: "Model.safetensors",
                options: ["Model.safetensors", "model.safetensors"],
              }
            : field,
        ),
      });
      await tab(page, "fields").click();
      const choices = root.locator('[data-cs-wf-field="1.text"] [data-cs-wf-field-options]');
      await choices.waitFor(step);
      expect(await choices.locator("[data-cs-wf-field-option]").count()).toBe(2);
      await choices
        .locator('[data-cs-wf-field-option="0"] [data-cs-wf-field-option-remove]')
        .click();
      expect(await choices.locator("[data-cs-wf-field-option-text]").allInnerTexts()).toEqual([
        "model.safetensors",
      ]);
      const choiceInput = choices.locator("[data-cs-wf-field-option-input]");
      await choiceInput.fill("a, b  c");
      await choiceInput.press("Enter");
      await choiceInput.fill("MODEL.safetensors");
      await choices.locator("[data-cs-wf-field-option-add]").click();
      // The same text again is not a new choice.
      await choiceInput.fill("model.safetensors");
      expect(await choices.locator("[data-cs-wf-field-option-add]").isDisabled()).toBe(true);
      await choiceInput.fill("");
      await root.locator("[data-cs-wf-fields-save]").click();
      await expect
        .poll(
          async () =>
            (await workflowsOf(page, projectId))[0]?.fields.find((field) => field.id === "1.text")
              ?.options,
          step,
        )
        .toEqual(["model.safetensors", "a, b  c", "MODEL.safetensors"]);

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
