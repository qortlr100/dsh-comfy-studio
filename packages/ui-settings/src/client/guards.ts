// Type guards for what the registry's routes answer (`@cs/comfy-servers/types`). The answers
// arrive as `unknown`; the actions keep only what has the shape the screen reads.

import { COMFY_SERVER_KINDS, SECRET_SLOTS } from "@cs/comfy-servers/types";
import type {
  ListedModelFamily,
  ModelFamilyChoice,
  ModelsResult,
  ServerView,
  TestResult,
} from "@cs/comfy-servers/types";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

/**
 * @param value - an answer's part.
 * @returns whether it is a server as the routes answer it.
 */
export function isServerView(value: unknown): value is ServerView {
  if (!isObject(value)) return false;
  const { id, name, kind, base_url: url, secrets, volume } = value;
  if (!isString(id) || !isString(name) || !isString(url)) return false;
  if (!isString(kind) || !(COMFY_SERVER_KINDS as readonly string[]).includes(kind)) return false;
  if (!isObject(secrets)) return false;
  for (const [slot, stored] of Object.entries(secrets)) {
    if (!(SECRET_SLOTS as readonly string[]).includes(slot) || typeof stored !== "boolean")
      return false;
  }
  if (volume !== undefined) {
    if (!isObject(volume)) return false;
    if (!isString(volume["endpoint"]) || !isString(volume["region"]) || !isString(volume["bucket"]))
      return false;
  }
  return true;
}

/**
 * @param value - an answer.
 * @returns the servers of `{ servers }`, or null when it is not that.
 */
export function serversOf(value: unknown): ServerView[] | null {
  if (!isObject(value) || !Array.isArray(value["servers"])) return null;
  const list: unknown[] = value["servers"];
  return list.every(isServerView) ? list : null;
}

/**
 * @param value - an answer.
 * @returns the server of `{ server }`, or null when it is not that.
 */
export function serverOf(value: unknown): ServerView | null {
  return isObject(value) && isServerView(value["server"]) ? value["server"] : null;
}

/**
 * @param value - an answer.
 * @returns whether it is a connection test's result.
 */
export function isTestResult(value: unknown): value is TestResult {
  if (!isObject(value)) return false;
  if (value["ok"] === true) {
    return (
      (value["version"] === null || isString(value["version"])) && isStringList(value["devices"])
    );
  }
  return value["ok"] === false && isString(value["message"]);
}

const EVIDENCES: readonly unknown[] = ["declared", "filename", "unknown", "conflict"];

function isListedFamily(value: unknown): value is ListedModelFamily {
  return (
    isObject(value) &&
    isString(value["file"]) &&
    (value["family"] === null || isString(value["family"])) &&
    EVIDENCES.includes(value["evidence"]) &&
    (value["detected"] === null || isString(value["detected"]))
  );
}

function isChoice(value: unknown): value is ModelFamilyChoice {
  return isObject(value) && isString(value["id"]) && isString(value["name"]);
}

/**
 * @param value - an answer.
 * @returns whether it is a model listing's result. `families` and `choices` may be absent (a folder
 *   without families, an older host); when present they must have their shape.
 */
export function isModelsResult(value: unknown): value is ModelsResult {
  if (!isObject(value)) return false;
  if (value["supported"] === false) return true;
  if (value["supported"] !== true) return false;
  if (value["ok"] === true) {
    const { families, choices } = value;
    return (
      isStringList(value["files"]) &&
      (families === undefined || (Array.isArray(families) && families.every(isListedFamily))) &&
      (choices === undefined || (Array.isArray(choices) && choices.every(isChoice)))
    );
  }
  return value["ok"] === false && isString(value["message"]);
}

/**
 * @param value - an answer.
 * @returns the folders of `{ folders }`, or null when it is not that.
 */
export function foldersOf(value: unknown): string[] | null {
  return isObject(value) && isStringList(value["folders"]) ? value["folders"] : null;
}

/**
 * @param value - an answer.
 * @returns whether it is the delete route's `{ ok: true }`.
 */
export function isDeleted(value: unknown): boolean {
  return isObject(value) && value["ok"] === true;
}

/**
 * @param value - an answer.
 * @returns whether it is a family declaration's `{ ok: true }`.
 */
export const isDeclared = isDeleted;
