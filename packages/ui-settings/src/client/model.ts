// Pure rules of the server form: form state <-> `ServerDraft`, the checks the user sees next to
// the fields before anything is sent, the mirror of the registry's origin rule (a stored secret is
// bound to the kind and the origin it was given for), and what a list row shows. The registry
// checks everything again; these checks only spare a round trip and speak Korean.
// Spec: docs/archive/PLAN_3-5.md "화면"; the rules mirrored are `packages/comfy-servers/src/validate.ts`.

import { KIND_SECRETS, SERVER_LIMITS } from "@cs/comfy-servers/types";
import type {
  ComfyServerKind,
  ListedModelFamily,
  ModelFamilyChoice,
  SecretSlot,
  ServerDraft,
  ServerView,
  TestResult,
} from "@cs/comfy-servers/types";
import type { FormState, SecretInput } from "./contract.ts";

/** Control characters, which a name does not take. */
const CONTROL = /\p{Cc}/u;
/** A volume field or a secret: printable ASCII, no space. */
const PRINTABLE = /^[\x21-\x7E]+$/;
/**
 * A Modal proxy token as the registry reads it: the id and the secret split by a colon or by
 * spaces, either with spaces around it. Copied from `parseProxyToken` in
 * `packages/comfy/src/modal/client.ts`, which the browser half cannot import; the registry stores
 * it as `<id>:<secret>`.
 */
const PROXY_TOKEN = /^\s*([^\s:]+)\s*[:\s]\s*([^\s:]+)\s*$/;

export type NameProblem = "required" | "tooLong" | "control" | "taken";
export type AddressProblem =
  "required" | "tooLong" | "notUrl" | "scheme" | "userinfo" | "queryFragment";
export type VolumeFieldProblem = "required" | "tooLong" | "spaces";
export type SecretProblem = "required" | "tooLong" | "chars" | "modalFormat";

/** What is wrong with the form, field by field. An empty object means it can be sent. */
export interface FormProblems {
  name?: NameProblem;
  baseUrl?: AddressProblem;
  endpoint?: AddressProblem;
  region?: VolumeFieldProblem;
  bucket?: VolumeFieldProblem;
  secrets: Partial<Record<SecretSlot, SecretProblem>>;
}

/** The state of one secret slot of the form: what is stored, and whether it will be used. */
export interface SlotState {
  slot: SecretSlot;
  required: boolean;
  /** The server holds a value for the slot. */
  stored: boolean;
  /** The stored value would be used as the form stands (the kind and the origin are the same). */
  carries: boolean;
  /**
   * The clear control is on and means something: only while the stored value carries over (the
   * flag of an origin the value left is ignored, and nothing is sent for it).
   */
  clearing: boolean;
  /** The server holds a value that the form's kind or origin leaves behind. */
  dropped: boolean;
  /** A required slot with neither a typed value nor a stored one that carries over. */
  needsNew: boolean;
}

/**
 * @returns a form for a new server.
 */
export function emptyForm(): FormState {
  return {
    name: "",
    kind: "local",
    baseUrl: "",
    endpoint: "",
    region: "",
    bucket: "",
    secrets: emptySecrets(),
  };
}

function emptySecrets(): Record<SecretSlot, SecretInput> {
  return {
    key: { text: "", clear: false },
    volume_access_key: { text: "", clear: false },
    volume_secret_key: { text: "", clear: false },
  };
}

/**
 * @param server - a stored server.
 * @returns the form to edit it with: every field as stored, every secret input empty.
 */
export function formOf(server: ServerView): FormState {
  return {
    name: server.name,
    kind: server.kind,
    baseUrl: server.base_url,
    endpoint: server.volume?.endpoint ?? "",
    region: server.volume?.region ?? "",
    bucket: server.volume?.bucket ?? "",
    secrets: emptySecrets(),
  };
}

/**
 * Change the kind. What was typed for a secret does not follow: the same slot means another
 * secret in another kind.
 * @param form - the form.
 * @param kind - the new kind.
 * @returns the form with the new kind and empty secret inputs.
 */
export function changeKind(form: FormState, kind: ComfyServerKind): FormState {
  return form.kind === kind ? form : { ...form, kind, secrets: emptySecrets() };
}

/**
 * @param kind - a kind.
 * @returns the slots it takes, in order, with whether each is required.
 */
export function slotsOf(kind: ComfyServerKind): readonly { slot: SecretSlot; required: boolean }[] {
  return KIND_SECRETS[kind];
}

/**
 * @param address - an address as typed.
 * @returns its origin, or null when it is no address.
 */
function originOf(address: string | undefined): string | null {
  if (address === undefined) return null;
  try {
    return new URL(address.trim()).origin;
  } catch {
    return null;
  }
}

/**
 * Mirror of the registry's `carriesOver`: a stored secret is bound to the kind of the server and
 * to the origin of the address it was given for (`key`: the address; the volume keys: the volume
 * endpoint). A change of the path alone keeps it.
 * @param stored - the server as stored; null for a new server.
 * @param form - the form.
 * @param slot - the slot.
 * @returns the slot's state.
 */
export function slotState(stored: ServerView | null, form: FormState, slot: SecretSlot): SlotState {
  const entry = KIND_SECRETS[form.kind].find((item) => item.slot === slot);
  const required = entry?.required ?? false;
  const holds = stored !== null && stored.secrets[slot] === true;
  let carries = false;
  if (holds && stored.kind === form.kind) {
    const before = originOf(slot === "key" ? stored.base_url : stored.volume?.endpoint);
    const after = originOf(slot === "key" ? form.baseUrl : form.endpoint);
    // An address that does not parse yet is a problem of its own, shown at its field; the notice
    // about the key waits for an address to compare.
    carries = before !== null && (after === null || after === before);
  }
  const typed = form.secrets[slot].text.trim() !== "";
  return {
    slot,
    required,
    stored: holds,
    carries,
    clearing: form.secrets[slot].clear && holds && carries && !required,
    dropped: holds && !carries,
    needsNew: required && !carries && !typed,
  };
}

/**
 * @param stored - the server as stored; null for a new server.
 * @param form - the form.
 * @returns the state of each slot of the form's kind.
 */
export function slotStates(stored: ServerView | null, form: FormState): SlotState[] {
  return KIND_SECRETS[form.kind].map(({ slot }) => slotState(stored, form, slot));
}

/**
 * @param raw - an address as typed.
 * @returns what is wrong with it, or null.
 */
export function addressProblem(raw: string): AddressProblem | null {
  const text = raw.trim();
  if (text === "") return "required";
  if (text.length > SERVER_LIMITS.urlChars) return "tooLong";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "notUrl";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "scheme";
  if (url.username !== "" || url.password !== "") return "userinfo";
  if (url.search !== "" || url.hash !== "" || text.includes("?") || text.includes("#"))
    return "queryFragment";
  return null;
}

/**
 * @param name - a server name.
 * @returns what two names are compared by, as the registry does: compatibility form, no case.
 */
export function nameKey(name: string): string {
  return name.normalize("NFKC").toLowerCase();
}

function volumeProblem(raw: string): VolumeFieldProblem | null {
  const text = raw.trim();
  if (text === "") return "required";
  if (text.length > SERVER_LIMITS.volumeFieldChars) return "tooLong";
  return PRINTABLE.test(text) ? null : "spaces";
}

function secretProblem(kind: ComfyServerKind, slot: SecretSlot, raw: string): SecretProblem | null {
  const text = raw.trim();
  if (text === "") return null;
  if (text.length > SERVER_LIMITS.secretChars) return "tooLong";
  if (kind === "modal" && slot === "key") {
    const token = PROXY_TOKEN.exec(text);
    if (token === null) return "modalFormat";
    return PRINTABLE.test(`${token[1] ?? ""}:${token[2] ?? ""}`) ? null : "chars";
  }
  return PRINTABLE.test(text) ? null : "chars";
}

/**
 * Check the form as the registry will.
 * @param form - the form.
 * @param stored - the server being edited; null for a new one.
 * @param servers - every registered server (for the name clash).
 * @returns the problems found; `secrets` is always there.
 */
export function checkForm(
  form: FormState,
  stored: ServerView | null,
  servers: readonly ServerView[],
): FormProblems {
  const problems: FormProblems = { secrets: {} };
  const name = form.name.trim();
  if (name === "") problems.name = "required";
  else if (name.length > SERVER_LIMITS.nameChars) problems.name = "tooLong";
  else if (CONTROL.test(name)) problems.name = "control";
  else {
    const key = nameKey(name);
    if (servers.some((server) => server.id !== stored?.id && nameKey(server.name) === key))
      problems.name = "taken";
  }
  const base = addressProblem(form.baseUrl);
  if (base !== null) problems.baseUrl = base;
  if (form.kind === "runpod") {
    const endpoint = addressProblem(form.endpoint);
    if (endpoint !== null) problems.endpoint = endpoint;
    const region = volumeProblem(form.region);
    if (region !== null) problems.region = region;
    const bucket = volumeProblem(form.bucket);
    if (bucket !== null) problems.bucket = bucket;
  }
  for (const state of slotStates(stored, form)) {
    const typed = secretProblem(form.kind, state.slot, form.secrets[state.slot].text);
    if (typed !== null) problems.secrets[state.slot] = typed;
    else if (state.needsNew) problems.secrets[state.slot] = "required";
  }
  return problems;
}

/**
 * @param problems - what `checkForm` found.
 * @returns whether anything is wrong.
 */
export function hasProblems(problems: FormProblems): boolean {
  return (
    problems.name !== undefined ||
    problems.baseUrl !== undefined ||
    problems.endpoint !== undefined ||
    problems.region !== undefined ||
    problems.bucket !== undefined ||
    Object.keys(problems.secrets).length > 0
  );
}

/**
 * The draft the routes take. A secret: a typed value replaces the stored one; the clear control
 * removes it (only for a slot the kind does not require and a stored value that carries over);
 * an empty input is left out, which keeps what is stored.
 * @param form - the form.
 * @param stored - the server being edited; null for a new one.
 * @returns the draft.
 */
export function buildDraft(form: FormState, stored: ServerView | null): ServerDraft {
  const secrets: Partial<Record<SecretSlot, string | null>> = {};
  for (const state of slotStates(stored, form)) {
    const input = form.secrets[state.slot];
    const typed = input.text.trim();
    if (typed !== "") secrets[state.slot] = typed;
    else if (state.clearing) secrets[state.slot] = null;
  }
  return {
    name: form.name.trim(),
    kind: form.kind,
    base_url: form.baseUrl.trim(),
    ...(form.kind === "runpod"
      ? {
          volume: {
            endpoint: form.endpoint.trim(),
            region: form.region.trim(),
            bucket: form.bucket.trim(),
          },
        }
      : {}),
    ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
  };
}

/** One secret of a list row. */
export interface RowSecret {
  slot: SecretSlot;
  stored: boolean;
  required: boolean;
}

/**
 * @param server - a stored server.
 * @returns its secrets by the slots of its kind, and whether one the kind requires is missing.
 */
export function rowSecrets(server: ServerView): { secrets: RowSecret[]; missing: boolean } {
  const secrets = KIND_SECRETS[server.kind].map(({ slot, required }) => ({
    slot,
    required,
    stored: server.secrets[slot] === true,
  }));
  return { secrets, missing: secrets.some((secret) => secret.required && !secret.stored) };
}

/**
 * @param result - a connection test's result.
 * @returns the devices of a successful one, joined for a line; empty otherwise.
 */
export function devicesText(result: TestResult): string {
  return result.ok ? result.devices.join(", ") : "";
}

/**
 * @param files - the file names of a folder.
 * @param query - what the user typed.
 * @returns the names that hold every word of the query, without case; all of them for an empty query.
 */
export function filterFiles(files: readonly string[], query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...files];
  return files.filter((file) => {
    const lower = file.toLowerCase();
    return words.every((word) => lower.includes(word));
  });
}

/**
 * @param folders - the folders a listing can be asked for.
 * @returns the one to open first: `checkpoints` when there is one, else the first.
 */
export function defaultFolder(folders: readonly string[]): string | null {
  return folders.includes("checkpoints") ? "checkpoints" : (folders[0] ?? null);
}

/** The `Select` value of "auto": a family ID never looks like this. */
export const AUTO_FAMILY = "__auto__";

/** What a family row shows: the family in force by name, how it was told, and the auto choice's hint. */
export interface FamilyRow {
  /** The family's name; null when none is known. */
  name: string | null;
  evidence: ListedModelFamily["evidence"];
  /** The `Select` value: the declared family's ID, or `AUTO_FAMILY`. */
  selected: string;
  /** The name of what the file name alone tells; null when it tells none. */
  detectedName: string | null;
}

/**
 * @param families - the listing's family entries; absent for a folder without families or an older host.
 * @param choices - the families a user can pick.
 * @returns the rows by file name. An empty map when there are no entries.
 */
export function familyRows(
  families: readonly ListedModelFamily[] | undefined,
  choices: readonly ModelFamilyChoice[] | undefined,
): Map<string, FamilyRow> {
  const names = new Map((choices ?? []).map((choice) => [choice.id, choice.name]));
  const rows = new Map<string, FamilyRow>();
  for (const entry of families ?? []) {
    rows.set(entry.file, {
      name: entry.family === null ? null : (names.get(entry.family) ?? entry.family),
      evidence: entry.evidence,
      selected: entry.evidence === "declared" && entry.family !== null ? entry.family : AUTO_FAMILY,
      detectedName: entry.detected === null ? null : (names.get(entry.detected) ?? entry.detected),
    });
  }
  return rows;
}
