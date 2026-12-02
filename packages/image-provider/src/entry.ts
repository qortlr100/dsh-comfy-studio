/**
 * The `image` catalog entry for an OpenAI-compatible `/v1/images/generations` and `/v1/images/edits` server
 * (`@cs/image-provider`).
 *
 * Enforces {@link CatalogEntry} semantics: lazy execution on iteration, `RequestRejected` on client/validation
 * refusal, redirect blocking on API submission (`redirect: "error"` + 3xx), origin-scoped credentials on signed-URL
 * downloads (never sending `Authorization` off-origin), image magic-byte validation, 64 MiB output cap, `401`/`403`
 * body suppression, and complete secret/query-token redaction before anything leaves this module.
 *
 * @module @cs/image-provider/entry
 */
import { openAsBlob } from "node:fs";
import { writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { IMAGE_BACKGROUNDS, IMAGE_FORMATS, IMAGE_QUALITIES, RequestRejected } from "@cs/catalog";
import type {
  CatalogEntry,
  ImageBackground,
  ImageDraft,
  ImageFacts,
  ImageFormat,
  ImageQuality,
  ImageRequest,
  ImageRunEvent,
  RunOptions,
} from "@cs/catalog/types";
import type { AssetId } from "@cs/project/types";
import { isCredentialRefName } from "@deepseek-ai/dsh-credentials";
import { z as zod } from "zod";
import { hasControlChar, type ParsedImageConfig } from "./config.ts";
import { excerpt, readCappedBytes, readCappedText, redact, ImageKeyError } from "./redact.ts";
import {
  defaultLookupAddresses,
  fetchPinnedGet,
  isPrivateIpLiteral,
  resolveAndValidateDownload,
  type AddressPolicy,
  type LookupAddresses,
} from "./ssrf.ts";
import {
  ERROR_BODY_LIMIT_BYTES,
  IMAGE_DIMENSION_BOUNDS,
  IMAGE_PROVIDER,
  IMAGE_TARGET,
  JSON_ANSWER_LIMIT_BYTES,
  MAX_EDIT_IMAGES,
  MAX_IMAGE_COUNT,
  MAX_IMAGE_INPUT_BYTES,
  MAX_IMAGE_MODEL_CHARS,
  MAX_IMAGE_OUTPUT_BYTES,
  MAX_IMAGE_PROMPT_CHARS,
  MAX_RESPONSE_ITEMS,
  STANDARD_IMAGE_SIZES,
} from "./types.ts";

interface OutputFormatInfo {
  mime: string;
  ext: ImageFormat;
}

const FORMAT_INFO: Record<ImageFormat, OutputFormatInfo> = {
  png: { mime: "image/png", ext: "png" },
  jpeg: { mime: "image/jpeg", ext: "jpeg" },
  webp: { mime: "image/webp", ext: "webp" },
};

const MAX_REDIRECT_HOPS = 5;
const DIMENSION_SIZE = /^([1-9]\d{1,3})x([1-9]\d{1,3})$/;

const responseSchema = zod.object({
  data: zod
    .array(
      zod.object({
        b64_json: zod.string().optional(),
        url: zod.string().optional(),
        revised_prompt: zod.string().optional(),
      }),
    )
    .min(1)
    .max(MAX_RESPONSE_ITEMS),
});

/** Dependencies supplied to {@link imageEntry}. */
export interface ImageEntryDeps {
  parsed: ParsedImageConfig;
  fetch: typeof globalThis.fetch;
  /** Resolve the API key fresh for each call; never cached. */
  apiKey: () => Promise<string | undefined>;
  /** Optional hostname resolver for download SSRF checks (defaults to `node:dns/promises` lookup). */
  lookup?: LookupAddresses;
}

function isImageFormat(value: unknown): value is ImageFormat {
  return typeof value === "string" && IMAGE_FORMATS.some((fmt) => fmt === value);
}

function isImageQuality(value: unknown): value is ImageQuality {
  return typeof value === "string" && IMAGE_QUALITIES.some((q) => q === value);
}

function isImageBackground(value: unknown): value is ImageBackground {
  return typeof value === "string" && IMAGE_BACKGROUNDS.some((bg) => bg === value);
}

function isRedirectRefusal(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && /redirect/i.test(cause.message);
}

function abortError(signal: AbortSignal | undefined): Error {
  return signal?.reason instanceof Error
    ? signal.reason
    : new Error("Image generation was cancelled.");
}

function safeInputFilename(
  asset: AssetId,
  originalName: string,
  role: "image" | "mask",
  extFallback: string,
): string {
  const rawExt = extname(originalName).toLowerCase();
  const ext = /^\.[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : `.${extFallback}`;
  return `cs_${role}_${String(asset).slice(0, 12)}${ext}`;
}

/**
 * Inspect actual image header bytes (and non-HTML/JSON MIME) so invalid or spoofed error payloads are rejected.
 */
export function sniffImageFormat(
  bytes: Uint8Array,
  contentTypeHeader: string | null,
): OutputFormatInfo | null {
  if (bytes.byteLength === 0) return null;
  const rawMime = contentTypeHeader?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    rawMime.startsWith("text/") ||
    rawMime === "application/json" ||
    rawMime === "application/xhtml+xml"
  ) {
    return null;
  }
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return FORMAT_INFO.png;
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return FORMAT_INFO.jpeg;
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return FORMAT_INFO.webp;
  }
  return null;
}

function downloadPolicy(parsed: ParsedImageConfig, targetUrl: URL): AddressPolicy {
  const allowLoopback = parsed.isLoopbackOrigin;
  const allowPrivate =
    allowLoopback ||
    isPrivateIpLiteral(parsed.baseUrl.hostname) ||
    targetUrl.origin === parsed.origin;
  return { allowLoopback, allowPrivate };
}

async function downloadImageUrl(
  rawUrl: string,
  parsed: ParsedImageConfig,
  fetchImpl: typeof globalThis.fetch,
  lookupFn: LookupAddresses,
  key: string | undefined,
  signal: AbortSignal,
  outerSignal: AbortSignal | undefined,
): Promise<{ bytes: Uint8Array; info: OutputFormatInfo }> {
  const usePinnedTransport = fetchImpl === globalThis.fetch;
  let initialTarget: URL;
  try {
    initialTarget = new URL(rawUrl);
  } catch {
    throw new Error("The image server returned a malformed output URL.");
  }
  const initialValidated = await resolveAndValidateDownload(
    rawUrl,
    downloadPolicy(parsed, initialTarget),
    lookupFn,
  );
  let current = initialValidated.url;
  let currentAddresses = initialValidated.addresses;
  // Only carry the API key while the download stays on the exact API origin.
  let allowAuth = current.origin === parsed.origin;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    let response: Response;
    try {
      const headers: Record<string, string> = {};
      if (allowAuth && key !== undefined) headers["Authorization"] = `Bearer ${key}`;
      response = usePinnedTransport
        ? await fetchPinnedGet(current, currentAddresses, headers, signal)
        : await fetchImpl(current, {
            method: "GET",
            headers,
            signal,
            redirect: "manual",
          });
    } catch (error) {
      if (outerSignal?.aborted) throw abortError(outerSignal);
      const detail =
        error instanceof Error ? excerpt(error.message, key) : "download request failed";
      throw new Error(`Could not download generated image (${detail}).`, { cause: error });
    }

    if (response.status >= 300 && response.status <= 399) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (location === null || location.trim() === "") {
        throw new Error("Image download redirect did not include a destination.");
      }
      if (hop === MAX_REDIRECT_HOPS) {
        throw new Error("Image download exceeded the maximum redirect hops.");
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, current);
      } catch (error) {
        throw new Error("Invalid image download redirect target.", { cause: error });
      }
      const nextValidated = await resolveAndValidateDownload(
        nextUrl.href,
        downloadPolicy(parsed, nextUrl),
        lookupFn,
      );
      allowAuth = allowAuth && nextValidated.url.origin === parsed.origin;
      current = nextValidated.url;
      currentAddresses = nextValidated.addresses;
      continue;
    }

    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Downloading generated image answered ${String(response.status)}.`);
    }
    if (response.status < 200 || response.status > 299) {
      const read = await readCappedText(response, ERROR_BODY_LIMIT_BYTES);
      const quoted = excerpt(read.text, key);
      throw new Error(
        `Downloading generated image answered ${String(response.status)}${quoted === "" ? "" : `: ${quoted}`}.`,
      );
    }

    const received = await readCappedBytes(response, MAX_IMAGE_OUTPUT_BYTES);
    if (received.over) {
      throw new Error(
        `Downloaded image exceeded the ${String(MAX_IMAGE_OUTPUT_BYTES / 1024 / 1024)} MiB limit.`,
      );
    }
    const info = sniffImageFormat(received.bytes, response.headers.get("content-type"));
    if (info === null) {
      throw new Error("Downloaded image URL did not return a valid PNG, JPEG, or WebP image.");
    }
    return { bytes: received.bytes, info };
  }

  throw new Error("Image download did not complete.");
}

/**
 * Validate an `ImageDraft` or `ImageRequest` against provider bounds and configured models.
 * @param draft - draft or request to validate.
 * @param parsed - validated endpoint configuration.
 * @returns problem sentences (empty when valid).
 */
export function validateImageDraft(draft: ImageDraft, parsed: ParsedImageConfig): string[] {
  const problems: string[] = [];
  if (draft.prompt.trim() === "") {
    problems.push("`prompt` must not be empty.");
  } else if (Array.from(draft.prompt).length > MAX_IMAGE_PROMPT_CHARS) {
    problems.push(`\`prompt\` exceeds the ${String(MAX_IMAGE_PROMPT_CHARS)}-character limit.`);
  }

  if (draft.model !== undefined) {
    const model = draft.model.trim();
    if (model === "" || hasControlChar(model)) {
      problems.push("`model` must be one non-empty line without control characters.");
    } else if (Array.from(model).length > MAX_IMAGE_MODEL_CHARS) {
      problems.push(`\`model\` must be at most ${String(MAX_IMAGE_MODEL_CHARS)} characters.`);
    } else if (!parsed.models.some((candidate) => candidate.id === model)) {
      const listed = parsed.models.map((item) => item.id).join(", ");
      problems.push(`Unknown model ${JSON.stringify(model)}. Available models: ${listed}.`);
    }
  }

  if (draft.size !== undefined) {
    const size = draft.size.trim();
    if (size !== "auto") {
      const match = DIMENSION_SIZE.exec(size);
      const [minDim, maxDim] = IMAGE_DIMENSION_BOUNDS;
      const w = match === null ? 0 : Number(match[1]);
      const h = match === null ? 0 : Number(match[2]);
      if (match === null || w < minDim || w > maxDim || h < minDim || h > maxDim) {
        problems.push(
          `\`size\` must be "auto" or "<width>x<height>" with dimensions between ${String(minDim)} and ${String(maxDim)}.`,
        );
      }
    }
  }

  if (draft.quality !== undefined && !isImageQuality(draft.quality)) {
    problems.push(`Unsupported quality. Choose one of: ${IMAGE_QUALITIES.join(", ")}.`);
  }

  if (draft.background !== undefined && !isImageBackground(draft.background)) {
    problems.push(`Unsupported background. Choose one of: ${IMAGE_BACKGROUNDS.join(", ")}.`);
  }

  if (draft.outputFormat !== undefined && !isImageFormat(draft.outputFormat)) {
    problems.push(`Unsupported output format. Choose one of: ${IMAGE_FORMATS.join(", ")}.`);
  }

  if (draft.background === "transparent" && draft.outputFormat === "jpeg") {
    problems.push("Transparent background requires png or webp output format, not jpeg.");
  }

  if (draft.count !== undefined) {
    if (!Number.isInteger(draft.count) || draft.count < 1 || draft.count > MAX_IMAGE_COUNT) {
      problems.push(`\`count\` must be an integer between 1 and ${String(MAX_IMAGE_COUNT)}.`);
    }
  }

  const inputImageCount = draft.inputImageCount ?? 0;
  const hasMask = draft.hasMask === true;
  if ((inputImageCount > 0 || hasMask) && !parsed.supportsEdit) {
    problems.push("This image target does not support image editing (/images/edits).");
  }
  if (
    !Number.isInteger(inputImageCount) ||
    inputImageCount < 0 ||
    inputImageCount > MAX_EDIT_IMAGES
  ) {
    problems.push(`Give at most ${String(MAX_EDIT_IMAGES)} input images.`);
  }
  if (hasMask && inputImageCount === 0) {
    problems.push("A mask image requires at least one source image in `images`.");
  }

  if (parsed.apiKeyEnv !== undefined && !isCredentialRefName(parsed.apiKeyEnv)) {
    problems.push(
      "`apiKeyEnv` in the cs-image-provider settings is not a valid credential reference name.",
    );
  }
  return problems;
}

async function assetBlob(
  assets: RunOptions["assets"],
  asset: AssetId,
  role: "image" | "mask",
): Promise<{ blob: Blob; fileName: string }> {
  const facts = assets.get(asset);
  const lowerMime = facts.mime.toLowerCase();
  if (role === "mask" && lowerMime !== "image/png") {
    throw new RequestRejected(["`mask` must be a PNG image (`image/png`)."]);
  }
  if (role === "image" && !lowerMime.startsWith("image/")) {
    throw new RequestRejected([`Input \`images\` asset is ${facts.mime}, not an image.`]);
  }
  if (facts.size_bytes !== undefined && facts.size_bytes > MAX_IMAGE_INPUT_BYTES) {
    throw new RequestRejected([
      `Input \`${role}\` exceeds the ${String(MAX_IMAGE_INPUT_BYTES / 1024 / 1024)} MiB upload limit.`,
    ]);
  }
  const fileName = safeInputFilename(asset, facts.name, role, role === "mask" ? "png" : "png");
  const localPath = assets.path?.(asset) ?? null;
  if (localPath !== null) {
    try {
      const blob = await openAsBlob(localPath, { type: facts.mime });
      if (blob.size > MAX_IMAGE_INPUT_BYTES) {
        throw new RequestRejected([
          `Input \`${role}\` exceeds the ${String(MAX_IMAGE_INPUT_BYTES / 1024 / 1024)} MiB upload limit.`,
        ]);
      }
      return { blob, fileName };
    } catch (error) {
      if (error instanceof RequestRejected) throw error;
    }
  }
  const bytes = assets.read(asset);
  if (bytes.byteLength > MAX_IMAGE_INPUT_BYTES) {
    throw new RequestRejected([
      `Input \`${role}\` exceeds the ${String(MAX_IMAGE_INPUT_BYTES / 1024 / 1024)} MiB upload limit.`,
    ]);
  }
  const blob =
    bytes.buffer instanceof ArrayBuffer
      ? new Blob([new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)], {
          type: facts.mime,
        })
      : new Blob([Uint8Array.from(bytes)], { type: facts.mime });
  return { blob, fileName };
}

function decodeBase64Image(encoded: string): { bytes: Uint8Array; info: OutputFormatInfo } {
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.byteLength === 0) {
    throw new Error("The image server returned an empty base64 image.");
  }
  if (bytes.byteLength > MAX_IMAGE_OUTPUT_BYTES) {
    throw new Error(
      `Decoded image exceeded the ${String(MAX_IMAGE_OUTPUT_BYTES / 1024 / 1024)} MiB limit.`,
    );
  }
  const view = Uint8Array.from(bytes);
  const info = sniffImageFormat(view, null);
  if (info === null) {
    throw new Error(
      "The image server returned base64 data that is not a PNG, JPEG, or WebP image.",
    );
  }
  return { bytes: view, info };
}

/**
 * Create the `image` catalog entry for a configured OpenAI-compatible `/v1/images/*` server.
 * @param deps - validated endpoint settings, fetch client, and key resolver.
 * @returns catalog entry for `{ primitive: "image", provider: "image-api", target: "default" }`.
 */
export function imageEntry(deps: ImageEntryDeps): CatalogEntry<"image"> {
  const { parsed } = deps;
  let counter = 0;

  return {
    primitive: "image",
    provider: IMAGE_PROVIDER,
    target: IMAGE_TARGET,
    description: `OpenAI-compatible image API (${parsed.defaultModel}): generates or edits images via POST /images/generations and /images/edits.`,
    facts(): Promise<ImageFacts> {
      return Promise.resolve({
        label: `Image API (${parsed.defaultModel})`,
        defaultModel: parsed.defaultModel,
        models: parsed.models.map((item) => ({ ...item })),
        sizes: [...STANDARD_IMAGE_SIZES],
        qualities: [...IMAGE_QUALITIES],
        backgrounds: [...IMAGE_BACKGROUNDS],
        formats: [...IMAGE_FORMATS],
        defaultFormat: "png",
        maxCount: MAX_IMAGE_COUNT,
        supportsEdit: parsed.supportsEdit,
        maxInputImages: MAX_EDIT_IMAGES,
      });
    },
    validate(draft) {
      return Promise.resolve(validateImageDraft(draft, parsed));
    },
    async *run(request: ImageRequest, options: RunOptions): AsyncIterable<ImageRunEvent> {
      if (options.signal?.aborted) throw abortError(options.signal);

      const inputImages = request.images ?? [];
      const problems = validateImageDraft(
        {
          prompt: request.prompt,
          model: request.model,
          size: request.size,
          quality: request.quality,
          background: request.background,
          outputFormat: request.outputFormat,
          count: request.count,
          inputImageCount: inputImages.length,
          hasMask: request.mask !== undefined,
        },
        parsed,
      );
      if (problems.length > 0) throw new RequestRejected(problems);

      const model = request.model?.trim() || parsed.defaultModel;
      const isEdit = inputImages.length > 0;
      const blobs: Array<{ role: "image" | "mask"; blob: Blob; fileName: string }> = [];
      if (isEdit) {
        for (const asset of inputImages) {
          const loaded = await assetBlob(options.assets, asset, "image");
          blobs.push({ role: "image", ...loaded });
        }
        if (request.mask !== undefined) {
          const loadedMask = await assetBlob(options.assets, request.mask, "mask");
          blobs.push({ role: "mask", ...loadedMask });
        }
      }

      let key: string | undefined;
      try {
        key = await deps.apiKey();
      } catch (error) {
        throw new Error(
          error instanceof ImageKeyError
            ? error.message
            : "The API key of the image server could not be read from DSH's credential store.",
          { cause: error },
        );
      }
      if (options.signal?.aborted) throw abortError(options.signal);

      const budget = new AbortController();
      const internalStop = new AbortController();
      const timer = setTimeout(() => {
        budget.abort(
          new Error(`Image API request timed out after ${String(parsed.timeoutMs / 1000)} s.`),
        );
      }, parsed.timeoutMs);
      const signals = [internalStop.signal, budget.signal];
      if (options.signal !== undefined) signals.push(options.signal);
      const signal = AbortSignal.any(signals);

      counter += 1;
      const runId = `image-${String(counter)}`;
      let exitedNormally = false;

      try {
        const headers: Record<string, string> = {};
        if (key !== undefined) headers["Authorization"] = `Bearer ${key}`;

        let requestUrl: URL;
        let body: string | FormData;
        if (isEdit) {
          requestUrl = parsed.editsUrl;
          const form = new FormData();
          form.append("model", model);
          form.append("prompt", request.prompt);
          if (request.count !== undefined) form.append("n", String(request.count));
          if (request.size !== undefined) form.append("size", request.size.trim());
          if (request.quality !== undefined) form.append("quality", request.quality);
          if (request.background !== undefined) form.append("background", request.background);
          if (request.outputFormat !== undefined)
            form.append("output_format", request.outputFormat);
          const imageBlobs = blobs.filter((entry) => entry.role === "image");
          const imageField = imageBlobs.length > 1 ? "image[]" : "image";
          for (const entry of imageBlobs) {
            form.append(imageField, entry.blob, entry.fileName);
          }
          const maskEntry = blobs.find((entry) => entry.role === "mask");
          if (maskEntry !== undefined) {
            form.append("mask", maskEntry.blob, maskEntry.fileName);
          }
          body = form;
        } else {
          requestUrl = parsed.generationsUrl;
          headers["Content-Type"] = "application/json";
          body = JSON.stringify({
            model,
            prompt: request.prompt,
            ...(request.count === undefined ? {} : { n: request.count }),
            ...(request.size === undefined ? {} : { size: request.size.trim() }),
            ...(request.quality === undefined ? {} : { quality: request.quality }),
            ...(request.background === undefined ? {} : { background: request.background }),
            ...(request.outputFormat === undefined ? {} : { output_format: request.outputFormat }),
          });
        }

        let response: Response;
        try {
          response = await deps.fetch(requestUrl, {
            method: "POST",
            headers,
            body,
            signal,
            redirect: "error",
          });
        } catch (error) {
          if (options.signal?.aborted) throw abortError(options.signal);
          if (budget.signal.aborted) {
            throw new Error(
              `The image server did not respond within ${String(parsed.timeoutMs / 1000)} s.`,
              { cause: error },
            );
          }
          if (isRedirectRefusal(error)) {
            throw new Error(
              "The image server answered with a redirect, which is not followed so credentials never cross origins.",
              { cause: error },
            );
          }
          const cause = error instanceof Error && error.cause instanceof Error ? error.cause : null;
          const detail =
            error instanceof Error
              ? excerpt(`${error.message}${cause === null ? "" : `: ${cause.message}`}`, key)
              : "";
          throw new Error(
            `The image server could not be reached${detail === "" ? "" : ` (${detail})`}.`,
            { cause: error },
          );
        }

        const status = response.status;
        if (status >= 300 && status <= 399) {
          await response.body?.cancel().catch(() => undefined);
          throw new Error(
            "The image server answered with a redirect, which is not followed so credentials never cross origins.",
          );
        }
        if (status === 401 || status === 403) {
          await response.body?.cancel().catch(() => undefined);
          throw new Error(
            `The image server answered ${String(status)}. Check the API key named by \`apiKeyEnv\` in the cs-image-provider settings.`,
          );
        }
        if (status < 200 || status > 299) {
          const read = await readCappedText(response, ERROR_BODY_LIMIT_BYTES);
          const quoted = excerpt(read.text, key);
          const message = `The image server answered ${String(status)}${quoted === "" ? "" : `: ${quoted}`}.`;
          if (status === 400 || status === 422) {
            throw new RequestRejected([message]);
          }
          throw new Error(message);
        }

        const answerMime =
          response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
        if (answerMime !== "" && answerMime !== "application/json") {
          await response.body?.cancel().catch(() => undefined);
          throw new Error(
            "The image server returned a non-JSON response; check that baseURL points to an OpenAI-compatible /v1 endpoint.",
          );
        }

        const answer = await readCappedText(response, JSON_ANSWER_LIMIT_BYTES);
        if (answer.over) {
          throw new Error(
            `The image API JSON response exceeded the ${String(JSON_ANSWER_LIMIT_BYTES / 1024 / 1024)} MiB limit.`,
          );
        }

        let json: unknown;
        try {
          json = JSON.parse(answer.text);
        } catch (error) {
          throw new Error("The image server returned invalid JSON.", { cause: error });
        }

        const parsedBody = responseSchema.safeParse(json);
        if (!parsedBody.success) {
          throw new Error("The image server response did not contain a valid `data` image list.");
        }

        const decoded: Array<{
          bytes: Uint8Array;
          info: OutputFormatInfo;
          revisedPrompt: string | undefined;
        }> = [];
        for (const item of parsedBody.data.data) {
          const revised =
            item.revised_prompt !== undefined && item.revised_prompt.trim() !== ""
              ? redact(item.revised_prompt.trim(), key)
              : undefined;
          if (item.b64_json !== undefined && item.b64_json.trim() !== "") {
            const loaded = decodeBase64Image(item.b64_json.trim());
            decoded.push({ ...loaded, revisedPrompt: revised });
          } else if (item.url !== undefined && item.url.trim() !== "") {
            const loaded = await downloadImageUrl(
              item.url.trim(),
              parsed,
              deps.fetch,
              deps.lookup ?? defaultLookupAddresses,
              key,
              signal,
              options.signal,
            );
            decoded.push({ ...loaded, revisedPrompt: revised });
          } else {
            throw new Error("An image response item had neither `b64_json` nor `url`.");
          }
        }
        if (options.signal?.aborted) throw abortError(options.signal);

        yield { kind: "queued", run: runId };
        if (options.signal?.aborted) throw abortError(options.signal);

        for (const [index, entry] of decoded.entries()) {
          const fileName = `image-${String(index + 1)}.${entry.info.ext}`;
          const outPath = join(
            options.dir,
            `image-${String(counter)}-${String(index + 1)}.${entry.info.ext}`,
          );
          await writeFile(outPath, entry.bytes);
          yield {
            kind: "output",
            name: fileName,
            mime: entry.info.mime,
            path: outPath,
            ...(entry.revisedPrompt === undefined ? {} : { revisedPrompt: entry.revisedPrompt }),
          };
        }
        yield { kind: "done" };
        exitedNormally = true;
      } finally {
        clearTimeout(timer);
        if (!exitedNormally) internalStop.abort();
      }
    },
  };
}
