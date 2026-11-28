/**
 * The `media.transcribe` operation: the speech of one audio or video asset of the project as timed lines of text. It
 * extracts the span with ffmpeg as mono 16 kHz 16-bit PCM WAV and sends it to the OpenAI-compatible transcription
 * server the user configured (`<baseURL>/audio/transcriptions`, `response_format=verbose_json`). The operation is a
 * read: it writes nothing to the project. Stage plan: `docs/PLAN_2-6.md` ("받아쓰기의 설정").
 *
 * The API key is resolved per call ({@link resolveApiKey}) and goes only into the `Authorization` header. Every text
 * that comes from the server or from the HTTP client (an error body, an error message, the transcript) passes through
 * {@link redact} before it reaches a message or the report, and the server is named only by its host.
 *
 * @module @cs/media/transcribe
 */
import { readFile } from "node:fs/promises";
import { OperationFailure, ProjectError } from "@cs/project";
import type { OperationSpec } from "@cs/project";
import type {
  AssetFacts,
  AssetId,
  OperationContext,
  ProjectState,
  RunRequest,
} from "@cs/project/types";
import { credentialRef, isCredentialRefName } from "@deepseek-ai/dsh-credentials";
import type { CredentialProvider } from "@deepseek-ai/dsh-credentials";
import { z as zod } from "zod";
import { num } from "./argv.ts";
import { probeFile, readFailure } from "./probe.ts";
import { belongsToProject, fileOf } from "./source.ts";
import { OPERATION_LABELS } from "./strings.ts";
import {
  MEDIA_COMPONENT,
  MEDIA_LIMITS,
  MEDIA_OPERATIONS,
  MEDIA_SOURCE_ROLE,
  type MediaDeps,
  type MediaFfmpeg,
  type TranscribeDeps,
} from "./types.ts";

/** The most milliseconds the audio extraction may take: a fraction of the call's budget. */
const EXTRACT_MS = MEDIA_LIMITS.transcribeMs / 5;
/** The most characters of a server's error body that a message quotes. */
const BODY_EXCERPT_CHARS = 200;
/** The most bytes of a server's answer that are read: a transcript of 900 s is far smaller. */
const ANSWER_LIMIT_BYTES = 2 * 1024 * 1024;
/** The most bytes of an error answer that are read, for the quote. */
const ERROR_BODY_LIMIT_BYTES = 64 * 1024;
/** The bytes of one second of the uploaded audio: 16000 samples of 2 bytes, one channel. */
const WAV_BYTES_PER_SEC = 16_000 * 2;
/** Characters an HTTP header carries verbatim and API keys use: printable ASCII without the space (as dsh's LLM). */
const LEGAL_API_KEY = /^[\x21-\x7E]+$/;
/** A short language code: letters, and `-` between groups of letters. */
const LANGUAGE = /^[A-Za-z]+(?:-[A-Za-z]+)*$/;
const LANGUAGE_RULE =
  "`language` is a short language code such as `ko`, `en` or `pt-BR`: letters and `-`, at most 12 characters. Leave it out to let the server detect the language.";

const transcribeParams = zod.object({
  language: zod.string().max(12, LANGUAGE_RULE).regex(LANGUAGE, LANGUAGE_RULE).optional(),
  prompt: zod
    .string()
    .max(
      MEDIA_LIMITS.promptChars,
      `\`prompt\` is at most ${String(MEDIA_LIMITS.promptChars)} characters: keep the names and terms that are spoken.`,
    )
    .optional(),
  start: zod
    .number()
    .min(0, "`start` is a number of seconds from the start of the file, 0 or more.")
    .optional(),
  end: zod
    .number()
    .positive("`end` is a number of seconds from the start of the file, more than 0.")
    .optional(),
});

/** The parsed params of a call. */
type TranscribeParams = zod.infer<typeof transcribeParams>;

/** The parts of a server's answer the operation reads; anything else is ignored. */
const answerSchema = zod.object({
  text: zod.string().optional().catch(undefined),
  language: zod.string().optional().catch(undefined),
  segments: zod.array(zod.unknown()).optional().catch(undefined),
});

const segmentSchema = zod.object({ start: zod.number(), end: zod.number(), text: zod.string() });

/**
 * A configured credential reference that names no usable key. Its message names the reference, which is not a
 * secret, and says where the user sets it; it never holds a value.
 */
export class TranscriptionKeyError extends Error {
  /** @param message - the explanation. */
  constructor(message: string) {
    super(message);
    this.name = "TranscriptionKeyError";
  }
}

/** The part of DSH's credential service (`ctx.credentials`) that {@link resolveApiKey} uses. */
export type KeyCredentials = Pick<CredentialProvider, "resolve">;

/**
 * The launch environment DSH resolves names against when it has no credential service: the shape of
 * `ctx.launchEnvironment` (`@deepseek-ai/dsh-launch-environment`), which this package does not depend on.
 */
export interface KeyEnvironment {
  get(name: string): { value: string } | undefined;
}

/** The process environment as a {@link KeyEnvironment}: what DSH uses when the launcher gave no snapshot. */
const PROCESS_ENVIRONMENT: KeyEnvironment = {
  get(name) {
    const value = process.env[name];
    return value === undefined ? undefined : { value };
  },
};

/** Where the user puts the setting, for the messages about it. */
const SETTING = "`apiKeyEnv` in the cs-media transcription settings";

/**
 * Resolve the transcription server's API key at request time, as DSH's LLM plugin resolves a provider key: through
 * the credential service when it is mounted, else through the launch environment (the process environment when the
 * launcher gave none). The value is trimmed and checked; it never enters a message.
 * @param credentials - DSH's credential service (`ctx.get("credentials")`), or undefined when it is not mounted.
 * @param apiKeyEnv - the configured credential reference; undefined or empty for a server that needs no key.
 * @param environment - DSH's launch environment (`ctx.get("launchEnvironment")`); the process environment when
 *   undefined. Read only when `credentials` is undefined.
 * @returns the key, or undefined when no reference is configured.
 * @throws TranscriptionKeyError when the reference is not a reference name, or names nothing usable.
 */
export async function resolveApiKey(
  credentials: KeyCredentials | undefined,
  apiKeyEnv: string | undefined,
  environment?: KeyEnvironment,
): Promise<string | undefined> {
  if (apiKeyEnv === undefined || apiKeyEnv === "") return undefined;
  // The rejected text is not repeated: a key pasted into the setting by mistake would otherwise reach the message.
  if (!isCredentialRefName(apiKeyEnv)) {
    throw new TranscriptionKeyError(
      `${SETTING} is not a credential reference name. Put the name of an environment variable there, such as ` +
        "TRANSCRIPTION_API_KEY (letters, digits and _, not starting with a digit), and store the key under that " +
        "name; never the key itself.",
    );
  }
  const ref = credentialRef(apiKeyEnv);
  const raw =
    credentials === undefined
      ? (environment ?? PROCESS_ENVIRONMENT).get(ref)?.value
      : (await credentials.resolve(ref))?.value;
  if (raw === undefined || raw.length === 0) {
    throw new TranscriptionKeyError(
      `No API key is stored for ${ref}, which ${SETTING} names. Store the key as ${ref} in DSH's credential store ` +
        `or export ${ref} in the environment DSH starts in; remove \`apiKeyEnv\` only if the server needs no key.`,
    );
  }
  const key = raw.trim();
  if (key.length === 0) {
    throw new TranscriptionKeyError(
      `The API key stored as ${ref} is blank. Store the key itself as ${ref} in DSH's credential store or export it.`,
    );
  }
  if (!LEGAL_API_KEY.test(key)) {
    throw new TranscriptionKeyError(
      `The API key stored as ${ref} has characters an HTTP header cannot carry. Store the key alone as ${ref}.`,
    );
  }
  return key;
}

/**
 * @param key - the API key of a call, if any.
 * @returns the forms a server may echo it in, longest first: as it is, escaped in a JSON string (also with `\/`), and
 *   percent-encoded with upper- or lower-case hex digits.
 */
function keyForms(key: string | undefined): string[] {
  if (key === undefined || key === "") return [];
  const json = JSON.stringify(key).slice(1, -1);
  const encoded = encodeURIComponent(key);
  const forms = new Set([
    key,
    json,
    json.replaceAll("/", "\\/"),
    encoded,
    encoded.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
  ]);
  return [...forms].toSorted((one, two) => two.length - one.length);
}

/**
 * Remove the key from texts that a server may have split it across, such as the segments of a transcript: the texts
 * are read as one run of their non-space characters, so a key cut over two segments, or with spaces put inside it, is
 * found too. Every character of a found key, and the spaces between them, becomes one `[redacted]` per text.
 * @param texts - the texts, in order.
 * @param key - the API key of the call, if any.
 * @returns the texts without the key.
 */
export function redactAcross(texts: readonly string[], key: string | undefined): string[] {
  const forms = keyForms(key);
  if (forms.length === 0) return [...texts];
  // By code point: a key is printable ASCII, and the characters around it are put back as they were.
  const chars = texts.map((text) => Array.from(text));
  const marks = chars.map((one) => one.map(() => false));
  const origin: [text: number, at: number][] = [];
  let compact = "";
  chars.forEach((one, text) => {
    one.forEach((char, at) => {
      if (/\s/.test(char)) return;
      compact += char;
      origin.push([text, at]);
    });
  });
  for (const form of forms) {
    for (
      let found = compact.indexOf(form);
      found !== -1;
      found = compact.indexOf(form, found + 1)
    ) {
      for (const [text, at] of origin.slice(found, found + form.length)) {
        const row = marks[text];
        if (row !== undefined) row[at] = true;
      }
    }
  }
  return chars.map((one, text) => {
    const row = marks[text] ?? [];
    let out = "";
    let open = false;
    one.forEach((char, at) => {
      // A space inside a found key belongs to it when the next character that is not a space is marked too.
      let inside = false;
      if (open && /\s/.test(char)) {
        let next = at + 1;
        while (next < one.length && /\s/.test(one[next] ?? "")) next += 1;
        inside = row[next] === true;
      }
      if (row[at] === true || inside) {
        if (!open) out += "[redacted]";
        open = true;
      } else {
        out += char;
        open = false;
      }
    });
    return out;
  });
}

/**
 * Remove what must not leave the operation from a text that came from the server or the HTTP client: the key (also
 * JSON-escaped or percent-encoded), a bearer credential, the user-info part and the query string of any address.
 * @param text - the text.
 * @param key - the API key of the call, if any.
 * @returns the text without them.
 */
export function redact(text: string, key: string | undefined): string {
  let clean = text;
  for (const form of keyForms(key)) clean = clean.split(form).join("[redacted]");
  clean = clean.replace(/\bBearer\s+\S+/gi, "Bearer [redacted]");
  clean = clean.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]*@/gi, "$1");
  return clean.replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s?#]*)[?#]\S*/gi, "$1");
}

/**
 * @param text - a text that came from the server or the HTTP client.
 * @param key - the API key of the call, if any.
 * @param chars - the most characters to keep.
 * @returns the text redacted, on one line, cut at `chars` with `…`.
 */
function excerpt(text: string, key: string | undefined, chars = BODY_EXCERPT_CHARS): string {
  const line = redact(text, key).replace(/\s+/g, " ").trim();
  return line.length > chars ? `${line.slice(0, chars)}…` : line;
}

/**
 * Read a response's body as text, counting the bytes as they arrive and stopping at a limit, so that a server cannot
 * make the call hold an unbounded answer in memory.
 * @param response - the response.
 * @param limit - the most bytes to read.
 * @returns the text of at most `limit` bytes, and whether the body was longer.
 */
export async function readCapped(
  response: Response,
  limit: number,
): Promise<{ text: string; over: boolean }> {
  if (response.body === null) return { text: "", over: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let over = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = limit - size;
    if (value.byteLength > room) {
      chunks.push(value.subarray(0, room));
      size = limit;
      over = true;
      await reader.cancel();
      break;
    }
    chunks.push(value);
    size += value.byteLength;
  }
  return { text: new TextDecoder().decode(Buffer.concat(chunks, size)), over };
}

/**
 * @param error - what `fetch` threw.
 * @returns whether it refused a redirect (`redirect: "error"`).
 */
function isRedirectRefusal(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && /redirect/i.test(cause.message);
}

/**
 * @param params - a call's params.
 * @returns the parsed params.
 * @throws ProjectError `invalid_params` with the first problem's sentence.
 */
function parseParams(params: Record<string, unknown>): TranscribeParams {
  const parsed = transcribeParams.safeParse(params);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new ProjectError(
    "invalid_params",
    issue === undefined ? "The parameters are not valid." : issue.message,
  );
}

/**
 * @param seconds - a time or a length in seconds.
 * @returns it rounded to a millisecond, for the report and the messages.
 */
function rounded(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

/**
 * @param start - where the span starts.
 * @param length - the span's length in seconds.
 * @param duration - the file's duration, when known.
 * @returns the refusal of a span longer than the limit, which says how to split it.
 */
function spanTooLong(start: number, length: number, duration: number | null): ProjectError {
  const limit = MEDIA_LIMITS.spanSec;
  const file = duration === null ? "" : ` The file is ${String(rounded(duration))} s long.`;
  return new ProjectError(
    "invalid_params",
    `One call transcribes at most ${String(limit)} s, and this span is ${String(rounded(length))} s.${file} ` +
      `Transcribe it in parts with \`start\` and \`end\`: start ${String(rounded(start))} and end ` +
      `${String(rounded(start + limit))}, then start ${String(rounded(start + limit))} and so on.`,
  );
}

/**
 * Check the span the params name, before anything about the file is known.
 * @param params - the parsed params.
 * @throws ProjectError `invalid_params` when `end` is not after `start` or the span is longer than the limit.
 */
function checkRequestedSpan(params: TranscribeParams): void {
  const start = params.start ?? 0;
  if (params.end === undefined) return;
  if (params.end <= start) throw new ProjectError("invalid_params", "`end` must be after `start`.");
  if (params.end - start > MEDIA_LIMITS.spanSec) throw spanTooLong(start, params.end - start, null);
}

/**
 * Check that an asset is audio or video of this project.
 * @param deps - the host's asset access.
 * @param state - the project's state.
 * @param asset - the asset.
 * @returns what the store knows about it.
 * @throws ProjectError `invalid_inputs` when it is another project's, or neither audio nor video.
 */
function requireSource(deps: MediaDeps, state: ProjectState, asset: AssetId): AssetFacts {
  if (!belongsToProject(deps, state, asset)) {
    throw new ProjectError(
      "invalid_inputs",
      "That asset is not in this project. Find the project's assets with cs_asset_list.",
    );
  }
  const facts = deps.facts(asset, state.project.id);
  const family = facts.mime.split("/")[0]?.toLowerCase();
  if (family !== "audio" && family !== "video") {
    throw new ProjectError(
      "invalid_inputs",
      `${JSON.stringify(facts.name)} is ${facts.mime}, not audio or video, so it has no speech to transcribe.` +
        (family === "image" ? " Look at an image with cs_media_view." : ""),
    );
  }
  return facts;
}

/**
 * @param request - a call.
 * @param state - the project's current state, to find the output a `{record, output}` input names.
 * @returns the asset of the call's `source` input, or null when the call names none the state can resolve (the
 *   runner refuses those inputs itself).
 */
function requestedSource(request: RunRequest, state: ProjectState): AssetId | null {
  for (const input of request.inputs) {
    if (input.role !== MEDIA_SOURCE_ROLE) continue;
    const ref = input.ref;
    if ("asset" in ref) return ref.asset;
    if ("record" in ref) {
      const producer = state.components.proj.records.find((record) => record.id === ref.record);
      return producer?.outputs[ref.output] ?? null;
    }
  }
  return null;
}

/**
 * @param context - what `execute` receives.
 * @returns the asset of the one `source` input.
 * @throws ProjectError `invalid_inputs` when there is not exactly one.
 */
function sourceAsset(context: OperationContext): AssetId {
  const inputs = context.inputs.filter((input) => input.role === MEDIA_SOURCE_ROLE);
  const only = inputs[0];
  if (only === undefined || inputs.length !== 1 || only.resolved_asset === null) {
    throw new ProjectError(
      "invalid_inputs",
      "Give exactly one `source` input: the audio or video asset to transcribe, by asset ID.",
    );
  }
  return only.resolved_asset;
}

/**
 * @param deps - the host.
 * @returns the ffmpeg service.
 * @throws OperationFailure `ffmpeg_missing` when it is not mounted or ffmpeg cannot start.
 */
async function readyFfmpeg(deps: MediaDeps): Promise<MediaFfmpeg> {
  const ffmpeg = deps.ffmpeg();
  if (ffmpeg === undefined || !(await ffmpeg.available())) {
    throw new OperationFailure(
      "ffmpeg_missing",
      "ffmpeg is not installed on this machine, so audio cannot be prepared for transcription.",
    );
  }
  return ffmpeg;
}

/**
 * @param baseURL - the configured base address.
 * @returns the transcription endpoint and the host that messages name.
 * @throws OperationFailure `transcription_misconfigured` when the address is not an http(s) address without user-info.
 */
function endpointOf(baseURL: string): { url: URL; host: string } {
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    throw new OperationFailure(
      "transcription_misconfigured",
      "`baseURL` in the cs-media transcription settings is not an address. Set it to the server's http(s) address, usually ending in /v1.",
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new OperationFailure(
      "transcription_misconfigured",
      "`baseURL` in the cs-media transcription settings must be an http or https address.",
    );
  }
  if (url.username !== "" || url.password !== "") {
    throw new OperationFailure(
      "transcription_misconfigured",
      "`baseURL` in the cs-media transcription settings holds a user name or password. Remove them from the " +
        "address and give the key through `apiKeyEnv`.",
    );
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/audio/transcriptions`;
  return { url, host: url.host };
}

/**
 * @param deps - the host.
 * @returns the API key of this call, or undefined for a keyless server.
 * @throws OperationFailure `transcription_key_missing` when a configured reference gives no key.
 */
async function keyOf(deps: TranscribeDeps): Promise<string | undefined> {
  try {
    return await deps.apiKey();
  } catch (error) {
    // Only our own sentence is passed on: another error could come from anywhere in the credential provider.
    throw new OperationFailure(
      "transcription_key_missing",
      error instanceof TranscriptionKeyError
        ? error.message
        : "The API key of the transcription server could not be read from DSH's credential store.",
    );
  }
}

/**
 * @param wav - a WAV file's bytes.
 * @returns the seconds of 16 kHz 16-bit mono audio its `data` chunk holds.
 */
function wavSeconds(wav: Uint8Array): number {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let offset = 12;
  while (offset + 8 <= wav.byteLength) {
    const id = String.fromCharCode(...wav.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    if (id === "data") return Math.min(size, wav.byteLength - offset - 8) / WAV_BYTES_PER_SEC;
    offset += 8 + size + (size % 2);
  }
  return Math.max(0, wav.byteLength - 44) / WAV_BYTES_PER_SEC;
}

/**
 * @param seconds - a time in seconds.
 * @returns it as `m:ss.s`.
 */
function clock(seconds: number): string {
  const tenths = Math.max(0, Math.round(seconds * 10));
  const minutes = Math.floor(tenths / 600);
  return `${String(minutes)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
}

/** What a server's answer says, as lines of the transcript. */
interface Heard {
  lines: string[];
  /** How many segments the server gave; 0 for an answer with only `text`. */
  segments: number;
  language: string | undefined;
}

/**
 * Read a server's answer.
 * @param body - the answer's body.
 * @param offset - the span's start, added to every segment time.
 * @param key - the API key of the call, redacted from what the server says.
 * @param host - the server's host, for the messages.
 * @returns the lines and the language.
 * @throws OperationFailure `transcription_bad_answer` when the body is not JSON or has neither segments nor text.
 */
function readAnswer(body: string, offset: number, key: string | undefined, host: string): Heard {
  const bad = (what: string): OperationFailure =>
    new OperationFailure(
      "transcription_bad_answer",
      `The transcription server at ${host} answered ${what}, so there is no transcript. Check that \`baseURL\` in ` +
        "the cs-media settings points at an OpenAI-compatible server (its /v1 address).",
    );
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw bad("with something that is not JSON");
  }
  const answer = answerSchema.safeParse(json);
  if (!answer.success) throw bad("with JSON that is not an object");
  const { text, language, segments } = answer.data;
  const spoken = (value: string): string => redact(value, key).replace(/\s+/g, " ").trim();
  const heard = (segments ?? []).flatMap((item) => {
    const segment = segmentSchema.safeParse(item);
    return segment.success ? [segment.data] : [];
  });
  const lang = language === undefined ? undefined : spoken(language).slice(0, 40);
  if (heard.length > 0) {
    // Each segment alone, and then all of them as one run, so that a key cut over segments is found too.
    const words = redactAcross(
      heard.map((segment) => spoken(segment.text)),
      key,
    );
    const lines = heard.flatMap((segment, index) => {
      const said = words[index] ?? "";
      if (said === "") return [];
      return [`[${clock(segment.start + offset)}–${clock(segment.end + offset)}] ${said}`];
    });
    return { lines, segments: heard.length, language: lang };
  }
  if (text !== undefined) {
    const [words = ""] = redactAcross([spoken(text)], key);
    return { lines: words === "" ? [] : [words], segments: 0, language: lang };
  }
  if (segments !== undefined && segments.length === 0) {
    return { lines: [], segments: 0, language: lang };
  }
  throw bad("with neither `segments` nor `text`");
}

/**
 * @param lines - the transcript's lines.
 * @returns the transcript, cut at the limit with a mark that says what was left out.
 */
function transcriptOf(lines: string[]): { transcript: string; omitted: number } {
  const whole = lines.join("\n");
  const limit = MEDIA_LIMITS.transcriptChars;
  if (whole.length <= limit) return { transcript: whole, omitted: 0 };
  // The mark's length depends on the count it states; 120 characters hold it.
  const room = limit - 120;
  const cut = whole.lastIndexOf("\n", room);
  const kept = whole.slice(0, cut > 0 ? cut : room);
  const omitted = whole.length - kept.length;
  return {
    transcript: `${kept}\n[transcript cut: ${String(omitted)} more characters left out; transcribe a shorter span with \`start\` and \`end\` to read them]`,
    omitted,
  };
}

/**
 * The `media.transcribe` operation, to register only when transcription is configured.
 * @param deps - what the host provides, with the transcription settings and the key's resolver.
 * @returns the operation spec.
 */
export function transcribeOperation(deps: TranscribeDeps): OperationSpec {
  return {
    name: MEDIA_OPERATIONS.transcribe,
    component: MEDIA_COMPONENT,
    version: "1",
    label: OPERATION_LABELS.transcribe,
    description:
      "Transcribe the speech of an audio or video asset of the project. Returns lines `[m:ss.s–m:ss.s] text` " +
      "with times in the file, the language and the file's duration. The audio of the span is sent to the " +
      "transcription server the user configured, so it leaves this machine and the project. One call covers at " +
      `most ${String(MEDIA_LIMITS.spanSec)} s: for a longer file call again with \`start\` and \`end\` (0 to 900, ` +
      "then 900 to 1800, and so on). `prompt` may list names and terms that are spoken. Writes nothing to the " +
      "project.",
    params: {
      language: {
        type: "string",
        description:
          "The spoken language as a short code such as `ko` or `en`. Leave it out to let the server detect it.",
      },
      prompt: {
        type: "string",
        description: `Names and terms that are spoken, spelled as they should be written; at most ${String(MEDIA_LIMITS.promptChars)} characters.`,
      },
      start: {
        type: "number",
        description: "Where the span starts, in seconds from the start of the file; default 0.",
      },
      end: {
        type: "number",
        description: `Where the span ends, in seconds from the start of the file; default the end of the file. At most ${String(MEDIA_LIMITS.spanSec)} s after \`start\`.`,
      },
    },
    inputs: {
      [MEDIA_SOURCE_ROLE]: {
        type: "any",
        required: true,
        description: "The audio or video asset to transcribe, by asset ID.",
      },
    },
    outputs: [],
    deterministic: false,
    resource: "none",
    readOnly: true,
    isConcurrencySafe: () => true,
    summarize: () => "transcribed audio",
    precondition(request, state) {
      checkRequestedSpan(parseParams(request.params));
      const asset = requestedSource(request, state);
      if (asset !== null) requireSource(deps, state, asset);
      return Promise.resolve();
    },
    async execute(context) {
      const params = parseParams(context.params);
      checkRequestedSpan(params);
      const asset = sourceAsset(context);
      const facts = requireSource(deps, context.state, asset);
      const ffmpeg = await readyFfmpeg(deps);
      const { url, host } = endpointOf(deps.transcription.baseURL);
      const key = await keyOf(deps);

      // One signal stops the call: the caller's stop, or the call's whole time budget.
      const budget = new AbortController();
      const timer = setTimeout(() => {
        budget.abort();
      }, MEDIA_LIMITS.transcribeMs);
      const signal = AbortSignal.any([context.signal, budget.signal]);
      const stopped = (): OperationFailure =>
        context.signal.aborted
          ? new OperationFailure("transcription_stopped", "The transcription was stopped.")
          : new OperationFailure(
              "transcription_timeout",
              `The transcription took longer than ${String(MEDIA_LIMITS.transcribeMs / 1000)} s. Transcribe a ` +
                "shorter span with `start` and `end`.",
            );
      try {
        // The file: the store's own, or a copy of the bytes in the scratch directory.
        const input = fileOf(deps, asset, context);

        let probe;
        try {
          probe = await probeFile(ffmpeg, input, context.scratchDir, signal);
        } catch (error) {
          if (signal.aborted) throw stopped();
          throw readFailure(error, facts.name, signal);
        }
        if (probe.audio === undefined) {
          throw new OperationFailure(
            "no_audio",
            `${JSON.stringify(facts.name)} has no audio track, so there is nothing to transcribe.`,
          );
        }
        const duration = probe.container.duration_sec ?? facts.duration_sec ?? null;
        const start = params.start ?? 0;
        if (duration !== null && start >= duration) {
          throw new ProjectError(
            "invalid_params",
            `\`start\` (${String(start)} s) is at or after the end of the file, which is ${String(rounded(duration))} s long.`,
          );
        }
        const end =
          params.end === undefined
            ? duration
            : duration === null
              ? params.end
              : Math.min(params.end, duration);
        if (end !== null && end - start > MEDIA_LIMITS.spanSec) {
          throw spanTooLong(start, end - start, duration);
        }
        // With no known end, take one second more than the limit, to tell a longer file from one at the limit.
        const length = end === null ? MEDIA_LIMITS.spanSec + 1 : end - start;
        if (signal.aborted) throw stopped();

        let wav: Uint8Array;
        try {
          const result = await ffmpeg.run({
            argv: [
              "ffmpeg",
              "-y",
              "-hide_banner",
              "-loglevel",
              "error",
              ...(start > 0 ? ["-ss", num(start)] : []),
              "-i",
              "{{in:0}}",
              "-t",
              num(length),
              "-map",
              "0:a:0",
              "-vn",
              "-ac",
              "1",
              "-ar",
              "16000",
              "-c:a",
              "pcm_s16le",
              "-map_metadata",
              "-1",
              "-f",
              "wav",
              "{{out:audio.wav}}",
            ],
            inputs: [input],
            outputs: ["audio.wav"],
            dir: context.scratchDir,
            timeoutMs: EXTRACT_MS,
            signal,
          });
          const [path] = result.outputs;
          if (path === undefined) throw new Error("ffmpeg wrote no audio.");
          wav = await readFile(path);
        } catch (error) {
          if (error instanceof OperationFailure) throw error;
          if (signal.aborted) throw stopped();
          throw new OperationFailure(
            "audio_extraction_failed",
            `ffmpeg could not extract the audio of the span: ${excerpt(error instanceof Error ? error.message : String(error), key, 300)}`,
          );
        }
        const seconds = wavSeconds(wav);
        if (seconds <= 0) {
          throw new OperationFailure("no_audio", "The span holds no audio to transcribe.");
        }
        if (end === null && seconds > MEDIA_LIMITS.spanSec) {
          throw spanTooLong(start, seconds, null);
        }
        if (signal.aborted) throw stopped();

        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "audio.wav");
        form.append("model", deps.transcription.model);
        form.append("response_format", "verbose_json");
        if (params.language !== undefined) form.append("language", params.language);
        if (params.prompt !== undefined && params.prompt !== "")
          form.append("prompt", params.prompt);

        const redirected = (): OperationFailure =>
          new OperationFailure(
            "transcription_failed",
            `The transcription server at ${host} answered with a redirect, which is not followed: the key would go ` +
              "to another address. Set `baseURL` in the cs-media settings to the address the server itself uses.",
          );
        let status: number;
        let body: string;
        try {
          const response = await deps.fetch(url, {
            method: "POST",
            headers: key === undefined ? {} : { Authorization: `Bearer ${key}` },
            body: form,
            signal,
            redirect: "error",
          });
          status = response.status;
          if (status >= 300 && status <= 399) {
            await response.body?.cancel();
            throw redirected();
          }
          const ok = status >= 200 && status <= 299;
          const read = await readCapped(response, ok ? ANSWER_LIMIT_BYTES : ERROR_BODY_LIMIT_BYTES);
          if (ok && read.over) {
            throw new OperationFailure(
              "transcription_bad_answer",
              `The transcription server at ${host} answered with more than ${String(ANSWER_LIMIT_BYTES / 1024 / 1024)} ` +
                "MiB, so the answer was not read. Transcribe a shorter span with `start` and `end`.",
            );
          }
          body = read.text;
        } catch (error) {
          if (error instanceof OperationFailure) throw error;
          if (signal.aborted) throw stopped();
          if (isRedirectRefusal(error)) throw redirected();
          const cause = error instanceof Error && error.cause instanceof Error ? error.cause : null;
          const detail =
            error instanceof Error
              ? excerpt(`${error.message}${cause === null ? "" : `: ${cause.message}`}`, key)
              : "";
          throw new OperationFailure(
            "transcription_unreachable",
            `The transcription server at ${host} could not be reached${detail === "" ? "" : ` (${detail})`}. Check ` +
              "that it is running and that `baseURL` in the cs-media settings is right.",
          );
        }
        if (status < 200 || status > 299) {
          // A refused key gets no quote: such a body is the likeliest to echo the credential in a form not redacted.
          if (status === 401 || status === 403) {
            throw new OperationFailure(
              "transcription_failed",
              `The transcription server at ${host} answered ${String(status)}. Check the API key that \`apiKeyEnv\` ` +
                "in the cs-media settings names.",
            );
          }
          const quoted = excerpt(body, key);
          throw new OperationFailure(
            "transcription_failed",
            `The transcription server at ${host} answered ${String(status)}${quoted === "" ? "" : `: ${quoted}`}.`,
          );
        }

        const heard = readAnswer(body, start, key, host);
        const { transcript, omitted } = transcriptOf(heard.lines);
        return {
          outputs: [],
          report: {
            asset,
            span_sec: [rounded(start), rounded(end ?? start + seconds)],
            language: heard.language ?? params.language ?? null,
            ...(duration === null ? {} : { duration_sec: rounded(duration) }),
            segments: heard.segments,
            transcript,
            ...(transcript === "" ? { note: "No speech was recognised in this span." } : {}),
            ...(omitted > 0 ? { truncated: true, omitted_chars: omitted } : {}),
          },
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
