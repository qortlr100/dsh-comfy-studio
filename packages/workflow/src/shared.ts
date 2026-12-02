/**
 * Shared library adapter and operations (`workflow.import_shared`, `workflow.sync_shared`) for
 * `@cs/workflow`. Registered by `CsWorkflow` whenever `ctx.csLibrary` is mounted. Keeps graph
 * blobs self-contained inside each project's asset store while tracking `shared_id` and
 * `shared_rev`.
 *
 * The design is `docs/PLAN_5-4.md`.
 *
 * @module @cs/workflow/shared
 */
import type CsLibrary from "@cs/library";
import { LibraryError, SHA256_RE, type LibraryItem, type LibraryKindProvider } from "@cs/library";
import type { ApiGraph, WorkflowParam } from "@cs/comfy/workflow";
import { workflowParamSchema } from "@cs/comfy/workflow";
import { OperationFailure, ProjectError, type OperationSpec } from "@cs/project";
import type { AssetId, ProjectId, ProjectRecord, ProjectState } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { z as zod } from "zod";
import {
  canonicalGraph,
  checkDescription,
  checkFields,
  checkName,
  readGraph,
  trimField,
} from "./files.ts";
import {
  BASE,
  WORKFLOW_PARAM,
  parseParams,
  recordId,
  sliceOf,
  requireItem,
  targetSchema,
} from "./operations.ts";
import { latestWorkflowRecord } from "./reducer.ts";
import { OPERATION_LABELS } from "./strings.ts";
import {
  WORKFLOW_LIMITS,
  WORKFLOW_OPERATIONS,
  type WorkflowItem,
  type WorkflowMadeReport,
  type WorkflowSyncReport,
  type WorkflowTarget,
} from "./types.ts";

/** Subset of `CsLibrary` used by shared workflow provider/operations. */
export type WorkflowLibraryClient = Pick<CsLibrary, "get" | "require" | "hasBlob" | "readBlob">;

/** Host dependencies for extracting a project's workflow into `@cs/library`. */
export interface WorkflowLibraryProviderDeps {
  read(asset: AssetId): Uint8Array;
  stateOf(project: ProjectId): ProjectState;
}

/** Host dependencies for `workflow.import_shared` and `workflow.sync_shared`. */
export interface SharedWorkflowDeps {
  library(): WorkflowLibraryClient;
}

const payloadSchema = zod.object({
  graph_blob: zod.string().regex(SHA256_RE),
  fields: zod.array(workflowParamSchema).max(WORKFLOW_LIMITS.fields),
  nodes: zod.number().int().nonnegative(),
  description: zod.string(),
  target: targetSchema.nullable().optional(),
});

const importSharedParams = zod.object({
  shared_id: zod.string().min(1),
  name: zod.string().optional(),
  description: zod.string().optional(),
  target: targetSchema.nullable().optional(),
  shared_name: zod.string().optional(),
});

const workflowSyncBaseSchema = zod.object({
  name: zod.string().optional(),
  description: zod.string().optional(),
  target: targetSchema.nullable().optional(),
  fields: zod.array(workflowParamSchema).max(WORKFLOW_LIMITS.fields).optional(),
});

const syncSharedParams = zod.object({
  workflow: recordId,
  keep_local_name: zod.boolean().optional(),
  shared_name: zod.string().optional(),
  base: workflowSyncBaseSchema.optional(),
});

type WorkflowSyncBase = zod.infer<typeof workflowSyncBaseSchema>;

function sameTarget(a: WorkflowTarget | null, b: WorkflowTarget | null): boolean {
  if (a === null || b === null) return a === b;
  return a.provider === b.provider && a.target === b.target;
}

function sameParamField(a: WorkflowParam, b: WorkflowParam): boolean {
  if (
    a.id !== b.id ||
    a.nodeId !== b.nodeId ||
    a.input !== b.input ||
    a.label !== b.label ||
    a.type !== b.type ||
    a.default !== b.default ||
    a.multiline !== b.multiline ||
    a.min !== b.min ||
    a.max !== b.max ||
    a.step !== b.step
  ) {
    return false;
  }
  const aOpts = a.options ?? [];
  const bOpts = b.options ?? [];
  return aOpts.length === bOpts.length && aOpts.every((opt, index) => opt === bOpts[index]);
}

function sameFields(a: readonly WorkflowParam[], b: readonly WorkflowParam[]): boolean {
  return (
    a.length === b.length &&
    a.every((field, index) => {
      const other = b[index];
      return other !== undefined && sameParamField(field, other);
    })
  );
}

interface WorkflowSyncPlan {
  name: string;
  description: string;
  target: WorkflowTarget | null;
  fields: WorkflowParam[];
  skipped: Array<"name" | "description" | "target" | "fields">;
}

function planWorkflowSync(
  item: WorkflowItem,
  sharedName: string,
  payload: WorkflowPayload,
  graph: ApiGraph,
  params: zod.infer<typeof syncSharedParams>,
): WorkflowSyncPlan {
  const base: WorkflowSyncBase | undefined = params.base;
  const skipped: Array<"name" | "description" | "target" | "fields"> = [];

  const candidateName = checkName(params.keep_local_name === true ? item.name : sharedName);
  const staleName =
    params.keep_local_name !== true && base?.name !== undefined && base.name !== item.name;
  const name = staleName ? item.name : candidateName;
  if (staleName && candidateName !== item.name) skipped.push("name");

  const candidateDesc = checkDescription(payload.description);
  const staleDesc = base?.description !== undefined && base.description !== item.description;
  const description = staleDesc ? item.description : candidateDesc;
  if (staleDesc && candidateDesc !== item.description) skipped.push("description");

  const candidateTarget: WorkflowTarget | null = item.target ?? payload.target ?? null;
  const staleTarget =
    base !== undefined &&
    Object.hasOwn(base, "target") &&
    base.target !== undefined &&
    !sameTarget(base.target, item.target);
  const target = staleTarget ? item.target : candidateTarget;
  if (staleTarget && !sameTarget(item.target, payload.target ?? null)) skipped.push("target");

  const sharedFields = checkedFields(graph, payload.fields);
  const staleFields = base?.fields !== undefined && !sameFields(base.fields, item.fields);
  let fields = sharedFields;
  if (staleFields) {
    try {
      fields = checkedFields(graph, item.fields);
      if (!sameFields(fields, sharedFields)) skipped.push("fields");
    } catch {
      // If user-edited fields reference nodes/inputs removed in the new shared graph, fall back to shared fields.
      fields = sharedFields;
    }
  }

  return { name, description, target, fields, skipped };
}

type WorkflowPayload = zod.infer<typeof payloadSchema>;

function workflowKey(text: string): string {
  return text.normalize("NFC").trim().toLowerCase();
}

function findWorkflowInProject(state: ProjectState, ref: string): WorkflowItem {
  const slice = sliceOf(state);
  const trimmed = ref.trim();
  if (Object.hasOwn(slice.items, trimmed)) {
    const found = slice.items[brandString<WorkflowItem["id"]>(trimmed)];
    if (found !== undefined) return found;
  }
  const key = workflowKey(trimmed);
  const matches = Object.values(slice.items).filter((item) => workflowKey(item.name) === key);
  if (matches.length === 1 && matches[0] !== undefined) return matches[0];
  if (matches.length > 1) {
    throw new LibraryError(
      "invalid_params",
      `Multiple workflows match ${JSON.stringify(ref)}; pass the workflow ID instead.`,
    );
  }
  throw new LibraryError("unknown_item", `Unknown workflow ${JSON.stringify(ref)}.`);
}

function translateProjectError(error: unknown): never {
  if (error instanceof LibraryError) throw error;
  if (error instanceof ProjectError) {
    if (error.code === "unknown_project") throw new LibraryError("unknown_project", error.message);
    if (error.code === "unknown_asset") throw new LibraryError("missing_blob", error.message);
    throw new LibraryError("invalid_params", error.message);
  }
  throw error;
}

/**
 * Create the `@cs/library` extraction provider for `"workflow"`.
 * @param deps - project state & asset readers.
 */
export function workflowLibraryProvider(deps: WorkflowLibraryProviderDeps): LibraryKindProvider {
  return {
    kind: "workflow",
    extract(project, itemRef, addBlob) {
      let item: WorkflowItem;
      let bytes: Uint8Array;
      let graph: ApiGraph;
      try {
        const state = deps.stateOf(brandString<ProjectId>(project));
        item = findWorkflowInProject(state, itemRef);
        const rawBytes = deps.read(item.graph);
        graph = readGraph(rawBytes);
        bytes = canonicalGraph(graph);
      } catch (error) {
        translateProjectError(error);
      }
      const sha256 = addBlob(bytes, {
        mime: "application/json",
        name: `${item.name}.workflow.json`,
      });
      return {
        sourceItemId: item.id,
        name: item.name,
        summary: item.description,
        ...(item.shared_id === undefined ? {} : { sharedId: item.shared_id }),
        payload: {
          graph_blob: sha256,
          fields: item.fields.map(trimField),
          nodes: Object.keys(graph).length,
          description: item.description,
          target: item.target,
        },
      };
    },
  };
}

function readSharedWorkflow(
  library: WorkflowLibraryClient,
  sharedId: string,
): { shared: LibraryItem; payload: WorkflowPayload; graph: ApiGraph } {
  let shared: LibraryItem;
  let bytes: Uint8Array;
  try {
    shared = library.require(sharedId, "workflow");
  } catch (error) {
    if (error instanceof LibraryError) throw new ProjectError("invalid_params", error.message);
    throw error;
  }
  const parsed = payloadSchema.safeParse(shared.payload);
  if (!parsed.success) {
    throw new ProjectError(
      "invalid_params",
      `Shared workflow '${shared.id}' has an invalid payload.`,
    );
  }
  try {
    if (!library.hasBlob(parsed.data.graph_blob)) {
      throw new ProjectError(
        "invalid_params",
        `Shared workflow '${shared.id}' is missing its graph blob.`,
      );
    }
    bytes = library.readBlob(parsed.data.graph_blob);
  } catch (error) {
    if (error instanceof ProjectError) throw error;
    if (error instanceof LibraryError) throw new ProjectError("invalid_params", error.message);
    throw error;
  }
  const graph = readGraph(bytes);
  return { shared, payload: parsed.data, graph };
}

function checkedFields(graph: ApiGraph, fields: readonly WorkflowParam[]): WorkflowParam[] {
  return checkFields(graph, fields).map(trimField);
}

function reportText(record: ProjectRecord, key: string): string | null {
  const value = record.report?.[key];
  return typeof value === "string" ? value : null;
}

/**
 * Create `workflow.import_shared` and `workflow.sync_shared`.
 * @param deps - shared library accessor.
 */
export function sharedWorkflowOperations(deps: SharedWorkflowDeps): OperationSpec[] {
  const importShared: OperationSpec = {
    ...BASE,
    name: WORKFLOW_OPERATIONS.importShared,
    label: OPERATION_LABELS.importShared,
    description:
      "Propose importing a workflow from the cross-episode shared library into this project as an independent self-contained copy. " +
      "Your call writes a proposal and waits for the user to accept. Only one copy per shared workflow ID may exist in a project.",
    params: {
      shared_id: {
        type: "string",
        required: true,
        description: "The shared library item ID (`lib-...`) from cs_library_list.",
      },
      name: {
        type: "string",
        description: "Optional local workflow name; defaults to the shared name.",
      },
      description: { type: "string", description: "Optional local description override." },
      target: {
        oneOf: [
          {
            type: "object",
            properties: {
              provider: { type: "string", required: true },
              target: { type: "string", required: true },
            },
            additionalProperties: false,
          },
          { type: "null" },
        ],
        description: "Optional default place to run on, or null.",
      },
    },
    inputs: {},
    outputs: [],
    agent: "propose",
    summarize: (record) => {
      const name = reportText(record, "name");
      const rev = record.report?.["shared_rev"];
      return `imported shared workflow ${name === null ? "" : JSON.stringify(name)}${typeof rev === "number" ? ` (rev ${String(rev)})` : ""}`;
    },
    proposed(params) {
      const parsed = importSharedParams.safeParse(params);
      if (!parsed.success) return params;
      const shared = deps.library().get(parsed.data.shared_id);
      if (shared === undefined || shared.kind !== "workflow") return params;
      return { ...params, shared_name: shared.name };
    },
    precondition(request, state) {
      const params = parseParams(importSharedParams, request.params);
      const existing = Object.values(sliceOf(state).items).find(
        (item) => item.shared_id === params.shared_id,
      );
      if (existing !== undefined) {
        throw new ProjectError(
          "invalid_params",
          `This project already has shared workflow '${params.shared_id}' (${existing.id}). Use workflow.sync_shared to update it.`,
        );
      }
      const { shared, payload, graph } = readSharedWorkflow(deps.library(), params.shared_id);
      checkName(params.name ?? shared.name);
      checkDescription(params.description ?? payload.description);
      checkedFields(graph, payload.fields);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(importSharedParams, context.params);
      const existing = Object.values(sliceOf(context.state).items).find(
        (item) => item.shared_id === params.shared_id,
      );
      if (existing !== undefined) {
        throw new OperationFailure(
          "already_imported",
          `This project already has shared workflow '${params.shared_id}' (${existing.id}).`,
        );
      }
      const { shared, payload, graph } = readSharedWorkflow(deps.library(), params.shared_id);
      const name = checkName(params.name ?? shared.name);
      const description = checkDescription(params.description ?? payload.description);
      const fields = checkedFields(graph, payload.fields);
      const target: WorkflowTarget | null =
        params.target === undefined ? (payload.target ?? null) : params.target;
      const graphAsset = context.importAsset(canonicalGraph(graph), {
        mime: "application/json",
        name: `${name}.workflow.json`,
      });
      const report: WorkflowMadeReport = {
        graph: graphAsset,
        fields,
        nodes: Object.keys(graph).length,
        name,
        description,
        shared_id: shared.id,
        shared_rev: shared.rev,
      };
      return Promise.resolve({ outputs: [], report: { ...report, target } });
    },
  };

  const syncShared: OperationSpec = {
    ...BASE,
    name: WORKFLOW_OPERATIONS.syncShared,
    label: OPERATION_LABELS.syncShared,
    description:
      "Propose updating a project workflow imported from the shared library to the latest shared revision. " +
      "Refuses if already up to date. Marks downstream generation batches stale and can be undone cleanly.",
    params: {
      workflow: WORKFLOW_PARAM,
      keep_local_name: {
        type: "boolean",
        description: "Keep the local workflow name instead of adopting the shared library's name.",
      },
    },
    inputs: {},
    outputs: [],
    agent: "propose",
    supersedes(params, state) {
      const parsed = syncSharedParams.safeParse(params);
      if (!parsed.success) return [];
      try {
        const slice = sliceOf(state);
        return [latestWorkflowRecord(slice, requireItem(slice, parsed.data.workflow).id)];
      } catch {
        return [];
      }
    },
    summarize: (record) => {
      const name = reportText(record, "name");
      const rev = record.report?.["shared_rev"];
      const skipped: unknown = record.report?.["skipped"];
      const left = Array.isArray(skipped)
        ? skipped.filter((field): field is string => typeof field === "string")
        : [];
      return (
        `synced workflow ${name === null ? "" : JSON.stringify(name)}${typeof rev === "number" ? ` to rev ${String(rev)}` : ""}` +
        (left.length === 0 ? "" : ` (skipped: ${left.join(", ")})`)
      );
    },
    proposed(params, state) {
      const parsed = syncSharedParams.safeParse(params);
      if (!parsed.success) return params;
      try {
        const item = requireItem(sliceOf(state), parsed.data.workflow);
        const shared =
          item.shared_id === undefined ? undefined : deps.library().get(item.shared_id);
        const rest = { ...params };
        Reflect.deleteProperty(rest, "base");
        const base: WorkflowSyncBase = {
          ...(parsed.data.keep_local_name === true ? {} : { name: item.name }),
          description: item.description,
          target: item.target,
          fields: item.fields.map(trimField),
        };
        return {
          ...rest,
          workflow: item.id,
          ...(shared !== undefined && shared.kind === "workflow"
            ? { shared_name: shared.name }
            : {}),
          base,
        };
      } catch {
        return params;
      }
    },
    precondition(request, state) {
      const params = parseParams(syncSharedParams, request.params);
      const item = requireItem(sliceOf(state), params.workflow);
      if (item.shared_id === undefined) {
        throw new ProjectError(
          "invalid_params",
          `Workflow '${item.id}' is not linked to a shared library item.`,
        );
      }
      const { shared, payload, graph } = readSharedWorkflow(deps.library(), item.shared_id);
      if ((item.shared_rev ?? 0) >= shared.rev) {
        throw new ProjectError(
          "invalid_params",
          `Workflow '${item.id}' is already up to date with shared revision ${String(shared.rev)}.`,
        );
      }
      planWorkflowSync(item, shared.name, payload, graph, params);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(syncSharedParams, context.params);
      const item = requireItem(sliceOf(context.state), params.workflow);
      if (item.shared_id === undefined) {
        throw new OperationFailure("not_shared", `Workflow '${item.id}' has no shared_id.`);
      }
      const { shared, payload, graph } = readSharedWorkflow(deps.library(), item.shared_id);
      if ((item.shared_rev ?? 0) >= shared.rev) {
        throw new OperationFailure(
          "already_synced",
          `Workflow '${item.id}' is already at shared revision ${String(shared.rev)}.`,
        );
      }
      const plan = planWorkflowSync(item, shared.name, payload, graph, params);
      const graphAsset = context.importAsset(canonicalGraph(graph), {
        mime: "application/json",
        name: `${plan.name}.workflow.json`,
      });
      const report: WorkflowSyncReport & { skipped?: WorkflowSyncPlan["skipped"] } = {
        workflow: item.id,
        graph: graphAsset,
        fields: plan.fields,
        nodes: Object.keys(graph).length,
        name: plan.name,
        description: plan.description,
        target: plan.target,
        shared_id: shared.id,
        shared_rev: shared.rev,
        ...(plan.skipped.length === 0 ? {} : { skipped: plan.skipped }),
      };
      return Promise.resolve({ outputs: [], report: { ...report } });
    },
  };

  return [importShared, syncShared];
}
