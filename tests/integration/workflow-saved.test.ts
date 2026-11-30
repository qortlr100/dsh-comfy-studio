// Workflows saved on a ComfyUI server (stage 4-5, docs/archive/PLAN_4-5.md) on a real dsh with our bundle, the fake
// model for the agent's turns and the fake ComfyUI server (comfy-fake.ts), registered with a key: the view route lists
// the server's library, the user's import converts a saved UI-format document (a subgraph, a bypassed node) into a
// template that runs, a document that cannot be converted is refused with the reason, the agent lists the library with
// its read tool and its import is a proposal that makes a workflow once accepted, and the server's key shows up
// nowhere the agent or the page can read.
//
// One more case runs only with CS_TEST_COMFY_URL, the address of a real ComfyUI server (never written here): it lists
// that server's own saved workflows and imports them. It asserts shapes and counts only and prints none of the
// server's names.

import { afterEach, expect, test } from "vitest";
import type { FakeReply, FakeRequest, FakeScript } from "../harness/llm.ts";
import { SERVER_ROUTES } from "../../packages/comfy-servers/src/types.ts";
import { LOOKUP_ROUTES } from "../../packages/workflow/src/lookup-wire.ts";
import type { ServerSavedAnswer } from "../../packages/workflow/src/lookup-wire.ts";
import {
  WORKFLOW_IMPORT_SAVED_TOOL,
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
import {
  FAKE_SAVED_BROKEN,
  FAKE_SAVED_SUBGRAPH,
  defaultSavedWorkflows,
  startFakeComfy,
} from "./comfy-fake.ts";
import {
  SERVER_NAME,
  catalogOf,
  getJson,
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
const KEY = "cs-test-saved-key-8c41e7";

/** A saved workflow whose text carries the key, as a server that knows the key could answer. */
const KEYED = "keyed/with-key.json";

/** Whether the turn has had a tool's result already. */
function calledTool(request: FakeRequest): boolean {
  const start = request.messages.findLastIndex(
    (message) => message.role === "user" && message.text.startsWith("cs-turn:"),
  );
  return request.messages.slice(start + 1).some((message) => message.role === "tool");
}

/** A record of the operation route, with the report read by key. */
type SavedRecord = WireRecord & { report?: Record<string, unknown> };

/** Run `workflow.import_saved` as the user. */
function importSaved(
  page: Parameters<typeof postJson>[0],
  project: string,
  params: Record<string, unknown>,
) {
  return postJson<SavedRecord>(page, "/api/cs/operation", {
    project,
    operation: "workflow.import_saved",
    params,
    surface: "view",
  });
}

const script: FakeScript = (request): FakeReply => {
  if (isTitleRequest(request)) return { text: "Saved chat" };
  const turn = turnOf(request);
  if (turn === "list") {
    return calledTool(request)
      ? { text: "listed the saved workflows" }
      : {
          toolCalls: [
            {
              name: "cs_workflow_server_saved",
              arguments: { query: "SUBGRAPH", reason: "find the saved workflow" },
            },
          ],
        };
  }
  if (turn === "import") {
    return calledTool(request)
      ? { text: "proposed the import" }
      : {
          toolCalls: [
            {
              name: WORKFLOW_IMPORT_SAVED_TOOL,
              arguments: { path: FAKE_SAVED_SUBGRAPH, name: "Agent pick", reason: "keep it" },
            },
          ],
        };
  }
  return { text: "plain reply" };
};

test("a workflow saved on the server is listed, converted and imported", async () => {
  const library = defaultSavedWorkflows();
  // A document that names the key in a node's title: the title goes into the graph and into the field labels.
  const source: unknown = library.get(FAKE_SAVED_SUBGRAPH);
  if (typeof source !== "object" || source === null) throw new Error("The fake has no document.");
  const nodes: unknown = Reflect.get(source, "nodes");
  if (!Array.isArray(nodes)) throw new Error("The fake's document has no nodes.");
  library.set(KEYED, {
    ...source,
    nodes: nodes.map((node: unknown) => ({ ...Object(node), title: `Titled ${KEY}` })),
  });
  const comfy = await startFakeComfy({ steps: 2, stepDelayMs: 20, savedWorkflows: library });
  comfy.key = KEY;
  try {
    await withChat(
      script,
      async ({ llm, page }) => {
        const project = await createProject(page);
        const chat = visibleChat(page);
        /** Every answer the page or the agent got, to look for the key at the end. */
        const seen: string[] = [];

        const saved = await postJson<unknown>(page, SERVER_ROUTES.save, {
          draft: { name: SERVER_NAME, kind: "local", base_url: comfy.url, secrets: { key: KEY } },
        });
        expect(saved.status).toBe(200);
        await expect.poll(async () => (await catalogOf(page)).length, { timeout: 10_000 }).toBe(1);

        // The view's listing.
        const listed = await getJson<ServerSavedAnswer>(
          page,
          `${LOOKUP_ROUTES.serverSaved}?project=${project.id}`,
        );
        seen.push(JSON.stringify(listed.body));
        expect(listed.status).toBe(200);
        if (!listed.body.supported || !listed.body.ok) throw new Error("Nothing was listed.");
        expect(listed.body.total).toBe(3);
        expect(listed.body.workflows.map((item) => item.path).toSorted()).toEqual(
          [FAKE_SAVED_BROKEN, FAKE_SAVED_SUBGRAPH, KEYED].toSorted(),
        );
        for (const item of listed.body.workflows) {
          expect(typeof item.bytes).toBe("number");
          expect(item.modified_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        }

        // The user's import: the subgraph is opened, the bypassed node is left out, and the template runs.
        const imported = await importSaved(page, project.id, { path: FAKE_SAVED_SUBGRAPH });
        seen.push(JSON.stringify(imported.body));
        expect(imported).toMatchObject({ status: 200, body: { status: "done", actor: "user" } });
        expect(imported.body.report).toMatchObject({
          name: "subgraph",
          nodes: 2,
          path: FAKE_SAVED_SUBGRAPH,
        });
        const notes = imported.body.report?.["notes"];
        expect(notes).toEqual([expect.stringContaining("bypass된 노드 1개")]);
        const state = await stateOf(page, project.id);
        const made = Object.values(state.components.workflow.items).find(
          (item) => item.name === "subgraph",
        );
        if (made === undefined) throw new Error("The import made no workflow.");
        const started = await startRun(page, project.id, { workflow: made.id });
        expect(started.status).toBe(200);
        const ended = await waitEnded(page, project.id, started.body.id);
        expect(ended.status).toBe("done");
        // The graph the server got: the inner node under the instance's ID, with the value typed into the instance.
        const sent = comfy.prompts.at(-1)?.graph;
        expect(sent?.["2:5"]).toMatchObject({
          class_type: "EmptyImage",
          inputs: { width: 96, height: 64 },
        });
        expect(sent?.["4"]).toMatchObject({
          class_type: "SaveImage",
          inputs: { images: ["2:5", 0] },
        });
        expect(Object.keys(sent ?? {}).toSorted()).toEqual(["2:5", "4"]);

        // What cannot be converted is refused with the reason, and makes nothing.
        const before = Object.keys((await stateOf(page, project.id)).components.workflow.items);
        const broken = await importSaved(page, project.id, { path: FAKE_SAVED_BROKEN });
        seen.push(JSON.stringify(broken.body));
        expect(broken.body).toMatchObject({ status: "failed", error: { code: "cannot_convert" } });
        expect(broken.body.error?.message).toContain("CsTestNoSuchNode");
        const gone = await importSaved(page, project.id, { path: "demo/gone.json" });
        expect(gone.body).toMatchObject({ status: "failed", error: { code: "saved_not_found" } });
        // A path that leaves the library is refused before a record is written, and is not sent to the server.
        const asked = comfy.seen.length;
        for (const path of ["../outside.json", "demo%2F..%2F..%2Fsettings.json", "/etc/x.json"]) {
          const outside = await importSaved(page, project.id, { path });
          expect(outside).toMatchObject({ status: 400, body: { code: "invalid_params" } });
        }
        expect(comfy.seen.length).toBe(asked);
        expect(Object.keys((await stateOf(page, project.id)).components.workflow.items)).toEqual(
          before,
        );

        // The agent reads the library with its tool.
        await send(page, "cs-turn:list what is saved");
        await seeText(chat, "listed the saved workflows");
        await waitIdle(page);
        const listing = agentRequests(llm, "list").at(-1)?.messages.at(-1)?.text ?? "";
        seen.push(listing);
        expect(listing).toContain(FAKE_SAVED_SUBGRAPH);
        expect(listing).not.toContain(FAKE_SAVED_BROKEN);

        // The agent's import is a proposal; the workflow is made when the user accepts it.
        await send(page, "cs-turn:import keep that one");
        await seeText(chat, "proposed the import");
        await waitIdle(page);
        const result = agentRequests(llm, "import").at(-1)?.messages.at(-1)?.text ?? "";
        seen.push(result);
        expect(result).toMatch(/^proposed \S+: the call of cs_workflow_import_saved waits/);
        const proposed = await stateOf(page, project.id);
        expect(Object.keys(proposed.components.workflow.items)).toEqual(before);
        const proposal = Object.values(proposed.components.proj.proposals).find(
          (candidate) => candidate.status === "pending",
        );
        if (proposal === undefined) throw new Error("There is no pending proposal.");
        const decided = await postJson<unknown>(page, "/api/cs/proposal/decide", {
          project: project.id,
          proposal: proposal.id,
          decision: "accept",
          surface: "view",
        });
        expect(decided.status).toBe(200);
        const accepted = await stateOf(page, project.id);
        expect(
          Object.values(accepted.components.workflow.items).map((item) => item.name),
        ).toContain("Agent pick");

        // A document that carries the key: the template is made without it.
        const withKey = await importSaved(page, project.id, { path: KEYED, name: "Keyed" });
        seen.push(JSON.stringify(withKey.body));
        expect(withKey.body).toMatchObject({ status: "done" });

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

test.skipIf(REAL_SERVER === "")(
  "the saved workflows of a real ComfyUI server are listed and imported",
  async () => {
    await withChat(
      () => ({ text: "plain reply" }),
      async ({ page }) => {
        const project = await createProject(page);
        await registerServer(page, REAL_SERVER, "Real server");
        await expect.poll(async () => (await catalogOf(page)).length, { timeout: 15_000 }).toBe(1);

        const listed = await getJson<ServerSavedAnswer>(
          page,
          `${LOOKUP_ROUTES.serverSaved}?project=${project.id}`,
        );
        expect(listed.status).toBe(200);
        if (!listed.body.supported || !listed.body.ok) throw new Error("Nothing was listed.");
        // A server whose library is empty has nothing to convert; the listing is all this case can see then.
        const paths = listed.body.workflows.slice(0, 25).map((item) => item.path);
        let done = 0;
        const refused: string[] = [];
        for (const [index, path] of paths.entries()) {
          const imported = await importSaved(page, project.id, {
            path,
            name: `Saved ${String(index + 1)}`,
          });
          if (imported.body.status === "done") done += 1;
          else refused.push(imported.body.error?.code ?? "no code");
        }
        // The counts are the result; the names stay on the server.
        process.stderr.write(
          `saved workflows: ${String(listed.body.total)} listed, ${String(paths.length)} tried, ` +
            `${String(done)} imported, refused: ${refused.join(", ") || "none"}\n`,
        );
        // A refusal is a document the converter says it cannot convert, never a crash or a broken graph.
        for (const code of refused) expect(code).toBe("cannot_convert");
        if (paths.length > 0) expect(done).toBeGreaterThan(0);
        const state = await stateOf(page, project.id);
        expect(Object.keys(state.components.workflow.items)).toHaveLength(done);
      },
    );
  },
  180_000,
);
