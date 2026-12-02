/**
 * The OpenAI-compatible external image generation provider plugin (`@cs/image-provider`). When configured with
 * `baseURL` and `model` (usually via `CS_IMAGE_BASE_URL` and `CS_IMAGE_MODEL`), it registers
 * `{ primitive: "image", provider: "image-api", target: "default" }` on `ctx.csCatalog`. Without usable settings it
 * logs a warning (when partially/invalidly configured) and registers nothing, keeping `image` tools hidden.
 *
 * @module @cs/image-provider
 */
import type {} from "@cs/catalog";
import type {} from "@deepseek-ai/dsh-credentials";
import type { Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { parseImageConfig } from "./config.ts";
import { imageEntry } from "./entry.ts";
import { resolveApiKey, type KeyEnvironment } from "./redact.ts";
import {
  DEFAULT_IMAGE_TIMEOUT_MS,
  type ImageEndpointConfig,
  type ImageProviderConfig,
} from "./types.ts";

export {
  hasControlChar,
  isLoopbackHostname,
  parseBaseURL,
  parseImageConfig,
  parseModel,
  parseModels,
  type ParsedImageConfig,
} from "./config.ts";
export { imageEntry, sniffImageFormat, validateImageDraft, type ImageEntryDeps } from "./entry.ts";
export {
  excerpt,
  ImageKeyError,
  readCappedBytes,
  readCappedText,
  redact,
  resolveApiKey,
} from "./redact.ts";
export {
  defaultLookupAddresses,
  isDisallowedIpAddress,
  resolveAndValidateDownload,
  type AddressPolicy,
  type LookupAddresses,
  type ResolvedAddress,
} from "./ssrf.ts";
export * from "./types.ts";

/** The plugin's name. */
export const name = "cs-image-provider";

/** The catalog service this plugin registers its `image` entry into. */
export const inject = ["csCatalog"];

/** `cs-image-provider` plugin configuration. */
export type Config = ImageProviderConfig;

const imageGroup = z.object({
  baseURL: z.string().required(),
  model: z.string().required(),
  apiKeyEnv: z.string().role("credential-ref"),
  models: z.string(),
  supportsEdit: z.boolean().default(true),
  timeoutMs: z.natural().min(1000).default(DEFAULT_IMAGE_TIMEOUT_MS),
});

// `.default(undefined)` keeps an absent group absent (matches `@cs/media` `transcription` and `@cs/tts-provider`).
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- widening to include undefined.
const optionalImage = imageGroup as z<ImageEndpointConfig | undefined>;

/** Loader validation. */
export const Config: z<Config> = z.object({
  image: optionalImage.default(undefined),
});

function isKeyEnvironment(value: unknown): value is KeyEnvironment {
  return (
    typeof value === "object" && value !== null && "get" in value && typeof value.get === "function"
  );
}

/**
 * Register the configured OpenAI-compatible image generation/editing endpoint in `ctx.csCatalog` inside `ctx.effect`.
 * @param ctx - plugin context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const { image } = config;
  if (image === undefined) return;
  const checked = parseImageConfig(image);
  if ("problem" in checked) {
    ctx
      .logger("csImageProvider")
      .warn("%s External image generation is disabled.", checked.problem);
    return;
  }
  const launchEnvironment = (): KeyEnvironment | undefined => {
    const service: unknown = ctx.get("launchEnvironment");
    return isKeyEnvironment(service) ? service : undefined;
  };
  const entry = imageEntry({
    parsed: checked.parsed,
    fetch: globalThis.fetch,
    apiKey: () =>
      resolveApiKey(ctx.get("credentials"), checked.parsed.apiKeyEnv, launchEnvironment()),
  });
  ctx.effect(() => ctx.csCatalog.register(entry), "csImageProvider entry");
}
