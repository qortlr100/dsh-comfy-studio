/**
 * The `speech` catalog entry for an OpenAI-compatible `/v1/audio/speech` server (`@cs/tts-provider`).
 *
 * Enforces {@link CatalogEntry} semantics: lazy execution on iteration, `RequestRejected` on client/validation
 * refusal, redirect rejection (`redirect: "error"` + 3xx), non-audio (`application/json`, `text/*`) rejection, 64 MiB
 * response cap, `401`/`403` error body suppression, and complete secret redaction before anything leaves this module.
 *
 * @module @cs/tts-provider/entry
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RequestRejected, SPEECH_FORMATS } from "@cs/catalog";
import type {
  CatalogEntry,
  RunOptions,
  SpeechDraft,
  SpeechFacts,
  SpeechFormat,
  SpeechRequest,
  SpeechRunEvent,
} from "@cs/catalog/types";
import { isCredentialRefName } from "@deepseek-ai/dsh-credentials";
import { hasControlChar, type ParsedTtsConfig } from "./config.ts";
import { excerpt, readCappedBytes, readCappedText, TtsKeyError } from "./redact.ts";
import {
  ERROR_BODY_LIMIT_BYTES,
  MAX_SPEECH_BYTES,
  MAX_TTS_TEXT_CHARS,
  MAX_TTS_VOICE_CHARS,
  TTS_PROVIDER,
  TTS_SPEED_RANGE,
  TTS_TARGET,
} from "./types.ts";

interface OutputFormatInfo {
  mime: string;
  ext: SpeechFormat;
}

const FORMAT_INFO: Record<SpeechFormat, OutputFormatInfo> = {
  wav: { mime: "audio/wav", ext: "wav" },
  mp3: { mime: "audio/mpeg", ext: "mp3" },
  opus: { mime: "audio/opus", ext: "opus" },
  aac: { mime: "audio/aac", ext: "aac" },
  flac: { mime: "audio/flac", ext: "flac" },
};

const MIME_MAP: Readonly<Record<string, OutputFormatInfo>> = {
  "audio/wav": FORMAT_INFO.wav,
  "audio/x-wav": FORMAT_INFO.wav,
  "audio/wave": FORMAT_INFO.wav,
  "audio/vnd.wave": FORMAT_INFO.wav,
  "audio/mpeg": FORMAT_INFO.mp3,
  "audio/mp3": FORMAT_INFO.mp3,
  "audio/opus": FORMAT_INFO.opus,
  "audio/ogg": FORMAT_INFO.opus,
  "application/ogg": FORMAT_INFO.opus,
  "audio/aac": FORMAT_INFO.aac,
  "audio/x-aac": FORMAT_INFO.aac,
  "audio/flac": FORMAT_INFO.flac,
  "audio/x-flac": FORMAT_INFO.flac,
};

/** Dependencies supplied to {@link ttsEntry}. */
export interface TtsEntryDeps {
  parsed: ParsedTtsConfig;
  fetch: typeof globalThis.fetch;
  /** Resolve the API key fresh for each call; never cached. */
  apiKey: () => Promise<string | undefined>;
}

function isSpeechFormat(value: unknown): value is SpeechFormat {
  return typeof value === "string" && SPEECH_FORMATS.some((fmt) => fmt === value);
}

function isRedirectRefusal(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && /redirect/i.test(cause.message);
}

function abortError(signal: AbortSignal | undefined): Error {
  return signal?.reason instanceof Error
    ? signal.reason
    : new Error("Speech synthesis was cancelled.");
}

function resolveOutputFormat(
  contentTypeHeader: string | null,
  requested: SpeechFormat,
): OutputFormatInfo | null {
  const rawMime = contentTypeHeader?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (rawMime === "" || rawMime === "application/octet-stream") {
    return FORMAT_INFO[requested];
  }
  const known = MIME_MAP[rawMime];
  if (known !== undefined) return known;
  if (rawMime.startsWith("audio/")) {
    return { mime: rawMime, ext: requested };
  }
  return null;
}

/**
 * Validate a `SpeechDraft` or `SpeechRequest` against the provider limits and configured voices.
 * @param draft - draft or request to validate.
 * @param parsed - validated endpoint configuration.
 * @returns problem sentences (empty when valid).
 */
export function validateSpeechDraft(draft: SpeechDraft, parsed: ParsedTtsConfig): string[] {
  const problems: string[] = [];
  const trimmedText = draft.text.trim();
  if (trimmedText === "") {
    problems.push("`text` must not be empty.");
  } else if (Array.from(draft.text).length > MAX_TTS_TEXT_CHARS) {
    problems.push(
      `\`text\` exceeds the ${String(MAX_TTS_TEXT_CHARS)}-character limit; split longer lines first.`,
    );
  }

  const voice = draft.voice.trim();
  if (voice === "" || hasControlChar(voice)) {
    problems.push("`voice` must be one non-empty line without control characters.");
  } else if (Array.from(voice).length > MAX_TTS_VOICE_CHARS) {
    problems.push(`\`voice\` must be at most ${String(MAX_TTS_VOICE_CHARS)} characters.`);
  } else if (parsed.voices.length > 0 && !parsed.voices.some((v) => v.id === voice)) {
    const listed = parsed.voices.map((v) => v.id).join(", ");
    problems.push(`Unknown voice ${JSON.stringify(voice)}. Available voices: ${listed}.`);
  }

  if (draft.speed !== undefined) {
    const [min, max] = TTS_SPEED_RANGE;
    if (
      typeof draft.speed !== "number" ||
      !Number.isFinite(draft.speed) ||
      draft.speed < min ||
      draft.speed > max
    ) {
      problems.push(`\`speed\` must be between ${String(min)} and ${String(max)}.`);
    }
  }

  if (draft.format !== undefined && !isSpeechFormat(draft.format)) {
    problems.push(`Unsupported audio format. Choose one of: ${SPEECH_FORMATS.join(", ")}.`);
  }

  if (draft.hasReferenceAudio === true) {
    problems.push("This speech synthesis target does not accept `reference_audio`.");
  }

  if (parsed.apiKeyEnv !== undefined && !isCredentialRefName(parsed.apiKeyEnv)) {
    problems.push(
      "`apiKeyEnv` in the cs-tts-provider settings is not a valid credential reference name.",
    );
  }
  return problems;
}

/**
 * Create the `speech` catalog entry for a configured OpenAI-compatible TTS server.
 * @param deps - validated endpoint settings, fetch client, and key resolver.
 * @returns catalog entry for `{ primitive: "speech", provider: "tts", target: "default" }`.
 */
export function ttsEntry(deps: TtsEntryDeps): CatalogEntry<"speech"> {
  const { parsed } = deps;
  let counter = 0;

  return {
    primitive: "speech",
    provider: TTS_PROVIDER,
    target: TTS_TARGET,
    description: `OpenAI-compatible TTS server (${parsed.model}): synthesizes spoken dialogue audio via POST /audio/speech.`,
    facts(): Promise<SpeechFacts> {
      return Promise.resolve({
        label: `TTS (${parsed.model})`,
        model: parsed.model,
        voices: parsed.voices.map((voice) => ({ ...voice })),
        formats: [...SPEECH_FORMATS],
        defaultFormat: "wav",
        speedRange: TTS_SPEED_RANGE,
        supportsReferenceAudio: false,
      });
    },
    validate(draft) {
      return Promise.resolve(validateSpeechDraft(draft, parsed));
    },
    async *run(request: SpeechRequest, options: RunOptions): AsyncIterable<SpeechRunEvent> {
      if (options.signal?.aborted) throw abortError(options.signal);

      const problems = validateSpeechDraft(
        {
          text: request.text,
          voice: request.voice,
          speed: request.speed,
          format: request.format,
          hasReferenceAudio: request.referenceAudio !== undefined,
        },
        parsed,
      );
      if (problems.length > 0) throw new RequestRejected(problems);

      let key: string | undefined;
      try {
        key = await deps.apiKey();
      } catch (error) {
        throw new Error(
          error instanceof TtsKeyError
            ? error.message
            : "The API key of the TTS server could not be read from DSH's credential store.",
          { cause: error },
        );
      }
      if (options.signal?.aborted) throw abortError(options.signal);

      const requestedFormat: SpeechFormat = request.format ?? "wav";
      const budget = new AbortController();
      const internalStop = new AbortController();
      const timer = setTimeout(() => {
        budget.abort(
          new Error(`TTS request timed out after ${String(parsed.timeoutMs / 1000)} s.`),
        );
      }, parsed.timeoutMs);
      const signals = [internalStop.signal, budget.signal];
      if (options.signal !== undefined) signals.push(options.signal);
      const signal = AbortSignal.any(signals);

      counter += 1;
      const runId = `tts-${String(counter)}`;
      let exitedNormally = false;

      try {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (key !== undefined) headers["Authorization"] = `Bearer ${key}`;
        const bodyJson = JSON.stringify({
          model: parsed.model,
          input: request.text,
          voice: request.voice.trim(),
          response_format: requestedFormat,
          ...(request.speed === undefined ? {} : { speed: request.speed }),
        });

        let response: Response;
        try {
          response = await deps.fetch(parsed.endpointUrl, {
            method: "POST",
            headers,
            body: bodyJson,
            signal,
            redirect: "error",
          });
        } catch (error) {
          if (options.signal?.aborted) throw abortError(options.signal);
          if (budget.signal.aborted) {
            throw new Error(
              `The TTS server did not respond within ${String(parsed.timeoutMs / 1000)} s.`,
              { cause: error },
            );
          }
          if (isRedirectRefusal(error)) {
            throw new Error(
              "The TTS server answered with a redirect, which is not followed so credentials never cross origins.",
              { cause: error },
            );
          }
          const cause = error instanceof Error && error.cause instanceof Error ? error.cause : null;
          const detail =
            error instanceof Error
              ? excerpt(`${error.message}${cause === null ? "" : `: ${cause.message}`}`, key)
              : "";
          throw new Error(
            `The TTS server could not be reached${detail === "" ? "" : ` (${detail})`}.`,
            { cause: error },
          );
        }

        const status = response.status;
        if (status >= 300 && status <= 399) {
          await response.body?.cancel();
          throw new Error(
            "The TTS server answered with a redirect, which is not followed so credentials never cross origins.",
          );
        }
        if (status === 401 || status === 403) {
          await response.body?.cancel();
          throw new Error(
            `The TTS server answered ${String(status)}. Check the API key named by \`apiKeyEnv\` in the cs-tts-provider settings.`,
          );
        }
        if (status < 200 || status > 299) {
          const read = await readCappedText(response, ERROR_BODY_LIMIT_BYTES);
          const quoted = excerpt(read.text, key);
          const message = `The TTS server answered ${String(status)}${quoted === "" ? "" : `: ${quoted}`}.`;
          if (status === 400 || status === 422) {
            throw new RequestRejected([message]);
          }
          throw new Error(message);
        }

        const formatInfo = resolveOutputFormat(
          response.headers.get("content-type"),
          requestedFormat,
        );
        if (formatInfo === null) {
          await response.body?.cancel();
          throw new Error(
            "The TTS server returned a non-audio response; check that baseURL points to an OpenAI-compatible /v1 endpoint.",
          );
        }

        const received = await readCappedBytes(response, MAX_SPEECH_BYTES);
        if (received.over) {
          throw new Error(
            `The TTS audio response exceeded the ${String(MAX_SPEECH_BYTES / 1024 / 1024)} MiB limit.`,
          );
        }
        if (received.bytes.byteLength === 0) {
          throw new Error("The TTS server returned an empty audio response.");
        }
        if (options.signal?.aborted) throw abortError(options.signal);

        yield { kind: "queued", run: runId };
        // Wait until consumer advances past `queued` before touching `options.dir`.
        if (options.signal?.aborted) throw abortError(options.signal);
        const fileName = `speech.${formatInfo.ext}`;
        const outPath = join(options.dir, `speech-1.${formatInfo.ext}`);
        await writeFile(outPath, received.bytes);
        yield { kind: "output", name: fileName, mime: formatInfo.mime, path: outPath };
        yield { kind: "done" };
        exitedNormally = true;
      } finally {
        clearTimeout(timer);
        if (!exitedNormally) internalStop.abort();
      }
    },
  };
}
