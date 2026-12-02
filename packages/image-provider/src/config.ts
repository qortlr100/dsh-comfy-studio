/**
 * Parsing and validation of `cs-image-provider` plugin configuration (`baseURL`, `model`, `models`, `supportsEdit`,
 * `timeoutMs`). Rejects malformed URLs, URLs carrying user-info/query/fragment, empty/control-character models, and
 * malformed model lists without echoing strings that might carry credentials.
 *
 * @module @cs/image-provider/config
 */
import type { ImageModel } from "@cs/catalog/types";
import {
  DEFAULT_IMAGE_TIMEOUT_MS,
  MAX_IMAGE_MODEL_CHARS,
  type ImageEndpointConfig,
} from "./types.ts";

/** Whether text contains ASCII control characters (C0 or DEL). */
export function hasControlChar(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Whether a URL hostname resolves to a loopback address. */
export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.startsWith("127.") ||
    lower === "::1" ||
    lower === "[::1]" ||
    lower.startsWith("[::ffff:127.") ||
    lower.startsWith("[::ffff:7f")
  );
}

/** Validated and normalized external image API endpoint configuration. */
export interface ParsedImageConfig {
  baseUrl: URL;
  origin: string;
  isLoopbackOrigin: boolean;
  generationsUrl: URL;
  editsUrl: URL;
  host: string;
  defaultModel: string;
  models: ImageModel[];
  supportsEdit: boolean;
  apiKeyEnv: string | undefined;
  timeoutMs: number;
}

/**
 * Parse `CS_IMAGE_BASE_URL` into `<base>/images/generations` and `<base>/images/edits`, refusing non-http(s) URLs and
 * any URL carrying user-info, query parameters, or fragments. Never embeds raw input text in error messages.
 * @param raw - configured base URL.
 * @returns parsed URL endpoints or `{ problem }`.
 */
export function parseBaseURL(raw: string):
  | {
      baseUrl: URL;
      origin: string;
      isLoopbackOrigin: boolean;
      generationsUrl: URL;
      editsUrl: URL;
      host: string;
    }
  | { problem: string } {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return {
      problem:
        "`baseURL` in the cs-image-provider settings is not a valid URL. Set it to an http(s) `/v1` address.",
    };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return {
      problem: "`baseURL` in the cs-image-provider settings must be an http or https address.",
    };
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    return {
      problem:
        "`baseURL` in the cs-image-provider settings must not include user-info, a query string, or a fragment. Pass credentials through `apiKeyEnv`.",
    };
  }
  const cleanPath = url.pathname.replace(/\/+$/, "");
  const generationsUrl = new URL(url.href);
  generationsUrl.pathname = `${cleanPath}/images/generations`;
  const editsUrl = new URL(url.href);
  editsUrl.pathname = `${cleanPath}/images/edits`;
  return {
    baseUrl: url,
    origin: url.origin,
    isLoopbackOrigin: isLoopbackHostname(url.hostname),
    generationsUrl,
    editsUrl,
    host: url.host,
  };
}

/**
 * Validate configured default image `model` identifier.
 * @param raw - configured default model ID.
 * @returns trimmed model ID or `{ problem }`.
 */
export function parseModel(raw: string): { model: string } | { problem: string } {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { problem: "`model` in the cs-image-provider settings is empty." };
  }
  if (hasControlChar(trimmed)) {
    return {
      problem:
        "`model` in the cs-image-provider settings must be one line without control characters.",
    };
  }
  if (Array.from(trimmed).length > MAX_IMAGE_MODEL_CHARS) {
    return {
      problem: `\`model\` in the cs-image-provider settings is longer than ${String(MAX_IMAGE_MODEL_CHARS)} characters.`,
    };
  }
  return { model: trimmed };
}

/**
 * Parse comma-separated `id` or `id:label` model entries from `CS_IMAGE_MODELS`, always ensuring `defaultModel` is
 * present in the returned list and deduplicating IDs.
 * @param defaultModel - validated default model ID.
 * @param raw - optional comma-separated additional models list.
 * @returns normalized model list or `{ problem }`.
 */
export function parseModels(
  defaultModel: string,
  raw: string | undefined,
): { models: ImageModel[] } | { problem: string } {
  const models: ImageModel[] = [];
  const seen = new Set<string>();
  if (raw !== undefined && raw.trim() !== "") {
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (trimmed === "") continue;
      if (hasControlChar(trimmed)) {
        return {
          problem:
            "`models` in the cs-image-provider settings must not contain line breaks or control characters.",
        };
      }
      const colon = trimmed.indexOf(":");
      const id = (colon === -1 ? trimmed : trimmed.slice(0, colon)).trim();
      const labelRaw = colon === -1 ? id : trimmed.slice(colon + 1).trim();
      const label = labelRaw === "" ? id : labelRaw;
      if (id === "") {
        return { problem: "Each entry in `models` must have a non-empty model ID before `:`." };
      }
      if (
        Array.from(id).length > MAX_IMAGE_MODEL_CHARS ||
        Array.from(label).length > MAX_IMAGE_MODEL_CHARS
      ) {
        return {
          problem: `Model entries in cs-image-provider settings are at most ${String(MAX_IMAGE_MODEL_CHARS)} characters.`,
        };
      }
      if (seen.has(id)) continue;
      seen.add(id);
      models.push({ id, label });
    }
  }
  if (!seen.has(defaultModel)) {
    models.unshift({ id: defaultModel, label: defaultModel });
  }
  return { models };
}

/**
 * Parse the full `image` configuration group.
 * @param config - configured image provider settings.
 * @returns parsed configuration or `{ problem }`.
 */
export function parseImageConfig(
  config: ImageEndpointConfig,
): { parsed: ParsedImageConfig } | { problem: string } {
  const url = parseBaseURL(config.baseURL);
  if ("problem" in url) return url;
  const model = parseModel(config.model);
  if ("problem" in model) return model;
  const models = parseModels(model.model, config.models);
  if ("problem" in models) return models;
  const apiKeyEnv =
    config.apiKeyEnv === undefined || config.apiKeyEnv.trim() === ""
      ? undefined
      : config.apiKeyEnv.trim();
  const timeoutMs =
    typeof config.timeoutMs === "number" &&
    Number.isFinite(config.timeoutMs) &&
    config.timeoutMs >= 1000
      ? Math.round(config.timeoutMs)
      : DEFAULT_IMAGE_TIMEOUT_MS;
  return {
    parsed: {
      baseUrl: url.baseUrl,
      origin: url.origin,
      isLoopbackOrigin: url.isLoopbackOrigin,
      generationsUrl: url.generationsUrl,
      editsUrl: url.editsUrl,
      host: url.host,
      defaultModel: model.model,
      models: models.models,
      supportsEdit: config.supportsEdit ?? true,
      apiKeyEnv,
      timeoutMs,
    },
  };
}
