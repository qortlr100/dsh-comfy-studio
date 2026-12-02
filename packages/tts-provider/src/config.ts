/**
 * Parsing and validation of `cs-tts-provider` plugin configuration (`baseURL`, `model`, `voices`, `timeoutMs`).
 * Rejects malformed URLs, URLs carrying user-info/query/fragment, empty/control-character models, and malformed voice
 * specifications without echoing URL strings that might carry credentials.
 *
 * @module @cs/tts-provider/config
 */
import type { SpeechVoice } from "@cs/catalog/types";
import {
  DEFAULT_TTS_TIMEOUT_MS,
  MAX_TTS_MODEL_CHARS,
  MAX_TTS_VOICE_CHARS,
  type TtsEndpointConfig,
} from "./types.ts";

/** Whether text contains ASCII control characters (C0 or DEL). */
export function hasControlChar(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Validated and normalized TTS endpoint configuration. */
export interface ParsedTtsConfig {
  endpointUrl: URL;
  host: string;
  model: string;
  voices: SpeechVoice[];
  apiKeyEnv: string | undefined;
  timeoutMs: number;
}

/**
 * Parse `CS_TTS_BASE_URL` into `<base>/audio/speech`, refusing non-http(s) URLs and any URL carrying user-info,
 * query parameters, or fragments. Never embeds the raw input string in error messages.
 * @param raw - configured base URL.
 * @returns endpoint URL and host, or `{ problem }`.
 */
export function parseBaseURL(
  raw: string,
): { endpointUrl: URL; host: string } | { problem: string } {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return {
      problem:
        "`baseURL` in the cs-tts-provider settings is not a valid URL. Set it to an http(s) `/v1` address.",
    };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return {
      problem: "`baseURL` in the cs-tts-provider settings must be an http or https address.",
    };
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    return {
      problem:
        "`baseURL` in the cs-tts-provider settings must not include user-info, a query string, or a fragment. Pass credentials through `apiKeyEnv`.",
    };
  }
  const speechUrl = new URL(url.href);
  speechUrl.pathname = `${speechUrl.pathname.replace(/\/+$/, "")}/audio/speech`;
  return { endpointUrl: speechUrl, host: speechUrl.host };
}

/**
 * Validate configured TTS `model` name.
 * @param raw - configured model name.
 * @returns trimmed model name or `{ problem }`.
 */
export function parseModel(raw: string): { model: string } | { problem: string } {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { problem: "`model` in the cs-tts-provider settings is empty." };
  }
  if (hasControlChar(trimmed)) {
    return {
      problem:
        "`model` in the cs-tts-provider settings must be one line without control characters.",
    };
  }
  if (Array.from(trimmed).length > MAX_TTS_MODEL_CHARS) {
    return {
      problem: `\`model\` in the cs-tts-provider settings is longer than ${String(MAX_TTS_MODEL_CHARS)} characters.`,
    };
  }
  return { model: trimmed };
}

/**
 * Parse comma-separated `id` or `id:label` voice specifications from `CS_TTS_VOICES`. Empty input yields an empty
 * array (allowing callers to specify any server voice ID).
 * @param raw - optional comma-separated voice list.
 * @returns normalized voices or `{ problem }`.
 */
export function parseVoices(
  raw: string | undefined,
): { voices: SpeechVoice[] } | { problem: string } {
  if (raw === undefined || raw.trim() === "") return { voices: [] };
  const voices: SpeechVoice[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed === "") continue;
    if (hasControlChar(trimmed)) {
      return {
        problem:
          "`voices` in the cs-tts-provider settings must not contain line breaks or control characters.",
      };
    }
    const colon = trimmed.indexOf(":");
    const id = (colon === -1 ? trimmed : trimmed.slice(0, colon)).trim();
    const labelRaw = colon === -1 ? id : trimmed.slice(colon + 1).trim();
    const label = labelRaw === "" ? id : labelRaw;
    if (id === "") {
      return { problem: "Each entry in `voices` must have a non-empty voice ID before `:`." };
    }
    if (
      Array.from(id).length > MAX_TTS_VOICE_CHARS ||
      Array.from(label).length > MAX_TTS_VOICE_CHARS
    ) {
      return {
        problem: `Voice entries in cs-tts-provider settings are at most ${String(MAX_TTS_VOICE_CHARS)} characters.`,
      };
    }
    if (seen.has(id)) continue;
    seen.add(id);
    voices.push({ id, label });
  }
  return { voices };
}

/**
 * Parse the full `tts` configuration group.
 * @param config - configured TTS settings.
 * @returns parsed configuration or `{ problem }`.
 */
export function parseTtsConfig(
  config: TtsEndpointConfig,
): { parsed: ParsedTtsConfig } | { problem: string } {
  const url = parseBaseURL(config.baseURL);
  if ("problem" in url) return url;
  const model = parseModel(config.model);
  if ("problem" in model) return model;
  const voices = parseVoices(config.voices);
  if ("problem" in voices) return voices;
  const apiKeyEnv =
    config.apiKeyEnv === undefined || config.apiKeyEnv.trim() === ""
      ? undefined
      : config.apiKeyEnv.trim();
  const timeoutMs =
    typeof config.timeoutMs === "number" &&
    Number.isFinite(config.timeoutMs) &&
    config.timeoutMs >= 1000
      ? Math.round(config.timeoutMs)
      : DEFAULT_TTS_TIMEOUT_MS;
  return {
    parsed: {
      endpointUrl: url.endpointUrl,
      host: url.host,
      model: model.model,
      voices: voices.voices,
      apiKeyEnv,
      timeoutMs,
    },
  };
}
