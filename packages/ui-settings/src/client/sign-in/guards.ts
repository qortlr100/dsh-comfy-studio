// Type guards for what the sign-in routes answer (`@cs/sign-in/types`). The answers arrive as
// `unknown`; the actions keep only what has the shape the screen reads.

import type {
  WireAttempt,
  WireFlow,
  WireMethod,
  WireNotice,
  WirePrompt,
  WirePromptOption,
} from "@cs/sign-in/types";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || isString(value);
}

function isMethod(value: unknown): value is WireMethod {
  return isObject(value) && isString(value["id"]) && isString(value["label"]);
}

function isNotice(value: unknown): value is WireNotice {
  return (
    isObject(value) &&
    isString(value["message"]) &&
    isOptionalString(value["url"]) &&
    isOptionalString(value["code"])
  );
}

function isOption(value: unknown): value is WirePromptOption {
  return (
    isObject(value) &&
    isString(value["id"]) &&
    isString(value["label"]) &&
    isOptionalString(value["description"])
  );
}

function isPrompt(value: unknown): value is WirePrompt {
  if (!isObject(value)) return false;
  const { id, kind, message, placeholder, options } = value;
  if (!isString(id) || !isString(message) || !isOptionalString(placeholder)) return false;
  if (kind !== "text" && kind !== "secret" && kind !== "select") return false;
  if (options === undefined) return kind !== "select";
  return Array.isArray(options) && options.every(isOption);
}

/**
 * @param value - an answer's part.
 * @returns whether it is an attempt as the routes answer it.
 */
export function isWireAttempt(value: unknown): value is WireAttempt {
  if (!isObject(value)) return false;
  const { id, key, method, status, version, notices, prompt, error } = value;
  if (!isString(id) || !isString(key) || !isString(method)) return false;
  if (
    status !== "running" &&
    status !== "authorized" &&
    status !== "cancelled" &&
    status !== "failed"
  )
    return false;
  if (typeof version !== "number" || !Number.isFinite(version)) return false;
  if (!Array.isArray(notices) || !notices.every(isNotice)) return false;
  if (prompt !== null && !isPrompt(prompt)) return false;
  return isOptionalString(error);
}

function isFlow(value: unknown): value is WireFlow {
  if (!isObject(value)) return false;
  const { key, label, methods, signedIn, attempt } = value;
  return (
    isString(key) &&
    isString(label) &&
    Array.isArray(methods) &&
    methods.length > 0 &&
    methods.every(isMethod) &&
    typeof signedIn === "boolean" &&
    (attempt === null || isWireAttempt(attempt))
  );
}

/**
 * @param value - an answer.
 * @returns the flows of `{ flows }`, or null when it is not that.
 */
export function flowsOf(value: unknown): WireFlow[] | null {
  if (!isObject(value) || !Array.isArray(value["flows"])) return null;
  const list: unknown[] = value["flows"];
  return list.every(isFlow) ? list : null;
}

/**
 * @param value - an answer.
 * @returns the attempt of `{ attempt }`, or null when it is not that.
 */
export function attemptOf(value: unknown): WireAttempt | null {
  return isObject(value) && isWireAttempt(value["attempt"]) ? value["attempt"] : null;
}

/**
 * @param value - an answer.
 * @returns whether it is the sign-out route's `{ ok: true }`.
 */
export function isSignedOut(value: unknown): boolean {
  return isObject(value) && value["ok"] === true;
}
