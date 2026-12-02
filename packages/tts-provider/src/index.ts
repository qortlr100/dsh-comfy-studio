/**
 * The OpenAI-compatible TTS generation provider plugin (`@cs/tts-provider`). When configured with `baseURL` and
 * `model` (usually via `CS_TTS_BASE_URL` and `CS_TTS_MODEL`), it registers `{ primitive: "speech", provider: "tts",
 * target: "default" }` on `ctx.csCatalog`. Without usable settings it logs a warning (when partially/invalidly set)
 * and registers nothing, keeping `speech` tools hidden until configured.
 *
 * @module @cs/tts-provider
 */
import type {} from "@cs/catalog";
import type {} from "@deepseek-ai/dsh-credentials";
import type { Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { parseTtsConfig } from "./config.ts";
import { ttsEntry } from "./entry.ts";
import { resolveApiKey, type KeyEnvironment } from "./redact.ts";
import { DEFAULT_TTS_TIMEOUT_MS, type TtsConfig, type TtsEndpointConfig } from "./types.ts";

export {
  parseBaseURL,
  parseModel,
  parseTtsConfig,
  parseVoices,
  type ParsedTtsConfig,
} from "./config.ts";
export { ttsEntry, validateSpeechDraft, type TtsEntryDeps } from "./entry.ts";
export {
  excerpt,
  readCappedBytes,
  readCappedText,
  redact,
  resolveApiKey,
  TtsKeyError,
} from "./redact.ts";
export * from "./types.ts";

/** The plugin's name. */
export const name = "cs-tts-provider";

/** The catalog service this plugin registers its `speech` entry into. */
export const inject = ["csCatalog"];

/** `cs-tts-provider` plugin configuration. */
export type Config = TtsConfig;

const ttsGroup = z.object({
  baseURL: z.string().required(),
  model: z.string().required(),
  apiKeyEnv: z.string().role("credential-ref"),
  voices: z.string(),
  timeoutMs: z.natural().min(1000).default(DEFAULT_TTS_TIMEOUT_MS),
});

// `.default(undefined)` keeps an absent group absent (matches `@cs/media` `transcription`).
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- widening to include undefined.
const optionalTts = ttsGroup as z<TtsEndpointConfig | undefined>;

/** Loader validation. */
export const Config: z<Config> = z.object({
  tts: optionalTts.default(undefined),
});

function isKeyEnvironment(value: unknown): value is KeyEnvironment {
  return (
    typeof value === "object" && value !== null && "get" in value && typeof value.get === "function"
  );
}

/**
 * Register the configured OpenAI-compatible TTS endpoint in `ctx.csCatalog` inside `ctx.effect`.
 * @param ctx - plugin context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const { tts } = config;
  if (tts === undefined) return;
  const checked = parseTtsConfig(tts);
  if ("problem" in checked) {
    ctx.logger("csTtsProvider").warn("%s Speech synthesis is disabled.", checked.problem);
    return;
  }
  const launchEnvironment = (): KeyEnvironment | undefined => {
    const service: unknown = ctx.get("launchEnvironment");
    return isKeyEnvironment(service) ? service : undefined;
  };
  const entry = ttsEntry({
    parsed: checked.parsed,
    fetch: globalThis.fetch,
    apiKey: () =>
      resolveApiKey(ctx.get("credentials"), checked.parsed.apiKeyEnv, launchEnvironment()),
  });
  ctx.effect(() => ctx.csCatalog.register(entry), "csTtsProvider entry");
}
