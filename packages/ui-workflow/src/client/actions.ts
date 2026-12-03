// What the workflow view does to the project: operation calls, one upload and two reads of other
// projects, through the shell's service. This module sees the service's face only, so its tests
// run on a hand-made one.

import { ASSET_ROUTES } from "@cs/asset/types";
import { GEN_OPERATIONS } from "@cs/generation/types";
import type { RunCall, ShellService } from "@cs/ui-shell/service";
import { LOOKUP_OPERATIONS, LOOKUP_ROUTES } from "@cs/workflow/lookup-wire";
import { WORKFLOW_OPERATIONS } from "@cs/workflow/types";
import type { LookupResult, RunRequest, WorkflowActions } from "./contract.ts";
import { GENERATION_VIEW_ID } from "./ids.ts";
import {
  notesOf,
  parseCandidates,
  parseReadiness,
  parseServerRuns,
  parseServerSaved,
  savedName,
} from "./lookups.ts";
import { foreignWorkflows, projectChoices } from "./model.ts";
import { declareErrorSentence, strings } from "./strings.ts";

/** The part of the shell's service the view's actions use. */
export type WorkflowShell = Pick<
  ShellService,
  "api" | "project" | "reportFailure" | "cite" | "openView"
>;

/** The input role of `workflow.create`: the uploaded graph file. */
const FILE_ROLE = "file";
/** The route that lists the projects. */
const PROJECTS_ROUTE = "/api/cs/projects";
/** The route that reads one project's state. */
const STATE_ROUTE = "/api/cs/state";

/**
 * @param value - an upload answer.
 * @returns the staged asset id when the answer has one.
 */
function stagedAsset(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("asset" in value)) return null;
  const { asset } = value;
  return typeof asset === "string" && asset !== "" ? asset : null;
}

/**
 * @param request - a run.
 * @returns the call of `gen.run` the request stands for.
 */
function runCall(request: RunRequest): RunCall {
  return {
    operation: GEN_OPERATIONS.run,
    params: request.params,
    inputs: request.inputs,
    intent: strings.intents.run(request.name),
  };
}

/**
 * @param error - what a read threw.
 * @returns the sentence to show; null when the host has no such route (404) or sent none.
 */
function lookupMessage(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  if ("status" in error && error.status === 404) return null;
  return error instanceof Error && error.message !== "" ? error.message : null;
}

/**
 * Make the view's actions.
 * @param shell - the shell's service, or a fake of the part used.
 * @returns the actions.
 */
export function createWorkflowActions(shell: WorkflowShell): WorkflowActions {
  /**
   * @param call - an operation call.
   * @returns the record id; null after a failure, which was reported to the shell.
   */
  const run = async (call: RunCall): Promise<string | null> => {
    try {
      const record = await shell.api.run(call);
      return record.id;
    } catch (error) {
      shell.reportFailure(error);
      return null;
    }
  };

  const importFile: WorkflowActions["importFile"] = async (file) => {
    const { projectId, sessionId } = shell.project.getSnapshot();
    if (projectId === null) {
      shell.reportFailure(new Error(strings.failures.noProject));
      return null;
    }
    try {
      // The project is named, so the bytes go to the project that took the file.
      const answer = await shell.api.upload(
        ASSET_ROUTES.stage,
        {
          project: projectId,
          session: sessionId ?? undefined,
          name: file.name,
          mime: file.type === "" ? "application/octet-stream" : file.type,
        },
        file,
      );
      const asset = stagedAsset(answer);
      if (asset === null) throw new Error(strings.failures.uploadAnswer);
      // The call runs on the project that is open now: stop when the user left it.
      if (shell.project.getSnapshot().projectId !== projectId) return null;
      const record = await shell.api.run({
        operation: WORKFLOW_OPERATIONS.create,
        params: {},
        inputs: [{ role: FILE_ROLE, ref: asset }],
        intent: strings.intents.importFile(file.name),
      });
      return record.id;
    } catch (error) {
      const reason = error instanceof Error ? error.message : strings.failures.unknown;
      shell.reportFailure(new Error(strings.failures.upload(file.name, reason)));
      return null;
    }
  };

  const update: WorkflowActions["update"] = async (entry, change) => {
    const params: Record<string, unknown> = { workflow: entry.id };
    if (change.name !== undefined) params["name"] = change.name;
    if (change.description !== undefined) params["description"] = change.description;
    if (change.fields !== undefined) params["fields"] = change.fields;
    if (change.target !== undefined) params["target"] = change.target;
    const name = change.name ?? entry.name;
    const intent =
      change.target !== undefined
        ? strings.intents.target(name)
        : change.fields !== undefined
          ? strings.intents.fields(name)
          : change.name !== undefined && change.description === undefined
            ? strings.intents.rename(name)
            : change.description !== undefined && change.name === undefined
              ? strings.intents.describe(name)
              : strings.intents.update(name);
    try {
      const record = await shell.api.run({
        operation: WORKFLOW_OPERATIONS.update,
        params,
        intent,
      });
      return { record: record.id, updatedAt: record.created_at };
    } catch (error) {
      shell.reportFailure(error);
      return null;
    }
  };

  const remove: WorkflowActions["remove"] = async (entry) =>
    (await run({
      operation: WORKFLOW_OPERATIONS.delete,
      params: { workflow: entry.id },
      intent: strings.intents.remove(entry.name),
    })) !== null;

  const copyFrom: WorkflowActions["copyFrom"] = (project, workflow, name) =>
    run({
      operation: WORKFLOW_OPERATIONS.copy,
      params: { project, workflow },
      intent: strings.intents.copy(name),
    });

  const projects: WorkflowActions["projects"] = async () => {
    try {
      const answer = await shell.api.get(PROJECTS_ROUTE);
      const choices = projectChoices(answer, shell.project.getSnapshot().projectId);
      if (choices === null) throw new Error(strings.failures.unreadable);
      return choices;
    } catch (error) {
      shell.reportFailure(error);
      return null;
    }
  };

  const workflowsOf: WorkflowActions["workflowsOf"] = async (project) => {
    try {
      const answer = await shell.api.get(STATE_ROUTE, { project });
      const found = foreignWorkflows(answer);
      if (found === null) throw new Error(strings.failures.unreadable);
      return found;
    } catch (error) {
      shell.reportFailure(error);
      return null;
    }
  };

  const startRun: WorkflowActions["startRun"] = async (request) => {
    // The view API runs a call on the project that is open when the call starts: the run goes
    // only where the check was made.
    const project = shell.project.getSnapshot().projectId;
    try {
      const problems = await shell.api.check(runCall(request));
      if (problems.length > 0) return { kind: "refused", problems };
      if (shell.project.getSnapshot().projectId !== project) return null;
      const record = await shell.api.run(runCall(request));
      return { kind: "started", run: { record: record.id, name: request.name } };
    } catch (error) {
      shell.reportFailure(error);
      return null;
    }
  };

  /**
   * Read a lookup route of the open project. A failure is a result, not a toast.
   * @param path - the route.
   * @param query - its query besides the project.
   * @param parse - reads the answer.
   * @returns what the read came to.
   */
  const lookup = async <T>(
    path: string,
    query: Readonly<Record<string, string | undefined>>,
    parse: (answer: unknown) => T | null,
  ): Promise<LookupResult<T>> => {
    const project = shell.project.getSnapshot().projectId;
    if (project === null) return { ok: false, message: null };
    try {
      const value = parse(await shell.api.get(path, { project, ...query }));
      return value === null ? { ok: false, message: null } : { ok: true, value };
    } catch (error) {
      return { ok: false, message: lookupMessage(error) };
    }
  };

  const candidates: WorkflowActions["candidates"] = (workflow) =>
    lookup(LOOKUP_ROUTES.candidates, { workflow }, parseCandidates);

  const serverRuns: WorkflowActions["serverRuns"] = (target) =>
    lookup(
      LOOKUP_ROUTES.serverRuns,
      target === null ? {} : { provider: target.provider, target: target.target },
      parseServerRuns,
    );

  const readiness: WorkflowActions["readiness"] = (workflow, target) =>
    lookup(
      LOOKUP_ROUTES.readiness,
      {
        workflow,
        ...(target === null ? {} : { provider: target.provider, target: target.target }),
      },
      parseReadiness,
    );

  const declareFamily: WorkflowActions["declareFamily"] = async (request) => {
    const project = shell.project.getSnapshot().projectId;
    if (project === null) return { kind: "failed", message: strings.failures.noProject };
    try {
      await shell.api.post(LOOKUP_ROUTES.declareFamily, {
        project,
        provider: request.target.provider,
        target: request.target.target,
        folder: request.folder,
        file: request.file,
        family: request.family,
      });
      return { kind: "done" };
    } catch (error) {
      const code =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof error.code === "string"
          ? error.code
          : null;
      return { kind: "failed", message: declareErrorSentence(code) };
    }
  };

  const importRun: WorkflowActions["importRun"] = (params) =>
    run({
      operation: LOOKUP_OPERATIONS.importRun,
      // The contract type is an interface: spread it into a plain record for the call.
      params: { ...params },
      intent: strings.intents.importRun(params.name ?? params.run.slice(0, 8)),
    });

  const serverSaved: WorkflowActions["serverSaved"] = (target) =>
    lookup(
      LOOKUP_ROUTES.serverSaved,
      target === null ? {} : { provider: target.provider, target: target.target },
      parseServerSaved,
    );

  const importSaved: WorkflowActions["importSaved"] = async (params) => {
    try {
      const record = await shell.api.run({
        operation: LOOKUP_OPERATIONS.importSaved,
        params: { ...params },
        intent: strings.intents.importSaved(params.name ?? savedName(params.path)),
      });
      return { kind: "done", id: record.id, notes: notesOf(record.report) };
    } catch (error) {
      // Not a toast: the dialog shows the sentence and stays open.
      const message =
        error instanceof Error && error.message !== "" ? error.message : strings.failures.unknown;
      return { kind: "failed", message };
    }
  };

  return {
    importFile,
    update,
    remove,
    copyFrom,
    projects,
    workflowsOf,
    startRun,
    candidates,
    serverRuns,
    readiness,
    declareFamily,
    importRun,
    serverSaved,
    importSaved,
    cite: (id, name) => {
      shell.cite({ kind: "workflow", id, label: name });
    },
    openBatch: (recordId) => {
      shell.openView(GENERATION_VIEW_ID, { recordId });
    },
  };
}
