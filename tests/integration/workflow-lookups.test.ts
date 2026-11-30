// The workflow component's server lookups (stage 4-4, docs/archive/PLAN_4-4.md) on a real dsh with our bundle,
// the fake model for the agent's turns and the fake ComfyUI server (comfy-fake.ts), registered with a
// key: the six read tools and the import tool reach the agent only once a server is registered, a read
// answers in a turn, the agent's import of a server run is a proposal that makes a workflow once
// accepted, the user's import makes one at once, the three view routes answer the shapes of
// `lookup-wire.ts` (a missing node class and a family warning among them), a run's report carries its
// family warnings, and the server's key shows up nowhere the agent or the page can read.
//
// One more case runs only with CS_TEST_COMFY_URL, the address of a real ComfyUI server (never written
// here): the lookups read that server's node catalog, model file list and run history. It asserts the
// shapes only and prints none of the server's file names.

import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import { SERVER_ROUTES } from "../../packages/comfy-servers/src/types.ts";
import { LOOKUP_ROUTES } from "../../packages/workflow/src/lookup-wire.ts";
import type {
  CandidatesAnswer,
  ReadinessAnswer,
  ServerRunsAnswer,
} from "../../packages/workflow/src/lookup-wire.ts";
import {
  WORKFLOW_IMPORT_RUN_TOOL,
  WORKFLOW_LOOKUP_TOOLS,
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
import { startFakeComfy } from "./comfy-fake.ts";
import {
  EMPTY_GRAPH,
  SAMPLER_GRAPH,
  SERVER_NAME,
  catalogOf,
  getJson,
  importWorkflow,
  postJson,
  registerServer,
  startRun,
  stateOf,
  timingPatch,
  waitEnded,
} from "./comfy-provider-rig.ts";
import type { WireRecord } from "./comfy-provider-rig.ts";

afterEach(removeTempFiles);

const REAL_SERVER = process.env["CS_TEST_COMFY_URL"] ?? "";

/** A made-up key the fake server wants; it must never reach the agent or the page. */
const KEY = "cs-test-lookup-key-5f1d0c";

/** Whether the turn has had a tool's result already. */
function calledTool(request: FakeRequest): boolean {
  const start = request.messages.findLastIndex(
    (message) => message.role === "user" && message.text.startsWith("cs-turn:"),
  );
  return request.messages.slice(start + 1).some((message) => message.role === "tool");
}

/** The sampler graph on a made-up FLUX.1 checkpoint at CFG 7, with a LoRA and a class no server has. */
const FLUX_GRAPH = {
  ...SAMPLER_GRAPH,
  "4": {
    class_type: "CheckpointLoaderSimple",
    inputs: { ckpt_name: "cs-test-flux1-made-up.safetensors" },
  },
  "40": { class_type: "CsTestMissingNode", inputs: {} },
  "41": {
    class_type: "LoraLoader",
    inputs: {
      lora_name: "cs-test-b.safetensors",
      strength_model: 1,
      strength_clip: 1,
      model: ["4", 0],
      clip: ["4", 1],
    },
  },
};

test("the agent and the views read a registered server through the workflow lookups", async () => {
  const comfy = await startFakeComfy({ steps: 2, stepDelayMs: 20 });
  comfy.key = KEY;
  // The server repeats its key in what it answers (node names and descriptions, a model file name): the answers of
  // the lookups must reach the agent, the page and the records without it.
  comfy.echoKey = true;
  try {
    let run = "";
    const script: FakeScript = (request): FakeReply => {
      if (isTitleRequest(request)) return { text: "Lookup chat" };
      const turn = turnOf(request);
      if (turn === "search") {
        return calledTool(request)
          ? { text: "searched the nodes" }
          : {
              toolCalls: [
                {
                  name: "cs_workflow_node_search",
                  arguments: { query: "KSampler", reason: "find the sampler" },
                },
              ],
            };
      }
      if (turn === "describe") {
        return calledTool(request)
          ? { text: "described the node" }
          : {
              toolCalls: [
                {
                  name: "cs_workflow_node",
                  arguments: { class: "KSampler", reason: "read its inputs" },
                },
              ],
            };
      }
      if (turn === "files") {
        return calledTool(request)
          ? { text: "listed the files" }
          : {
              toolCalls: [
                {
                  name: "cs_workflow_model_files",
                  arguments: { folder: "checkpoints", reason: "see what is there" },
                },
              ],
            };
      }
      if (turn === "import") {
        return calledTool(request)
          ? { text: "proposed the import" }
          : {
              toolCalls: [
                { name: WORKFLOW_IMPORT_RUN_TOOL, arguments: { run, reason: "keep it" } },
              ],
            };
      }
      return { text: "plain reply" };
    };

    await withChat(
      script,
      async ({ llm, page }) => {
        const project = await createProject(page);
        const chat = visibleChat(page);
        /** Every answer the page or the agent got, to look for the key at the end. */
        const seen: string[] = [];

        // No server: none of the lookup tools.
        await send(page, "cs-turn:before hello");
        await seeText(chat, "plain reply");
        await waitIdle(page);
        const [before] = agentRequests(llm, "before");
        if (before === undefined) throw new Error("The turn made no request.");
        for (const tool of [...WORKFLOW_LOOKUP_TOOLS, WORKFLOW_IMPORT_RUN_TOOL]) {
          expect(before.tools).not.toContain(tool);
        }

        // A local server that wants a key, registered with it.
        const saved = await postJson<unknown>(page, SERVER_ROUTES.save, {
          draft: { name: SERVER_NAME, kind: "local", base_url: comfy.url, secrets: { key: KEY } },
        });
        expect(saved.status).toBe(200);
        seen.push(JSON.stringify(saved.body));
        await expect.poll(async () => (await catalogOf(page)).length, { timeout: 10_000 }).toBe(1);

        // A read in a turn: the tools are offered and the answer comes back to the model.
        await send(page, "cs-turn:search find the sampler");
        await seeText(chat, "searched the nodes");
        await waitIdle(page);
        const [offered, answered] = agentRequests(llm, "search");
        if (offered === undefined || answered === undefined) {
          throw new Error("The turn made no request.");
        }
        expect(offered.tools).toEqual(
          expect.arrayContaining([...WORKFLOW_LOOKUP_TOOLS, WORKFLOW_IMPORT_RUN_TOOL]),
        );
        const searchResult = answered.messages.at(-1)?.text ?? "";
        expect(searchResult).toContain("KSampler");
        seen.push(searchResult);

        // The server repeats its key in every node's name and description and in a file name: the answers of the
        // reads come without it, with the place where it stood marked.
        await send(page, "cs-turn:describe read the sampler");
        await seeText(chat, "described the node");
        await waitIdle(page);
        const described = agentRequests(llm, "describe").at(-1)?.messages.at(-1)?.text ?? "";
        expect(described).toContain("Sent with [redacted]");
        seen.push(described);
        await send(page, "cs-turn:files list the checkpoints");
        await seeText(chat, "listed the files");
        await waitIdle(page);
        const filesListed = agentRequests(llm, "files").at(-1)?.messages.at(-1)?.text ?? "";
        expect(filesListed).toContain("echo-[redacted].safetensors");
        seen.push(filesListed);

        // A run the server remembers: the user runs a workflow on it.
        const fox = await importWorkflow(page, project.id, SAMPLER_GRAPH, "fox");
        const started = await startRun(page, project.id, { workflow: fox });
        expect(started.status).toBe(200);
        const ended = await waitEnded(page, project.id, started.body.id);
        expect(ended.status).toBe("done");

        const listed = await getJson<ServerRunsAnswer>(
          page,
          `${LOOKUP_ROUTES.serverRuns}?project=${project.id}`,
        );
        seen.push(JSON.stringify(listed.body));
        expect(listed.status).toBe(200);
        if (!listed.body.supported || !listed.body.ok) throw new Error("The runs were not listed.");
        const [latest] = listed.body.runs;
        if (latest === undefined) throw new Error("The server lists no run.");
        expect(latest).toMatchObject({
          imported: null,
          classes: expect.arrayContaining(["KSampler"]),
        });
        run = latest.run;

        // The agent's import is a proposal; nothing is made until the user accepts it.
        const workflowsBefore = Object.keys(
          (await stateOf(page, project.id)).components.workflow.items,
        );
        await send(page, "cs-turn:import keep that run");
        await seeText(chat, "proposed the import");
        await waitIdle(page);
        const importResult = agentRequests(llm, "import").at(-1)?.messages.at(-1)?.text ?? "";
        expect(importResult).toMatch(/^proposed \S+: the call of cs_workflow_import_run waits/);
        seen.push(importResult);
        const proposed = await stateOf(page, project.id);
        expect(Object.keys(proposed.components.workflow.items)).toEqual(workflowsBefore);
        const proposal = Object.values(proposed.components.proj.proposals).find(
          (candidate) => candidate.status === "pending",
        );
        if (proposal === undefined) throw new Error("There is no pending proposal.");
        const decided = await postJson<{ result?: { record?: WireRecord } }>(
          page,
          "/api/cs/proposal/decide",
          { project: project.id, proposal: proposal.id, decision: "accept", surface: "view" },
        );
        expect(decided.status).toBe(200);
        const accepted = await stateOf(page, project.id);
        const made = Object.keys(accepted.components.workflow.items).filter(
          (id) => !workflowsBefore.includes(id),
        );
        expect(made).toHaveLength(1);
        const relisted = await getJson<ServerRunsAnswer>(
          page,
          `${LOOKUP_ROUTES.serverRuns}?project=${project.id}&limit=5`,
        );
        expect(relisted.body).toMatchObject({ supported: true, ok: true });
        expect(
          relisted.body.supported && relisted.body.ok ? relisted.body.runs[0]?.imported : null,
        ).toBe(made[0]);

        // The user's import makes a workflow at once.
        const direct = await postJson<WireRecord>(page, "/api/cs/operation", {
          project: project.id,
          operation: "workflow.import_run",
          params: { run, name: "Mine" },
          surface: "view",
        });
        expect(direct).toMatchObject({ status: 200, body: { status: "done", actor: "user" } });

        // The candidates of a workflow's fields.
        const candidates = await getJson<CandidatesAnswer>(
          page,
          `${LOOKUP_ROUTES.candidates}?project=${project.id}&workflow=${fox}`,
        );
        seen.push(JSON.stringify(candidates.body));
        expect(candidates.status).toBe(200);
        expect(candidates.body.catalog).toBe(true);
        expect(candidates.body.candidates).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ node: "3", input: "cfg", class_type: "KSampler" }),
          ]),
        );

        // Readiness: a class the server lacks, a checkpoint it lacks, families and a family warning.
        const flux = await importWorkflow(page, project.id, FLUX_GRAPH, "flux");
        const readiness = await getJson<ReadinessAnswer>(
          page,
          `${LOOKUP_ROUTES.readiness}?project=${project.id}&workflow=${flux}`,
        );
        seen.push(JSON.stringify(readiness.body));
        expect(readiness.status).toBe(200);
        expect(readiness.body).toMatchObject({ ok: true, ready: false });
        if (readiness.body.target === null || !readiness.body.ok) throw new Error("Not checked.");
        expect(readiness.body.missing_nodes).toContain("CsTestMissingNode");
        expect(readiness.body.missing_models).toEqual(
          expect.arrayContaining([
            { node: "4", input: "ckpt_name", file: "cs-test-flux1-made-up.safetensors" },
          ]),
        );
        expect(readiness.body.families).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ node: "4", family: "flux1", evidence: "filename" }),
            expect.objectContaining({ node: "41", family: "sdxl", evidence: "metadata" }),
          ]),
        );
        expect(readiness.body.warnings.some((line) => line.startsWith("node 3.cfg: "))).toBe(true);

        // A run of a graph whose values do not suit its family carries the warning in its report.
        const fluxRun = await importWorkflow(
          page,
          project.id,
          { ...SAMPLER_GRAPH, "4": FLUX_GRAPH["4"] },
          "flux-run",
        );
        const warnedRun = await startRun(page, project.id, { workflow: fluxRun });
        expect(warnedRun.status).toBe(200);
        const warnedEnd = await waitEnded(page, project.id, warnedRun.body.id);
        expect(warnedEnd.status).toBe("done");
        // `WireRecord` names only the report's runs; the warnings are read by key.
        const warnings: unknown = Reflect.get(warnedEnd.report ?? {}, "warnings");
        expect(warnings).toEqual(
          expect.arrayContaining([expect.stringMatching(/^node 3\.cfg: .*FLUX\.1/)]),
        );

        // A bad query and an unknown workflow are refusals.
        const bad = await getJson<{ code: string }>(
          page,
          `${LOOKUP_ROUTES.serverRuns}?project=${project.id}&limit=0`,
        );
        expect(bad).toMatchObject({ status: 400, body: { code: "invalid_params" } });
        const unknown = await getJson<{ code: string }>(
          page,
          `${LOOKUP_ROUTES.readiness}?project=${project.id}&workflow=nope`,
        );
        expect(unknown).toMatchObject({ status: 404, body: { code: "unknown_workflow" } });

        // The key went to the server and nowhere else.
        expect(comfy.seen.some((headers) => headers.authorization === `Bearer ${KEY}`)).toBe(true);
        seen.push(JSON.stringify(await stateOf(page, project.id)));
        seen.push(JSON.stringify(llm.requests));
        for (const text of seen) expect(text).not.toContain(KEY);
      },
      { patches: [timingPatch()] },
    );
  } finally {
    await comfy.close();
  }
}, 120_000);

/** The fake model of the real-server case: one turn searches the nodes, one lists the checkpoints. */
const realServerScript: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) return { text: "Real lookups" };
  const turn = turnOf(request);
  if (turn === "nodes") {
    return calledTool(request)
      ? { text: "searched the real nodes" }
      : {
          toolCalls: [
            {
              name: "cs_workflow_node_search",
              arguments: { query: "EmptyImage", reason: "find the node" },
            },
          ],
        };
  }
  if (turn === "files") {
    return calledTool(request)
      ? { text: "listed the real files" }
      : {
          toolCalls: [
            {
              name: "cs_workflow_model_files",
              arguments: { folder: "checkpoints", limit: 5, reason: "see what is there" },
            },
          ],
        };
  }
  return { text: "plain reply" };
};

test.skipIf(REAL_SERVER === "")(
  "the lookups read a real ComfyUI server's nodes, model files and run history",
  async () => {
    await withChat(realServerScript, async ({ llm, page }) => {
      const project = await createProject(page);
      const chat = visibleChat(page);
      await registerServer(page, REAL_SERVER, "Real server");
      await expect.poll(async () => (await catalogOf(page)).length, { timeout: 15_000 }).toBe(1);

      // The agent's reads. The results are checked by shape; the file names are not printed.
      await send(page, "cs-turn:nodes find a node");
      await seeText(chat, "searched the real nodes");
      await waitIdle(page);
      const nodes = agentRequests(llm, "nodes").at(-1)?.messages.at(-1)?.text ?? "";
      expect(nodes.includes('"class":"EmptyImage"')).toBe(true);
      await send(page, "cs-turn:files list the checkpoints");
      await seeText(chat, "listed the real files");
      await waitIdle(page);
      const files = agentRequests(llm, "files").at(-1)?.messages.at(-1)?.text ?? "";
      expect(/"folder":"checkpoints","total":\d+/.test(files)).toBe(true);

      // A workflow of two built-in nodes is ready there, with its candidates told from the node catalog.
      const workflow = await importWorkflow(page, project.id, EMPTY_GRAPH, "empty");
      const readiness = await getJson<ReadinessAnswer>(
        page,
        `${LOOKUP_ROUTES.readiness}?project=${project.id}&workflow=${workflow}`,
      );
      expect(readiness.status).toBe(200);
      expect(readiness.body).toMatchObject({ ok: true, ready: true, missing_nodes: [] });
      const candidates = await getJson<CandidatesAnswer>(
        page,
        `${LOOKUP_ROUTES.candidates}?project=${project.id}&workflow=${workflow}`,
      );
      expect(candidates.body.catalog).toBe(true);
      expect(
        candidates.body.candidates.map((candidate) => `${candidate.node}.${candidate.input}`),
      ).toEqual(expect.arrayContaining(["1.width", "1.height"]));

      // The run it makes is in the server's history and becomes a workflow.
      const started = await startRun(page, project.id, { workflow });
      expect(started.status).toBe(200);
      expect((await waitEnded(page, project.id, started.body.id)).status).toBe("done");
      const listed = await getJson<ServerRunsAnswer>(
        page,
        `${LOOKUP_ROUTES.serverRuns}?project=${project.id}&limit=50`,
      );
      expect(listed.status).toBe(200);
      if (!listed.body.supported || !listed.body.ok) throw new Error("The runs were not listed.");
      const ours = listed.body.runs.find((item) => item.classes.includes("EmptyImage"));
      if (ours === undefined) throw new Error("The server's history has no run of the graph.");
      const imported = await postJson<WireRecord>(page, "/api/cs/operation", {
        project: project.id,
        operation: "workflow.import_run",
        params: { run: ours.run, name: "From the real server" },
        surface: "view",
      });
      expect(imported).toMatchObject({ status: 200, body: { status: "done", actor: "user" } });
    });
  },
  120_000,
);
