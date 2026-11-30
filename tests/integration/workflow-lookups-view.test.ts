// The workflow view's three lookups (docs/archive/PLAN_4-4.md "화면") on a real dsh with the fake ComfyUI
// server (comfy-fake.ts) registered as the one place to run:
//   (a) "필드 더하기": the candidates of a workflow's inputs, an exposed one shown but not pickable, a
//       pick saved through `workflow.update`;
//   (b) "서버의 실행 기록에서": a run the fake remembers becomes a template through `workflow.import_run`
//       called as the user, and the run is marked as imported afterwards;
//   (c) the readiness line over the run form: ready for a graph the fake knows, "없는 노드" for a
//       graph with a node class it does not, the run button staying on;
//   (d) "서버에 저장된 워크플로" (stage 4-5, docs/archive/PLAN_4-5.md "화면"): the fake's library is listed and
//       searched, a document that cannot be converted is refused inside the dialog with the reason, and one
//       that can becomes a template through `workflow.import_saved` called as the user, its conversion
//       notes shown before the dialog closes.
// Each runs in the light and the dark scheme and must leave no console issue.
//
// What it assumes of the host side (stage 4-4, bundle H): the three GET routes of
// `@cs/workflow/lookup-wire` and the operation `workflow.import_run`; the fake answers `/object_info`
// (it knows every class of GRAPH below and none called CsMissingNode), `/models/checkpoints` and
// `/history` (a finished run's entry carries the submitted graph); a template's candidates and its
// readiness are read from the only `graph` entry of the catalog when the workflow names no place.

import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { removeTempFiles } from "./chat-rig.ts";
import { FAKE_SAVED_BROKEN, FAKE_SAVED_SUBGRAPH, startFakeComfy } from "./comfy-fake.ts";
import {
  EMPTY_GRAPH,
  SAMPLER_GRAPH,
  catalogOf,
  importWorkflow,
  registerServer,
  startRun,
  timingPatch,
  waitEnded,
} from "./comfy-provider-rig.ts";
import { GALLERY_STEP_TIMEOUT_MS, openGallery } from "./gallery-rig.ts";

afterEach(removeTempFiles);

const step = { timeout: GALLERY_STEP_TIMEOUT_MS };

/** A small graph in ComfyUI's API format; every class is one the fake knows. Node 3's input is not exposed by default. */
const GRAPH = {
  "1": { class_type: "CLIPTextEncode", inputs: { text: "a red fox" } },
  "2": { class_type: "KSampler", inputs: { seed: 7, steps: 20, positive: ["1", 0] } },
  "3": { class_type: "SaveImage", inputs: { filename_prefix: "fox", images: ["2", 0] } },
  "4": { class_type: "LoadImage", inputs: { image: "in.png" } },
};

/** The empty-image graph with one more node whose class the fake does not know. */
const MISSING_GRAPH = {
  ...EMPTY_GRAPH,
  "3": { class_type: "CsMissingNode", inputs: { value: 1 } },
};

interface WorkflowFacts {
  id: string;
  name: string;
  fields: { id: string }[];
}

interface WireRecord {
  id: string;
  operation: string | null;
  status: string;
  actor: string;
  params: Record<string, unknown>;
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

async function workflowsOf(page: Page, projectId: string): Promise<WorkflowFacts[]> {
  return Object.values((await stateOf(page, projectId)).components.workflow.items);
}

async function recordsOf(page: Page, projectId: string, operation: string): Promise<WireRecord[]> {
  const state = await stateOf(page, projectId);
  return state.components.proj.records.filter((record) => record.operation === operation);
}

/** The one workflow with this name; fails the test when there is not exactly one. */
async function workflowNamed(page: Page, projectId: string, name: string): Promise<WorkflowFacts> {
  const found = (await workflowsOf(page, projectId)).filter((item) => item.name === name);
  if (found.length !== 1 || found[0] === undefined) {
    throw new Error(`Expected one workflow named ${name}, found ${String(found.length)}.`);
  }
  return found[0];
}

/** Open the workflow tab of the open project. */
async function openWorkflowView(page: Page, projectId: string): Promise<Locator> {
  await page.locator('[data-cs-view-tab="cs-workflow"]').click();
  const root = page.locator(`[data-cs-workflow="${projectId}"]`);
  await root.waitFor(step);
  return root;
}

/** The view's tabs: `info`, `fields` or `run`. */
function tab(page: Page, name: "info" | "fields" | "run"): Locator {
  return page.locator(`[id="cs-wf-tab-${name}"]`);
}

/** Select a workflow of the list and show its run tab. */
async function showRun(page: Page, root: Locator, id: string): Promise<void> {
  await root.locator(`[data-cs-wf-item="${id}"]`).click();
  await root.locator(`[data-cs-wf-detail="${id}"]`).waitFor(step);
  await tab(page, "run").click();
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`the workflow lookups: add a field, import from a server's run, the readiness line, import a saved workflow (${colorScheme})`, async () => {
    const comfy = await startFakeComfy();
    try {
      const dsh = await launchDsh({ patches: [timingPatch()] });
      try {
        const session = await openPage(dsh.url, { colorScheme });
        try {
          const { page } = session;
          const { projectId } = await openGallery(page, "Lookups");
          await registerServer(page, comfy.url);
          await expect.poll(async () => (await catalogOf(page)).length, step).toBe(1);
          if (colorScheme === "dark") {
            await page.waitForFunction(
              `document.body.hasAttribute("data-ds-dark-theme")`,
              undefined,
              step,
            );
          }
          const root = await openWorkflowView(page, projectId);

          // Import the graph through the view's file input: four exposed fields.
          await root.locator("[data-cs-wf-file-input]").setInputFiles({
            name: "fox.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(GRAPH), "utf8"),
          });
          await expect
            .poll(
              async () => (await workflowsOf(page, projectId)).some((w) => w.name === "fox"),
              step,
            )
            .toBe(true);
          const fox = await workflowNamed(page, projectId, "fox");
          await root.locator(`[data-cs-wf-detail="${fox.id}"]`).waitFor(step);
          expect(fox.fields.map((field) => field.id)).not.toContain("3.filename_prefix");

          // (a) The field picker: the exposed inputs are shown and cannot be picked.
          await tab(page, "fields").click();
          await root.locator("[data-cs-wf-fields-add]").click();
          const dialog = page.locator("[data-cs-wf-candidates]");
          const free = dialog.locator('[data-cs-wf-candidate="3.filename_prefix"]');
          await free.waitFor(step);
          expect(await dialog.getAttribute("data-cs-wf-candidates-catalog")).toBe("yes");
          expect(await free.getAttribute("data-cs-wf-candidate-state")).toBe("free");
          const exposed = dialog.locator('[data-cs-wf-candidate="2.steps"]');
          expect(await exposed.getAttribute("data-cs-wf-candidate-state")).toBe("exposed");
          expect(await exposed.locator("[data-cs-wf-candidate-pick]").count()).toBe(0);
          await free.locator("[data-cs-wf-candidate-pick]").click();
          await expect
            .poll(() => free.getAttribute("data-cs-wf-candidate-state"), step)
            .toBe("picked");
          await page.locator("[data-cs-wf-candidates-close]").click();
          await dialog.waitFor({ state: "detached", ...step });
          expect(await root.locator("[data-cs-wf-field]").count()).toBe(5);
          await root.locator("[data-cs-wf-fields-save]").click();
          await expect
            .poll(
              async () =>
                (await workflowNamed(page, projectId, "fox")).fields.map((field) => field.id),
              step,
            )
            .toContain("3.filename_prefix");
          const updates = await recordsOf(page, projectId, "workflow.update");
          expect(Object.keys(updates.at(-1)?.params ?? {}).toSorted()).toEqual([
            "fields",
            "workflow",
          ]);
          // Saved: the picker now shows it as exposed.
          await root.locator("[data-cs-wf-fields-add]").click();
          await expect
            .poll(() => free.getAttribute("data-cs-wf-candidate-state"), step)
            .toBe("exposed");
          await page.locator("[data-cs-wf-candidates-close]").click();
          await dialog.waitFor({ state: "detached", ...step });

          // (b) A run the fake remembers: run one, then import it from the server's history.
          const sampler = await importWorkflow(page, projectId, SAMPLER_GRAPH, "sampler");
          const started = await startRun(page, projectId, { workflow: sampler });
          expect(started.status).toBe(200);
          await waitEnded(page, projectId, started.body.id);
          await root.locator("[data-cs-wf-import-run]").click();
          const runs = page.locator("[data-cs-wf-import-run-dialog]");
          const item = runs.locator("[data-cs-wf-import-run-item]").first();
          await item.waitFor(step);
          // One place: nothing to choose.
          expect(await runs.locator("[data-cs-wf-import-run-target]").count()).toBe(0);
          const runId = await item.getAttribute("data-cs-wf-import-run-item");
          await item.click();
          await runs.locator("[data-cs-wf-import-run-name]").fill("From server");
          await page.locator("[data-cs-wf-import-run-submit]").click();
          await expect
            .poll(
              async () =>
                (await workflowsOf(page, projectId)).some((w) => w.name === "From server"),
              step,
            )
            .toBe(true);
          const imports = await recordsOf(page, projectId, "workflow.import_run");
          expect(imports).toHaveLength(1);
          expect(imports[0]).toMatchObject({ actor: "user", status: "done" });
          expect(imports[0]?.params["run"]).toBe(runId);
          expect(imports[0]?.params["name"]).toBe("From server");
          const made = await workflowNamed(page, projectId, "From server");
          // The new template is selected, like after a file import, and the dialog closed.
          await root.locator(`[data-cs-wf-detail="${made.id}"]`).waitFor(step);
          await runs.waitFor({ state: "detached", ...step });
          // The same run again: it is marked with the template's name and stays pickable.
          await root.locator("[data-cs-wf-import-run]").click();
          const again = runs.locator(`[data-cs-wf-import-run-item="${String(runId)}"]`);
          await again.waitFor(step);
          await expect
            .poll(() => again.getAttribute("data-cs-wf-import-run-imported"), step)
            .toBe("From server");
          expect(await again.isEnabled()).toBe(true);
          await page.locator("[data-cs-wf-import-run-cancel]").click();
          await runs.waitFor({ state: "detached", ...step });

          // (c) The readiness line: ready for a graph the fake knows, a missing class for another.
          await showRun(page, root, fox.id);
          const line = root.locator("[data-cs-wf-readiness]");
          await expect
            .poll(() => line.getAttribute("data-cs-wf-readiness-state"), step)
            .toBe("ready");
          expect(await line.locator("[data-cs-wf-readiness-headline]").innerText()).toBe("준비됨");

          const missing = await importWorkflow(page, projectId, MISSING_GRAPH, "missing");
          await showRun(page, root, missing);
          await expect
            .poll(() => line.getAttribute("data-cs-wf-readiness-state"), step)
            .toBe("missing");
          expect(await line.locator("[data-cs-wf-readiness-headline]").innerText()).toContain(
            "없는 노드 1개",
          );
          await line.locator("[data-cs-wf-readiness-toggle]").click();
          expect(await line.locator("[data-cs-wf-readiness-missing-node]").allInnerTexts()).toEqual(
            ["CsMissingNode"],
          );
          // The check informs; it never switches the run off.
          expect(await root.locator("[data-cs-wf-run-submit]").isDisabled()).toBe(false);

          // (d) The server's own library: listed, searched, a refusal kept in the dialog, an import with notes.
          await root.locator("[data-cs-wf-import-saved]").click();
          const library = page.locator("[data-cs-wf-import-saved-dialog]");
          const items = library.locator("[data-cs-wf-import-saved-item]");
          const broken = library.locator(`[data-cs-wf-import-saved-item="${FAKE_SAVED_BROKEN}"]`);
          await broken.waitFor(step);
          expect(await items.count()).toBe(2);
          // One place: nothing to choose.
          expect(await library.locator("[data-cs-wf-import-saved-target]").count()).toBe(0);
          const search = library.locator("[data-cs-wf-import-saved-search]");
          await search.fill("SUBGRAPH");
          await expect.poll(() => items.count(), step).toBe(1);
          await search.fill("no such file");
          await library.locator("[data-cs-wf-import-saved-no-match]").waitFor(step);
          await search.fill("");
          // Nothing is picked yet: no name to type and nothing to submit.
          expect(await library.locator("[data-cs-wf-import-saved-name]").count()).toBe(0);
          expect(await page.locator("[data-cs-wf-import-saved-submit]").isDisabled()).toBe(true);
          await broken.click();
          expect(await broken.getAttribute("aria-pressed")).toBe("true");
          expect(await library.locator("[data-cs-wf-import-saved-name]").inputValue()).toBe(
            "unknown-node",
          );
          await page.locator("[data-cs-wf-import-saved-submit]").click();
          const refusal = library.locator("[data-cs-wf-import-saved-error]");
          await refusal.waitFor(step);
          expect(await refusal.innerText()).toContain("CsTestNoSuchNode");
          // The dialog stays open, and another pick clears the refusal.
          const good = library.locator(`[data-cs-wf-import-saved-item="${FAKE_SAVED_SUBGRAPH}"]`);
          await good.click();
          expect(await refusal.count()).toBe(0);
          await library.locator("[data-cs-wf-import-saved-name]").fill("From library");
          await page.locator("[data-cs-wf-import-saved-submit]").click();
          const notes = library.locator("[data-cs-wf-import-saved-notes] li");
          await notes.first().waitFor(step);
          expect(await notes.allInnerTexts()).toEqual([
            expect.stringContaining("bypass된 노드 1개"),
          ]);
          await page.locator("[data-cs-wf-import-saved-confirm]").click();
          await library.waitFor({ state: "detached", ...step });
          const fromLibrary = await workflowNamed(page, projectId, "From library");
          await root.locator(`[data-cs-wf-detail="${fromLibrary.id}"]`).waitFor(step);
          const savedImports = await recordsOf(page, projectId, "workflow.import_saved");
          expect(savedImports.map((record) => record.status)).toEqual(["failed", "done"]);
          expect(savedImports[1]).toMatchObject({ actor: "user" });
          expect(savedImports[1]?.params["path"]).toBe(FAKE_SAVED_SUBGRAPH);

          expect(session.issues).toEqual([]);
        } finally {
          await session.close();
        }
      } finally {
        await dsh.stop();
      }
    } finally {
      await comfy.close();
    }
  });
}
