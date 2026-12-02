/**
 * The eight operations of the document component, built over the host's view of the asset store (`OperationDeps`). A
 * document is a record of the project: its name and kind live in the `doc` state slice, its text is a blob in the
 * asset store (not an output of a record, so it never enters the asset library), and every change is an operation whose
 * report the reducer applies. Each `precondition` does every check and refuses before a record is written; `execute`
 * does the same checks again on the state the record is written against, so that a text the user changed in between is
 * the text the edits apply to. That state is the state at the record's parent, which does not hold a parent that is
 * still running; so what a report says it replaced is only a hint. The reducer decides what is replaced from the
 * slice it applies the report to, and keeps the text of every change in the versions.
 *
 * @module @cs/document/operations
 */
import { ProjectError } from "@cs/project";
import type { OperationSpec } from "@cs/project";
import { applyTextEdits, TextEditError } from "@cs/project/text-edits";
import type {
  AssetId,
  AssetStore,
  OperationContext,
  ProjectRecord,
  ProjectState,
  RecordId,
  RecordInputRef,
  RunRequest,
} from "@cs/project/types";
import { z as zod } from "zod";
import { findDocument, listReport, readReport, requireDocument, sliceOf } from "./read.ts";
import {
  latestBodyRecord,
  latestDocSources,
  latestDocVersion,
  type DocNamedReport,
} from "./reducer.ts";
import { OPERATION_LABELS } from "./strings.ts";
import {
  readBlobText,
  checkCallLength,
  checkContentLength,
  checkUrl,
  cleanName,
  decodeFile,
  defaultLinkTitle,
  encodeText,
  kindFromName,
  mimeOf,
  nameFromFile,
  wellFormed,
} from "./text.ts";
import {
  DOC_COMPONENT,
  DOC_LIMITS,
  DOC_OPERATIONS,
  DOCUMENT_REFERENCE_KIND,
  type DocChangedReport,
  type DocItem,
  type DocMadeReport,
  type DocVersion,
} from "./types.ts";

/** What the operations need from the host. */
export interface OperationDeps {
  /** The asset store: whether it holds an asset, the media type and name of one, and its bytes. */
  assets(): Pick<AssetStore, "has" | "get" | "read">;
  /** Resolve latest live version for non-document reference kinds when carrying sources forward. */
  latestVersion?(state: ProjectState, kind: string, id: string): number | null;
}

/** The most source documents one `from` parameter may name. */
const MAX_SOURCES = 20;

const fromSchema = zod.array(zod.string()).max(MAX_SOURCES).optional();
const createParams = zod.object({ name: zod.string(), content: zod.string(), from: fromSchema });
const editsSchema = zod
  .array(zod.object({ old_text: zod.string(), new_text: zod.string() }))
  .min(1)
  .max(DOC_LIMITS.edits);
const updateParams = zod.object({
  doc: zod.string(),
  name: zod.string().optional(),
  content: zod.string().optional(),
  edits: editsSchema.optional(),
  from: fromSchema,
});
const addLinkParams = zod.object({ url: zod.string(), title: zod.string().optional() });
const docParams = zod.object({ doc: zod.string() });
const restoreParams = zod.object({
  doc: zod.string(),
  version: zod.number().int().nonnegative().optional(),
  record: zod.string().optional(),
});
const importParams = zod.object({ name: zod.string().optional() });
const listParams = zod.object({
  query: zod.string().max(100).optional(),
  stale: zod.boolean().optional(),
});
const readParams = zod.object({
  doc: zod.string(),
  offset: zod.number().int().nonnegative().optional(),
});

/**
 * @param schema - a zod schema.
 * @param params - a call's params.
 * @returns the parsed params.
 * @throws ProjectError `invalid_params` when they do not parse; the message names the first problem.
 */
function parseParams<T>(schema: zod.ZodType<T>, params: Record<string, unknown>): T {
  const parsed = schema.safeParse(params);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : ` (${issue.path.join(".")})`;
  throw new ProjectError(
    "invalid_params",
    `The parameters are not valid${where}${issue === undefined ? "" : `: ${issue.message}`}.`,
  );
}

/**
 * @param request - a call.
 * @param state - the project's current state, to find the output a `{record, output}` input names.
 * @returns the asset of the call's `file` input.
 * @throws ProjectError `invalid_inputs` when the call names no file.
 */
function fileAsset(request: RunRequest, state: ProjectState): AssetId {
  let named = false;
  for (const input of request.inputs) {
    if (input.role !== "file") continue;
    named = true;
    const ref = input.ref;
    if ("asset" in ref) return ref.asset;
    if ("record" in ref) {
      const producer = state.components.proj.records.find((record) => record.id === ref.record);
      const output = producer?.outputs[ref.output];
      if (output !== undefined) return output;
    }
  }
  throw new ProjectError(
    "invalid_inputs",
    named
      ? "The `file` input's reference could not be resolved to a file; pass the asset ID that the upload returned."
      : "Give the document file as the `file` input.",
  );
}

/**
 * @param context - what `execute` receives.
 * @returns the running record.
 * @throws Error when the call is a read, which has no record.
 */
function recordOf(context: OperationContext): ProjectRecord {
  if (context.record === null) throw new Error("A write operation runs with a record.");
  return context.record;
}

/**
 * @param state - the project state.
 * @throws ProjectError `invalid_params` when the project has the most documents it may.
 */
function requireRoom(state: ProjectState): void {
  if (Object.keys(sliceOf(state).items).length >= DOC_LIMITS.documents) {
    throw new ProjectError(
      "invalid_params",
      `A project has at most ${String(DOC_LIMITS.documents)} documents.`,
    );
  }
}

/**
 * @param item - a document.
 * @param deps - the host.
 * @returns the document's whole text, or null for a link.
 * @throws ProjectError `unknown_asset` when the store lost the blob.
 */
function textOf(item: DocItem, deps: OperationDeps): string | null {
  if (item.content === null) return null;
  const { content } = item;
  const text = readBlobText(() => deps.assets().read(content));
  if (text === null) throw missingText(item);
  return text;
}

/**
 * @param item - a document.
 * @returns the refusal for a text the asset store cannot give.
 */
function missingText(item: DocItem): ProjectError {
  return new ProjectError(
    "unknown_asset",
    `The text of document '${item.name}' is missing from the asset store.`,
  );
}

/**
 * @param item - a document with a text.
 * @param record - the record that replaces its current name and text.
 * @returns the version that holds the current name and text.
 */
function versionOfCurrent(item: DocItem, record: ProjectRecord): DocVersion {
  if (item.content === null) throw new Error("A link has no text to keep as a version.");
  return {
    content: item.content,
    name: item.name,
    chars: item.chars,
    record: record.id,
    actor: record.actor === "agent" ? "agent" : "user",
    created_at: record.created_at,
  };
}

/** What a `doc.update` call does to a document. */
type UpdatePlan =
  | { kind: "rename"; item: DocItem; name: string }
  | { kind: "change"; item: DocItem; name: string; text: string | null; edits: number | null };

/**
 * Work out what a `doc.update` call changes, on the state the call writes after.
 * @param params - the call's params.
 * @param state - the state the call writes after.
 * @param deps - the host.
 * @returns the plan: the new name, and the new text when the text changes.
 * @throws ProjectError `invalid_params` when the document is unknown or ambiguous, a value breaks a rule, an edit does
 *   not apply, or nothing would change.
 */
function planUpdate(
  params: zod.infer<typeof updateParams>,
  state: ProjectState,
  deps: OperationDeps,
): UpdatePlan {
  const item = requireDocument(sliceOf(state), params.doc);
  if (params.content !== undefined && params.edits !== undefined) {
    throw new ProjectError("invalid_params", "Give `content` or `edits`, not both.");
  }
  const name = params.name === undefined ? item.name : cleanName(params.name);
  const touchesText = params.content !== undefined || params.edits !== undefined;
  if (item.kind === "link") {
    if (touchesText) {
      throw new ProjectError(
        "invalid_params",
        "A link has no text; only its name can change. Leave out `content` and `edits`.",
      );
    }
    if (name === item.name) throw new ProjectError("invalid_params", "Nothing would change.");
    return { kind: "rename", item, name };
  }
  if (!touchesText && params.name === undefined) {
    throw new ProjectError("invalid_params", "Give `content`, `edits` or `name`.");
  }
  let text: string | null = null;
  let edits: number | null = null;
  // The current text; stays null when the change is a whole new `content` and the old blob cannot be read: then the
  // document can still be repaired, and "nothing would change" is not checked.
  let current: string | null = null;
  if (params.content !== undefined) {
    checkCallLength(params.content.length);
    text = wellFormed(params.content);
    const { content } = item;
    current = content === null ? "" : readBlobText(() => deps.assets().read(content));
  } else if (params.edits !== undefined) {
    checkCallLength(
      params.edits.reduce((sum, edit) => sum + edit.old_text.length + edit.new_text.length, 0),
    );
    current = textOf(item, deps) ?? "";
    try {
      text = wellFormed(applyTextEdits(current, params.edits));
    } catch (error) {
      if (error instanceof TextEditError) throw new ProjectError("invalid_params", error.message);
      throw error;
    }
    edits = params.edits.length;
  }
  if (text !== null) {
    checkContentLength(text, "invalid_params");
    if (current !== null && text === current) text = null;
  }
  if (text === null && name === item.name) {
    throw new ProjectError("invalid_params", "Nothing would change.");
  }
  return { kind: "change", item, name, text, edits };
}

/**
 * @param record - a finished record.
 * @param key - a key of its report.
 * @returns the report's text at the key, or null when it is not a string.
 */
function reportText(record: ProjectRecord, key: string): string | null {
  const value = record.report?.[key];
  return typeof value === "string" ? value : null;
}

/**
 * @param record - a finished record whose report names the document at `name`.
 * @returns the quoted name, `"a document"` when the report has none.
 */
function quotedName(record: ProjectRecord): string {
  const name = reportText(record, "name");
  return name === null ? "a document" : JSON.stringify(name);
}

/**
 * @param record - a finished `doc.create`, `doc.add_link` or `doc.import` record.
 * @returns the quoted name of the document the report holds.
 */
function madeName(record: ProjectRecord): string {
  const document: unknown = record.report?.["document"];
  const name: unknown =
    typeof document === "object" && document !== null ? Reflect.get(document, "name") : null;
  return typeof name === "string" ? JSON.stringify(name) : "a document";
}

/** The fields every operation of the component shares. */
const BASE = {
  component: DOC_COMPONENT,
  version: "1",
  resource: "none",
  deterministic: false,
} as const;

/** The `doc` param of the operations that name a document. */
const DOC_PARAM = {
  type: "string",
  required: true,
  description:
    "The document's ID, or its exact name when only one document has it. From the project summary (`documents`) or cs_doc_list.",
} as const;

/** The `source` input role shared by document creation, update and restore operations. */
const SOURCE_INPUT = {
  source: {
    type: "any",
    many: true,
    versioned: true,
    description:
      "Source document versions (`<id>@<version>`) or assets this document derives from.",
  },
} as const;

/**
 * Resolve source document IDs or names in `from` into latest-version `{ role: "source", ref }` inputs.
 * @param from - caller-supplied document IDs or names.
 * @param slice - the document slice.
 * @param selfId - document ID being updated (forbidden as its own source).
 * @returns deduplicated source input refs.
 */
function sourceRefsOf(
  from: readonly string[],
  slice: ReturnType<typeof sliceOf>,
  selfId?: RecordId,
): Array<{ role: string; ref: RecordInputRef }> {
  const seen = new Set<RecordId>();
  const refs: Array<{ role: string; ref: RecordInputRef }> = [];
  for (const raw of from) {
    const src = requireDocument(slice, raw);
    if (selfId !== undefined && src.id === selfId) {
      throw new ProjectError("invalid_params", "A document cannot list itself in `from`.");
    }
    if (seen.has(src.id)) continue;
    seen.add(src.id);
    const version = latestDocVersion(slice, src.id) ?? 1;
    refs.push({ role: "source", ref: { document: src.id, version } });
  }
  return refs;
}

/**
 * Carry forward a document's prior source references across body edits and restores, rebinding live version refs to
 * their latest version while retaining valid asset and producer output refs.
 * @param slice - the document slice.
 * @param id - the updated or restored document's ID.
 * @param state - current project state.
 * @param deps - host asset and reference-version lookups.
 * @param options - whether to carry forward document `from` refs (`false` when caller replaces `from` with a non-empty list).
 * @returns derived source input refs.
 */
function carryForwardSources(
  slice: ReturnType<typeof sliceOf>,
  id: RecordId,
  state: ProjectState,
  deps: OperationDeps,
  options: { includeDocuments: boolean },
): Array<{ role: string; ref: RecordInputRef }> {
  const refs: Array<{ role: string; ref: RecordInputRef }> = [];
  for (const ref of latestDocSources(slice, id)) {
    if ("asset" in ref) {
      if (deps.assets().has(ref.asset)) refs.push({ role: "source", ref });
      continue;
    }
    if ("record" in ref) {
      const producer = state.components.proj.records.find(
        (candidate) => candidate.id === ref.record,
      );
      if (producer?.status === "done" && producer.outputs[ref.output] !== undefined) {
        refs.push({ role: "source", ref });
      }
      continue;
    }
    const fields: Record<string, string | number> = ref;
    const kind = Object.keys(fields).find((key) => key !== "version");
    if (kind === undefined) continue;
    if (kind === DOCUMENT_REFERENCE_KIND) {
      if (!options.includeDocuments) continue;
      const version = latestDocVersion(slice, String(fields[kind]));
      if (version !== null) refs.push({ role: "source", ref: { ...ref, version } });
      continue;
    }
    if (deps.latestVersion === undefined) {
      refs.push({ role: "source", ref });
      continue;
    }
    const version = deps.latestVersion(state, kind, String(fields[kind]));
    if (version !== null) refs.push({ role: "source", ref: { ...ref, version } });
  }
  return refs;
}

/**
 * @param deps - what the host provides.
 * @returns the operations of the document component, to register with `csProject.registerOperation`.
 */
export function documentOperations(deps: OperationDeps): OperationSpec[] {
  const create: OperationSpec = {
    ...BASE,
    name: DOC_OPERATIONS.create,
    label: OPERATION_LABELS.create,
    description:
      "Create a document in the project: a plan, brief, prompt sheet or review note. It is Markdown, or plain text " +
      "when the name ends in .txt. It is saved at once. Pass `from` (source document IDs or names) to track lineage so " +
      "editing a source marks this document stale. Max 100000 chars per call; extend longer documents with cs_doc_update.",
    params: {
      name: {
        type: "string",
        required: true,
        description: "The name, one line, at most 200 characters.",
      },
      content: { type: "string", required: true, description: "The whole text; may be empty." },
      from: {
        type: "array",
        items: { type: "string" },
        description:
          "Source document IDs or exact names this document derives from; editing any source marks it stale.",
      },
    },
    inputs: SOURCE_INPUT,
    outputs: [],
    omitParamsFromResult: true,
    summarize: (record) => `created document ${madeName(record)}`,
    deriveInputs(params, state) {
      const parsed = createParams.safeParse(params);
      if (!parsed.success || parsed.data.from === undefined) return [];
      return sourceRefsOf(parsed.data.from, sliceOf(state));
    },
    precondition(request, state) {
      const params = parseParams(createParams, request.params);
      cleanName(params.name);
      checkCallLength(params.content.length);
      requireRoom(state);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(createParams, context.params);
      const record = recordOf(context);
      const name = cleanName(params.name);
      const text = wellFormed(params.content);
      const kind = kindFromName(name);
      const content = context.importAsset(encodeText(text), { mime: mimeOf(kind), name });
      const document: DocItem = {
        id: record.id,
        kind,
        name,
        content,
        chars: text.length,
        url: null,
        versions: [],
        created_at: record.created_at,
        updated_at: record.created_at,
      };
      const made: DocMadeReport = { document };
      return Promise.resolve({ outputs: [], report: { ...made } });
    },
  };

  const update: OperationSpec = {
    ...BASE,
    name: DOC_OPERATIONS.update,
    label: OPERATION_LABELS.update,
    description:
      "Change a document: rename with `name`, replace text with `content`, or patch passages with `edits` (preferred; " +
      "exact match once). Changes save immediately and keep up to 20 prior versions. `from` replaces source document IDs " +
      "or names (omitted keeps prior sources). Only the name changes on a link. Max 100000 chars per call.",
    params: {
      doc: DOC_PARAM,
      name: { type: "string", description: "The new name, one line, at most 200 characters." },
      content: { type: "string", description: "The whole new text. Not with `edits`." },
      edits: {
        type: "array",
        description: "1 to 50 edits, applied in order. Not with `content`.",
        items: {
          type: "object",
          properties: {
            old_text: {
              type: "string",
              required: true,
              description: "A passage copied exactly from the text; it must occur once.",
            },
            new_text: {
              type: "string",
              required: true,
              description: "What replaces it; empty deletes the passage.",
            },
          },
          additionalProperties: false,
        },
      },
      from: {
        type: "array",
        items: { type: "string" },
        description:
          "Replace the document's source documents (`from`). Leave out when editing text to keep existing sources.",
      },
    },
    inputs: SOURCE_INPUT,
    outputs: [],
    omitParamsFromResult: true,
    summarize: (record) => `changed document ${quotedName(record)}`,
    deriveInputs(params, state, inputs) {
      const parsed = updateParams.safeParse(params);
      if (!parsed.success) return [];
      const slice = sliceOf(state);
      const item = requireDocument(slice, parsed.data.doc);
      const touchesText = parsed.data.content !== undefined || parsed.data.edits !== undefined;
      if (parsed.data.from !== undefined) {
        if (item.kind === "link") {
          throw new ProjectError("invalid_params", "A link has no text; leave out `from`.");
        }
        if (!touchesText) {
          throw new ProjectError(
            "invalid_params",
            "Give `content` or `edits` when changing `from`.",
          );
        }
        if (parsed.data.from.length === 0) return [];
        const docRefs = sourceRefsOf(parsed.data.from, slice, item.id);
        return inputs.some((input) => input.role === "source")
          ? docRefs
          : [
              ...docRefs,
              ...carryForwardSources(slice, item.id, state, deps, { includeDocuments: false }),
            ];
      }
      return touchesText
        ? carryForwardSources(slice, item.id, state, deps, { includeDocuments: true })
        : [];
    },
    supersedes(params, state) {
      const parsed = updateParams.safeParse(params);
      if (!parsed.success) return [];
      try {
        const plan = planUpdate(parsed.data, state, deps);
        return plan.kind === "change" && plan.text !== null
          ? [latestBodyRecord(sliceOf(state), plan.item.id)]
          : [];
      } catch {
        return [];
      }
    },
    precondition(request, state) {
      planUpdate(parseParams(updateParams, request.params), state, deps);
      return Promise.resolve();
    },
    execute(context) {
      const plan = planUpdate(parseParams(updateParams, context.params), context.state, deps);
      if (plan.kind === "rename") {
        const renamed: DocNamedReport = { document: plan.item.id, name: plan.name };
        return Promise.resolve({ outputs: [], report: { ...renamed } });
      }
      const record = recordOf(context);
      const content =
        plan.text === null || plan.item.content === null
          ? plan.item.content
          : context.importAsset(encodeText(plan.text), {
              mime: mimeOf(plan.item.kind === "text" ? "text" : "markdown"),
              name: plan.name,
            });
      if (content === null) throw new Error("A document with a text has a blob.");
      const changed: DocChangedReport = {
        document: plan.item.id,
        name: plan.name,
        content,
        chars: plan.text === null ? plan.item.chars : plan.text.length,
        replaced: versionOfCurrent(plan.item, record),
        ...(plan.edits === null ? {} : { edits: plan.edits }),
      };
      return Promise.resolve({ outputs: [], report: { ...changed } });
    },
  };

  const addLink: OperationSpec = {
    ...BASE,
    name: DOC_OPERATIONS.addLink,
    label: OPERATION_LABELS.addLink,
    description:
      "Keep a link in the project's documents: an http or https address with an optional title (default: its host " +
      "and path). The address is only stored; it is not fetched or checked. Addresses with a user name or " +
      "password are refused.",
    params: {
      url: { type: "string", required: true, description: "The address, http or https." },
      title: { type: "string", description: "The name, one line, at most 200 characters." },
    },
    inputs: {},
    outputs: [],
    summarize: (record) => `added link ${madeName(record)}`,
    precondition(request, state) {
      const params = parseParams(addLinkParams, request.params);
      checkUrl(params.url);
      if (params.title !== undefined) cleanName(params.title);
      requireRoom(state);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(addLinkParams, context.params);
      const record = recordOf(context);
      const url = checkUrl(params.url);
      const name = params.title === undefined ? defaultLinkTitle(url) : cleanName(params.title);
      const document: DocItem = {
        id: record.id,
        kind: "link",
        name,
        content: null,
        chars: 0,
        url,
        versions: [],
        created_at: record.created_at,
        updated_at: record.created_at,
      };
      const made: DocMadeReport = { document };
      return Promise.resolve({ outputs: [], report: { ...made } });
    },
  };

  const remove: OperationSpec = {
    ...BASE,
    name: DOC_OPERATIONS.delete,
    label: OPERATION_LABELS.delete,
    description:
      "Propose deleting a document. Your call writes a proposal and nothing is deleted until the user accepts it. " +
      "The user decides; until then the document and its versions are not affected.",
    params: { doc: DOC_PARAM },
    inputs: {},
    outputs: [],
    agent: "propose",
    summarize: (record) => `deleted document ${quotedName(record)}`,
    supersedes(params, state) {
      const parsed = docParams.safeParse(params);
      if (!parsed.success) return [];
      const slice = sliceOf(state);
      const item = findDocument(slice, parsed.data.doc);
      return item === undefined ? [] : [latestBodyRecord(slice, item.id)];
    },
    // A proposal names the document by its ID: a name can change, or pass to another document, before the user
    // decides.
    proposed(params, state) {
      const parsed = docParams.safeParse(params);
      if (!parsed.success) return params;
      return { ...params, doc: requireDocument(sliceOf(state), parsed.data.doc).id };
    },
    precondition(request, state) {
      requireDocument(sliceOf(state), parseParams(docParams, request.params).doc);
      return Promise.resolve();
    },
    execute(context) {
      const item = requireDocument(
        sliceOf(context.state),
        parseParams(docParams, context.params).doc,
      );
      const gone: DocNamedReport = { document: item.id, name: item.name };
      return Promise.resolve({ outputs: [], report: { ...gone } });
    },
  };

  /**
   * @param params - a `doc.restore` call's params.
   * @param state - the state the call writes after.
   * @returns the document and the version to bring back.
   * @throws ProjectError `invalid_params` when there is no such version, or it equals what the document is now.
   */
  const restorePlan = (
    params: zod.infer<typeof restoreParams>,
    state: ProjectState,
  ): { item: DocItem; version: DocVersion } => {
    if ((params.version === undefined) === (params.record === undefined)) {
      throw new ProjectError("invalid_params", "Give exactly one of `record` and `version`.");
    }
    const item = requireDocument(sliceOf(state), params.doc);
    const version =
      params.record === undefined
        ? item.versions[params.version ?? -1]
        : item.versions.find((candidate) => candidate.record === params.record);
    if (version === undefined) {
      const known = `${JSON.stringify(item.name)} has ${String(item.versions.length)} earlier versions`;
      throw new ProjectError(
        "invalid_params",
        item.versions.length === 0
          ? `${JSON.stringify(item.name)} has no earlier versions.`
          : params.record === undefined
            ? `${known}, numbered from 0 (the newest) to ${String(item.versions.length - 1)}.`
            : `${known}, and none came from record ${JSON.stringify(params.record)}. Read the document's versions again.`,
      );
    }
    if (version.content === item.content && version.name === item.name) {
      throw new ProjectError("invalid_params", "The document already has this name and text.");
    }
    // Try the read: the store's `has` only consults its index, and a lost object file would fail the restore later.
    const bytes = version.content;
    if (readBlobText(() => deps.assets().read(bytes)) === null) {
      throw new ProjectError(
        "unknown_asset",
        `The text of that version of document '${item.name}' is missing from the asset store.`,
      );
    }
    return { item, version };
  };

  const restore: OperationSpec = {
    ...BASE,
    name: DOC_OPERATIONS.restore,
    label: OPERATION_LABELS.restore,
    description:
      "Bring back an earlier version of a document: its name and text. Only the user does this, in the app; agents " +
      "have no tool for it. Name the version by `record`, which stays the same when other changes land; `version` " +
      "(0 is the newest) moves with them. Give exactly one. What it replaces becomes the newest version.",
    params: {
      doc: DOC_PARAM,
      record: {
        type: "string",
        description: "The ID of the record that replaced the version (its `record`). Prefer this.",
      },
      version: {
        type: "integer",
        description: "The version's number: 0 is the newest. It moves when a change lands.",
      },
    },
    inputs: SOURCE_INPUT,
    outputs: [],
    agent: "none",
    summarize: (record) => `restored an earlier version of ${quotedName(record)}`,
    deriveInputs(params, state) {
      const parsed = restoreParams.safeParse(params);
      if (!parsed.success) return [];
      const slice = sliceOf(state);
      const item = requireDocument(slice, parsed.data.doc);
      return carryForwardSources(slice, item.id, state, deps, { includeDocuments: true });
    },
    supersedes(params, state) {
      const parsed = restoreParams.safeParse(params);
      if (!parsed.success) return [];
      try {
        const { item, version } = restorePlan(parsed.data, state);
        return version.content === item.content ? [] : [latestBodyRecord(sliceOf(state), item.id)];
      } catch {
        return [];
      }
    },
    precondition(request, state) {
      restorePlan(parseParams(restoreParams, request.params), state);
      return Promise.resolve();
    },
    execute(context) {
      const { item, version } = restorePlan(
        parseParams(restoreParams, context.params),
        context.state,
      );
      const changed: DocChangedReport = {
        document: item.id,
        name: version.name,
        content: version.content,
        chars: version.chars,
        replaced: versionOfCurrent(item, recordOf(context)),
      };
      return Promise.resolve({ outputs: [], report: { ...changed } });
    },
  };

  /**
   * @param asset - the uploaded file.
   * @returns its text and its file name.
   * @throws ProjectError `invalid_inputs` when it is too large or not UTF-8 text.
   */
  const readUpload = (asset: AssetId): { text: string; fileName: string } => {
    const store = deps.assets();
    if (!store.has(asset)) {
      throw new ProjectError("invalid_inputs", `Unknown asset ${String(asset)}.`);
    }
    const facts = store.get(asset);
    const tooLarge = new ProjectError(
      "invalid_inputs",
      `The file is larger than ${String(DOC_LIMITS.fileBytes / (1024 * 1024))} MiB.`,
    );
    if (facts.size_bytes !== undefined && facts.size_bytes > DOC_LIMITS.fileBytes) throw tooLarge;
    const bytes = store.read(asset);
    if (bytes.length > DOC_LIMITS.fileBytes) throw tooLarge;
    return { text: decodeFile(bytes), fileName: facts.name };
  };

  const importFile: OperationSpec = {
    ...BASE,
    name: DOC_OPERATIONS.import,
    label: OPERATION_LABELS.import,
    description:
      "Make a document from an uploaded Markdown or text file (UTF-8). Only the user does this, in the app; agents " +
      "have no tool for it. The name is the file's name unless given.",
    params: {
      name: { type: "string", description: "The name; the file's name if absent." },
    },
    inputs: {
      file: { type: "any", required: true, description: "The uploaded file, by asset ID." },
    },
    outputs: [],
    agent: "none",
    summarize: (record) => `imported document ${madeName(record)}`,
    precondition(request, state) {
      const params = parseParams(importParams, request.params);
      if (params.name !== undefined) cleanName(params.name);
      requireRoom(state);
      readUpload(fileAsset(request, state));
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(importParams, context.params);
      const record = recordOf(context);
      const file = context.inputs.find((input) => input.role === "file")?.resolved_asset ?? null;
      if (file === null) throw new Error("The file input has no asset.");
      const { text, fileName } = readUpload(file);
      const name = params.name === undefined ? nameFromFile(fileName) : cleanName(params.name);
      const kind = kindFromName(name);
      const content = context.importAsset(encodeText(text), { mime: mimeOf(kind), name });
      const document: DocItem = {
        id: record.id,
        kind,
        name,
        content,
        chars: text.length,
        url: null,
        versions: [],
        created_at: record.created_at,
        updated_at: record.created_at,
      };
      const made: DocMadeReport = { document };
      return Promise.resolve({ outputs: [], report: { ...made } });
    },
  };

  const list: OperationSpec = {
    ...BASE,
    name: DOC_OPERATIONS.list,
    label: OPERATION_LABELS.list,
    description:
      "List the project's documents, the most recently changed first: ID, name, kind (markdown, text or link), " +
      "length or address, change time, version count and stale status. Param `query` matches name words; `stale` filters by stale state.",
    params: {
      query: {
        type: "string",
        description: "Words to look for in the names (at most 100 characters).",
      },
      stale: {
        type: "boolean",
        description: "When true or false, keep only stale or non-stale documents.",
      },
    },
    inputs: {},
    outputs: [],
    readOnly: true,
    summarize: () => "listed documents",
    precondition(request) {
      parseParams(listParams, request.params);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(listParams, context.params);
      return Promise.resolve({
        outputs: [],
        report: {
          ...listReport(
            sliceOf(context.state),
            params.query,
            context.state.components.proj.stale,
            params.stale,
          ),
        },
      });
    },
  };

  const read: OperationSpec = {
    ...BASE,
    name: DOC_OPERATIONS.read,
    label: OPERATION_LABELS.read,
    description:
      "Read a document's text, at most 18000 characters at a time, from `offset` (default 0). The answer gives the " +
      "whole length and `next_offset`; call again with it until it is null. A link answers its name and address. " +
      "Copy the passages you will change from this text into cs_doc_update `edits`.",
    params: {
      doc: DOC_PARAM,
      offset: { type: "integer", description: "Where to start, in characters; default 0." },
    },
    inputs: {},
    outputs: [],
    readOnly: true,
    summarize: () => "read a document",
    precondition(request, state) {
      requireDocument(sliceOf(state), parseParams(readParams, request.params).doc);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(readParams, context.params);
      const slice = sliceOf(context.state);
      const item = requireDocument(slice, params.doc);
      const bodyRecord = latestBodyRecord(slice, item.id);
      const staleBy = Object.hasOwn(context.state.components.proj.stale, bodyRecord)
        ? context.state.components.proj.stale[bodyRecord]
        : undefined;
      return Promise.resolve({
        outputs: [],
        report: {
          ...readReport(
            item,
            textOf(item, deps),
            params.offset ?? 0,
            staleBy === undefined ? undefined : { record: bodyRecord, by: staleBy },
          ),
        },
      });
    },
  };

  return [create, update, addLink, remove, restore, importFile, list, read];
}
