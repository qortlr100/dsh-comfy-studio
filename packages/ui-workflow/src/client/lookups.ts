// The workflow view's reading of the server lookups (stage 4-4): the three read routes of
// `@cs/workflow/lookup-wire` and what the screen makes of their answers. No React, no fetch. An
// answer is read defensively: a route this host does not have (an older host answers 404), or an
// answer of another shape, is a failed read, never a thrown error.

import type {
  CandidatesAnswer,
  FamilyChoice,
  FamilyEvidence,
  FieldCandidate,
  ImportRunParams,
  ImportSavedParams,
  LookupTarget,
  ModelFileFamily,
  ModelFileUse,
  ReadinessAnswer,
  SavedWorkflowItem,
  ServerRunItem,
  ServerRunsAnswer,
  ServerSavedAnswer,
} from "@cs/workflow/lookup-wire";
import type { WorkflowParam } from "@cs/comfy/workflow";
import { WORKFLOW_LIMITS } from "@cs/workflow/types";
import type { LookupResult, TargetKey, WorkflowEntry } from "./contract.ts";
import { isRecord, nameError } from "./model.ts";
import { strings } from "./strings.ts";

// ---------------------------------------------------------------------------------------------
// What a read came to

/** What a component keeps of a read. */
export type Load<T> =
  | { readonly phase: "loading" }
  | { readonly phase: "failed"; readonly message: string | null }
  | { readonly phase: "ready"; readonly value: T };

/**
 * @param result - what a read came to.
 * @returns the state a component keeps.
 */
export function loadOf<T>(result: LookupResult<T>): Load<T> {
  return result.ok
    ? { phase: "ready", value: result.value }
    : { phase: "failed", message: result.message };
}

/**
 * A ticket counter for requests of which only the newest counts: the answer of an older request
 * that arrives late is dropped.
 * @returns `begin()` to start a request (it gives the ticket) and `current(ticket)` to ask whether the ticket is still the newest.
 */
export function createLatest(): {
  begin(this: void): number;
  current(this: void, ticket: number): boolean;
} {
  let newest = 0;
  return {
    begin: () => {
      newest += 1;
      return newest;
    },
    current: (ticket) => ticket === newest,
  };
}

// ---------------------------------------------------------------------------------------------
// Reading the answers

/**
 * @param value - any value.
 * @returns whether it is an array of strings.
 */
function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * @param value - any value.
 * @returns the place it names; null when it is not one.
 */
function targetOf(value: unknown): LookupTarget | null {
  if (!isRecord(value)) return null;
  const { provider, target } = value;
  return typeof provider === "string" && typeof target === "string" ? { provider, target } : null;
}

/**
 * @param value - any value.
 * @returns whether it is an exposed field as far as this screen needs to draw and send it.
 */
function isParam(value: unknown): value is WorkflowParam {
  if (!isRecord(value)) return false;
  return (
    typeof value["id"] === "string" &&
    typeof value["nodeId"] === "string" &&
    typeof value["input"] === "string" &&
    typeof value["label"] === "string" &&
    typeof value["type"] === "string" &&
    (typeof value["default"] === "string" ||
      typeof value["default"] === "number" ||
      typeof value["default"] === "boolean")
  );
}

/**
 * @param value - the body of the candidates route.
 * @returns the answer; null when it is not one. A malformed candidate is left out.
 */
export function parseCandidates(value: unknown): CandidatesAnswer | null {
  if (!isRecord(value) || !Array.isArray(value["candidates"])) return null;
  const candidates: FieldCandidate[] = [];
  for (const item of value["candidates"]) {
    if (!isRecord(item) || !isParam(item["field"])) continue;
    const { node, input, class_type: classType, title, exposed } = item;
    if (typeof node !== "string" || typeof input !== "string" || typeof classType !== "string") {
      continue;
    }
    candidates.push({
      node,
      input,
      class_type: classType,
      title: typeof title === "string" && title !== "" ? title : null,
      field: item["field"],
      exposed: exposed === true,
    });
  }
  return { catalog: value["catalog"] === true, candidates };
}

/**
 * @param value - one item of a run list.
 * @returns the run; null when it is not one.
 */
function runOf(value: unknown): ServerRunItem | null {
  if (!isRecord(value) || typeof value["run"] !== "string" || value["run"] === "") return null;
  const { queued_at: queuedAt, nodes, classes, imported } = value;
  return {
    run: value["run"],
    queued_at: typeof queuedAt === "string" ? queuedAt : null,
    nodes: typeof nodes === "number" ? nodes : 0,
    classes: isStrings(classes) ? classes : [],
    imported: typeof imported === "string" && imported !== "" ? imported : null,
  };
}

/**
 * @param value - the body of the server-runs route.
 * @returns the answer; null when it is not one.
 */
export function parseServerRuns(value: unknown): ServerRunsAnswer | null {
  if (!isRecord(value)) return null;
  const target = targetOf(value["target"]);
  const message = typeof value["message"] === "string" ? value["message"] : "";
  if (value["supported"] === false) return { supported: false, target, message };
  if (value["supported"] !== true || target === null) return null;
  if (value["ok"] === false) return { supported: true, ok: false, target, message };
  if (value["ok"] !== true || !Array.isArray(value["runs"])) return null;
  const runs: ServerRunItem[] = [];
  for (const item of value["runs"]) {
    const run = runOf(item);
    if (run !== null) runs.push(run);
  }
  return { supported: true, ok: true, target, runs };
}

/**
 * @param value - one item of a saved-workflow list.
 * @returns the item; null when it is not one.
 */
function savedOf(value: unknown): SavedWorkflowItem | null {
  if (!isRecord(value) || typeof value["path"] !== "string" || value["path"] === "") return null;
  const { modified_at: modifiedAt, bytes } = value;
  return {
    path: value["path"],
    modified_at: typeof modifiedAt === "string" ? modifiedAt : null,
    bytes: typeof bytes === "number" && Number.isFinite(bytes) ? bytes : null,
  };
}

/**
 * @param value - the body of the server-saved route.
 * @returns the answer; null when it is not one.
 */
export function parseServerSaved(value: unknown): ServerSavedAnswer | null {
  if (!isRecord(value)) return null;
  const target = targetOf(value["target"]);
  const message = typeof value["message"] === "string" ? value["message"] : "";
  if (value["supported"] === false) return { supported: false, target, message };
  if (value["supported"] !== true || target === null) return null;
  if (value["ok"] === false) return { supported: true, ok: false, target, message };
  if (value["ok"] !== true || !Array.isArray(value["workflows"])) return null;
  const workflows: SavedWorkflowItem[] = [];
  for (const item of value["workflows"]) {
    const saved = savedOf(item);
    if (saved !== null) workflows.push(saved);
  }
  const total = typeof value["total"] === "number" ? value["total"] : workflows.length;
  return { supported: true, ok: true, target, total: Math.max(total, workflows.length), workflows };
}

/**
 * @param value - any value.
 * @returns the model file uses in it; a malformed one is left out.
 */
function usesOf(value: unknown): ModelFileUse[] {
  if (!Array.isArray(value)) return [];
  const uses: ModelFileUse[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const { node, input, file } = item;
    if (typeof node === "string" && typeof input === "string" && typeof file === "string") {
      uses.push({ node, input, file });
    }
  }
  return uses;
}

const EVIDENCE: readonly FamilyEvidence[] = [
  "declared",
  "metadata",
  "filename",
  "unknown",
  "conflict",
];

/**
 * @param value - any value.
 * @returns the evidence it names; "unknown" when it is none.
 */
function evidenceOf(value: unknown): FamilyEvidence {
  return EVIDENCE.find((evidence) => evidence === value) ?? "unknown";
}

/**
 * @param value - any value.
 * @returns the files with their families; a malformed one is left out.
 */
function familiesOf(value: unknown): ModelFileFamily[] {
  if (!Array.isArray(value)) return [];
  const found: ModelFileFamily[] = [];
  for (const item of value) {
    const [use] = usesOf([item]);
    if (use === undefined || !isRecord(item)) continue;
    const { family, family_name: familyName } = item;
    found.push({
      ...use,
      folder: typeof item["folder"] === "string" ? item["folder"] : "",
      // An answer that does not say the name is whole is read as cut: no picker is offered for it.
      intact: item["intact"] === true,
      family: typeof family === "string" ? family : null,
      family_name: typeof familyName === "string" && familyName !== "" ? familyName : null,
      evidence: evidenceOf(item["evidence"]),
    });
  }
  return found;
}

/**
 * @param value - any value.
 * @returns the family choices in it; a malformed one is left out.
 */
function choicesOf(value: unknown): FamilyChoice[] {
  if (!Array.isArray(value)) return [];
  const found: FamilyChoice[] = [];
  for (const item of value) {
    if (isRecord(item) && typeof item["id"] === "string" && typeof item["name"] === "string") {
      found.push({ id: item["id"], name: item["name"] });
    }
  }
  return found;
}

/**
 * @param value - the body of the readiness route.
 * @returns the answer; null when it is not one.
 */
export function parseReadiness(value: unknown): ReadinessAnswer | null {
  if (!isRecord(value)) return null;
  const message = typeof value["message"] === "string" ? value["message"] : "";
  const target = targetOf(value["target"]);
  if (value["target"] === null) return { target: null, message };
  if (target === null) return null;
  if (value["ok"] === false) return { target, ok: false, message };
  if (value["ok"] !== true) return null;
  return {
    target,
    ok: true,
    ready: value["ready"] === true,
    missing_nodes: isStrings(value["missing_nodes"]) ? value["missing_nodes"] : [],
    missing_models: usesOf(value["missing_models"]),
    unverifiable: usesOf(value["unverifiable"]),
    warnings: isStrings(value["warnings"]) ? value["warnings"] : [],
    families: familiesOf(value["families"]),
    // An answer of an older host lacks both: it reads as not declarable, not as a failed read.
    declarable: value["declarable"] === true,
    family_choices: value["declarable"] === true ? choicesOf(value["family_choices"]) : [],
  };
}

// ---------------------------------------------------------------------------------------------
// The candidates of a field

/** More candidates than this get a filter box. */
export const CANDIDATE_FILTER_FROM = 12;

/** The longest value the candidate list shows. */
const VALUE_CHARS = 60;

/** Whether a candidate can be picked: it is not exposed yet and not already in the draft. */
export type CandidateState = "free" | "exposed" | "picked";

/** One candidate as the picker draws it. */
export interface CandidateRow {
  readonly candidate: FieldCandidate;
  readonly state: CandidateState;
  /** The current value, one line, cut. */
  readonly value: string;
}

/** The candidates of one node. */
export interface CandidateGroup {
  readonly node: string;
  readonly classType: string;
  readonly title: string | null;
  readonly rows: readonly CandidateRow[];
}

/**
 * @param value - a field's current value.
 * @returns it as one cut line.
 */
export function valueText(value: string | number | boolean): string {
  const text = String(value).replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  return chars.length > VALUE_CHARS ? `${chars.slice(0, VALUE_CHARS).join("")}…` : text;
}

/**
 * @param a - a node id.
 * @param b - a node id.
 * @returns the order of two node ids: numbers by value, the rest after them by text.
 */
function compareNodes(a: string, b: string): number {
  const x = Number(a);
  const y = Number(b);
  const xNumber = a.trim() !== "" && Number.isFinite(x);
  const yNumber = b.trim() !== "" && Number.isFinite(y);
  if (xNumber && yNumber && x !== y) return x - y;
  if (xNumber !== yNumber) return xNumber ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * @param candidate - a candidate.
 * @param query - what the user typed.
 * @returns whether the node's title or class, the input's name, the node id or the value contains it.
 */
function matches(candidate: FieldCandidate, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return [
    candidate.title ?? "",
    candidate.class_type,
    candidate.input,
    candidate.node,
    String(candidate.field.default),
  ].some((text) => text.toLowerCase().includes(needle));
}

/**
 * @param candidate - a candidate.
 * @param draft - the fields of the draft list.
 * @returns whether the candidate's field is already in that list.
 */
function inDraft(candidate: FieldCandidate, draft: readonly WorkflowParam[]): boolean {
  return draft.some(
    (field) =>
      field.id === candidate.field.id ||
      (field.nodeId === candidate.node && field.input === candidate.input),
  );
}

/**
 * @param answer - the candidates of the workflow.
 * @param draft - the fields of the draft list (what a pick would be added to).
 * @param query - the filter text.
 * @returns the candidates the filter keeps, grouped by node in node order; inputs stay in the order the host gave.
 */
export function candidateGroups(
  answer: CandidatesAnswer,
  draft: readonly WorkflowParam[],
  query: string,
): CandidateGroup[] {
  const groups = new Map<string, CandidateRow[]>();
  const first = new Map<string, FieldCandidate>();
  for (const candidate of answer.candidates) {
    if (!matches(candidate, query)) continue;
    const state: CandidateState = candidate.exposed
      ? "exposed"
      : inDraft(candidate, draft)
        ? "picked"
        : "free";
    const row: CandidateRow = { candidate, state, value: valueText(candidate.field.default) };
    const rows = groups.get(candidate.node);
    if (rows === undefined) {
      groups.set(candidate.node, [row]);
      first.set(candidate.node, candidate);
    } else {
      rows.push(row);
    }
  }
  return [...groups.entries()]
    .toSorted(([a], [b]) => compareNodes(a, b))
    .map(([node, rows]) => ({
      node,
      classType: first.get(node)?.class_type ?? "",
      title: first.get(node)?.title ?? null,
      rows,
    }));
}

/**
 * @param answer - the candidates of the workflow.
 * @param draft - the fields of the draft list.
 * @returns how many candidates can still be picked.
 */
export function freeCount(answer: CandidatesAnswer, draft: readonly WorkflowParam[]): number {
  return answer.candidates.filter((candidate) => !candidate.exposed && !inDraft(candidate, draft))
    .length;
}

/**
 * @param fields - the draft list.
 * @param candidate - the candidate picked.
 * @returns the list with the candidate's field at its end; the list itself when the field is in it already.
 */
export function addCandidate(
  fields: readonly WorkflowParam[],
  candidate: FieldCandidate,
): readonly WorkflowParam[] {
  return inDraft(candidate, fields) ? fields : [...fields, candidate.field];
}

// ---------------------------------------------------------------------------------------------
// The runs a server remembers

/** The most class names a run's line shows. */
const CLASSES_SHOWN = 4;

/**
 * @param run - a run of the server's history.
 * @returns the class names for its line: the first few, then how many more.
 */
export function classesLine(run: ServerRunItem): string {
  const shown = run.classes.slice(0, CLASSES_SHOWN).join(", ");
  const more = run.classes.length - CLASSES_SHOWN;
  return more > 0 ? `${shown} ${strings.importRun.moreClasses(more)}` : shown;
}

/** One run as the import picker draws it. */
export interface RunRow {
  readonly run: ServerRunItem;
  /** The name of the template made from this graph already; null when none (or when it is gone from the project). */
  readonly importedName: string | null;
}

/**
 * @param runs - the server's runs.
 * @param workflows - the project's workflows.
 * @returns the rows to draw; every run stays pickable, an imported one is marked.
 */
export function runRows(
  runs: readonly ServerRunItem[],
  workflows: readonly WorkflowEntry[],
): RunRow[] {
  return runs.map((run) => ({
    run,
    importedName:
      run.imported === null
        ? null
        : (workflows.find((entry) => entry.id === run.imported)?.name ?? null),
  }));
}

/**
 * @param runs - the server's runs.
 * @param wanted - a run id.
 * @returns whether the list has the run.
 */
export function hasRun(runs: readonly ServerRunItem[], wanted: string | null): boolean {
  return wanted !== null && runs.some((run) => run.run === wanted);
}

/**
 * @param name - the name field as typed.
 * @returns the reason the name is refused; null when it is fine or empty (the host names the template).
 */
export function importNameError(name: string): string | null {
  return name.trim() === "" ? null : nameError(name);
}

/**
 * @param target - the place chosen; null when the host picks (there is only one).
 * @param run - the run id.
 * @param name - the name field as typed.
 * @returns the params of `workflow.import_run`.
 */
export function importRunParams(
  target: TargetKey | null,
  run: string,
  name: string,
): ImportRunParams {
  const trimmed = name.trim();
  return {
    ...(target === null ? {} : { target: { provider: target.provider, target: target.target } }),
    run,
    ...(trimmed === "" ? {} : { name: trimmed }),
  };
}

// ---------------------------------------------------------------------------------------------
// The workflows a server has saved

/**
 * @param path - a saved workflow's path (`/` between folders).
 * @returns the file name without its folders and its `.json`.
 */
export function savedName(path: string): string {
  const file = path.slice(path.lastIndexOf("/") + 1);
  return file.replace(/\.json$/iu, "");
}

/**
 * @param path - a saved workflow's path.
 * @returns the folders of the path; empty when the file is at the top.
 */
export function savedFolder(path: string): string {
  const cut = path.lastIndexOf("/");
  return cut < 0 ? "" : path.slice(0, cut);
}

/**
 * @param items - the saved workflows.
 * @param query - what the user typed.
 * @returns the items whose path holds the query, ignoring case; all of them for a blank query.
 */
export function filterSaved(
  items: readonly SavedWorkflowItem[],
  query: string,
): readonly SavedWorkflowItem[] {
  const wanted = query.trim().toLowerCase();
  return wanted === "" ? items : items.filter((item) => item.path.toLowerCase().includes(wanted));
}

/**
 * @param items - the saved workflows.
 * @param path - a path.
 * @returns whether the list has it.
 */
export function hasSaved(items: readonly SavedWorkflowItem[], path: string | null): boolean {
  return path !== null && items.some((item) => item.path === path);
}

/**
 * @param bytes - a file size; null when not known.
 * @returns the size for people (`12.3 KB`); empty when not known.
 */
export function savedSize(bytes: number | null): string {
  if (bytes === null || bytes < 0) return "";
  if (bytes < 1024) return `${String(Math.floor(bytes))} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit] ?? "GB"}`;
}

/**
 * @param path - a saved workflow's path.
 * @returns the name a template made from it starts with: its display name, cut to the name limit.
 */
export function defaultSavedName(path: string): string {
  return Array.from(savedName(path)).slice(0, WORKFLOW_LIMITS.nameChars).join("").trim();
}

/**
 * @param report - the report of the done record of `workflow.import_saved`.
 * @returns the conversion notes in it; none when the report has none.
 */
export function notesOf(report: unknown): string[] {
  if (!isRecord(report) || !isStrings(report["notes"])) return [];
  return report["notes"].filter((note) => note.trim() !== "");
}

/**
 * @param target - the place chosen; null when the host picks (there is only one).
 * @param path - the saved workflow's path.
 * @param name - the name field as typed.
 * @returns the params of `workflow.import_saved`.
 */
export function importSavedParams(
  target: TargetKey | null,
  path: string,
  name: string,
): ImportSavedParams {
  const trimmed = name.trim();
  return {
    ...(target === null ? {} : { target: { provider: target.provider, target: target.target } }),
    path,
    ...(trimmed === "" ? {} : { name: trimmed }),
  };
}

// ---------------------------------------------------------------------------------------------
// The readiness line

/** What the readiness line shows. */
export type ReadinessView =
  /** Nothing: no place to run (the run section says so), or nothing was asked. */
  | { readonly kind: "none" }
  | { readonly kind: "failed"; readonly message: string }
  | {
      readonly kind: "checked";
      /** "준비됨", or what is missing, joined. */
      readonly headline: string;
      readonly ready: boolean;
      readonly missingNodes: readonly string[];
      readonly missingModels: readonly ModelFileUse[];
      readonly unverifiable: readonly ModelFileUse[];
      readonly warnings: readonly string[];
      /**
       * The families found, file to family name, for a place that keeps no declarations (the quiet
       * lines under the headline); files whose family is not known are left out. Empty when `declarable`.
       */
      readonly families: readonly { readonly file: string; readonly family: string }[];
      /** Whether the user can declare a family here. */
      readonly declarable: boolean;
      /** Every model file once (by folder and name) with its family, for the family section; empty unless `declarable`. */
      readonly familyRows: readonly FamilyRowView[];
      /** What the picker offers besides "auto". */
      readonly choices: readonly FamilyChoice[];
      /** Whether the line opens to the lists of what is missing or to the families. */
      readonly expandable: boolean;
    };

/** One model file of the family section. */
export interface FamilyRowView {
  /** `folder/file`: one per file. */
  readonly key: string;
  readonly folder: string;
  readonly file: string;
  /** Whether `file` is the real name, so that a declaration can name it. */
  readonly intact: boolean;
  /** The family's name; null when it is not known. */
  readonly name: string | null;
  readonly evidence: FamilyEvidence;
  /** The picker's value: the declared family's ID, or `AUTO_FAMILY`. */
  readonly selected: string;
}

/** The picker's value of "auto": a family ID never looks like this. */
export const AUTO_FAMILY = "__auto__";

/**
 * @param families - the model files of a readiness answer.
 * @returns each file once (a file two nodes load is one row), in the answer's order.
 */
export function familyRowsOf(families: readonly ModelFileFamily[]): FamilyRowView[] {
  const rows = new Map<string, FamilyRowView>();
  for (const entry of families) {
    const key = `${entry.folder}/${entry.file}`;
    if (rows.has(key)) continue;
    rows.set(key, {
      key,
      folder: entry.folder,
      file: entry.file,
      intact: entry.intact,
      name: entry.family_name,
      evidence: entry.evidence,
      selected: entry.evidence === "declared" && entry.family !== null ? entry.family : AUTO_FAMILY,
    });
  }
  return [...rows.values()];
}

/**
 * @param answer - what the readiness read came to; null when none was asked.
 * @returns what the line shows.
 */
export function readinessView(answer: ReadinessAnswer | null): ReadinessView {
  if (answer === null || answer.target === null) return { kind: "none" };
  if (!answer.ok) return { kind: "failed", message: answer.message };
  const parts: string[] = [];
  if (answer.missing_nodes.length > 0) {
    parts.push(strings.readiness.missingNodes(answer.missing_nodes.length));
  }
  if (answer.missing_models.length > 0) {
    parts.push(strings.readiness.missingModels(answer.missing_models.length));
  }
  if (answer.unverifiable.length > 0) {
    parts.push(strings.readiness.unverifiable(answer.unverifiable.length));
  }
  const families = answer.declarable
    ? []
    : answer.families.flatMap((entry) =>
        entry.family_name === null ? [] : [{ file: entry.file, family: entry.family_name }],
      );
  const rows = answer.declarable ? familyRowsOf(answer.families) : [];
  // A family nobody could tell is said quietly: it never makes the workflow "not ready".
  const unknownFamilies = rows.filter(
    (row) => row.evidence === "unknown" || row.evidence === "conflict",
  ).length;
  const lacking = parts.length;
  if (unknownFamilies > 0) parts.push(strings.readiness.unknownFamilies(unknownFamilies));
  return {
    kind: "checked",
    headline: lacking === 0 ? [strings.readiness.ready, ...parts].join(" · ") : parts.join(" · "),
    ready: lacking === 0,
    missingNodes: answer.missing_nodes,
    missingModels: answer.missing_models,
    unverifiable: answer.unverifiable,
    warnings: answer.warnings,
    families,
    declarable: answer.declarable,
    familyRows: rows,
    choices: answer.family_choices,
    expandable:
      answer.missing_nodes.length > 0 ||
      answer.missing_models.length > 0 ||
      answer.unverifiable.length > 0 ||
      rows.length > 0,
  };
}
