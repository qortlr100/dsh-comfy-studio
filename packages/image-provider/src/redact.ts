/**
 * Secret resolution, scrubbing, and bounded HTTP body readers for `@cs/image-provider`. Mirrors the credential and
 * redaction guarantees of `@cs/media/transcribe` and `@cs/tts-provider`.
 *
 * @module @cs/image-provider/redact
 */
import { credentialRef, isCredentialRefName } from "@deepseek-ai/dsh-credentials";
import type { CredentialProvider } from "@deepseek-ai/dsh-credentials";
import { BODY_EXCERPT_CHARS } from "./types.ts";

/** Printable ASCII without space: characters valid in HTTP Authorization headers. */
const LEGAL_API_KEY = /^[\x21-\x7E]+$/;
const SETTING = "`apiKeyEnv` in the cs-image-provider settings";

/** Minimal slice of DSH's credential provider needed to resolve API keys. */
export type KeyCredentials = Pick<CredentialProvider, "resolve">;

/** Minimal slice of DSH's launch environment (`ctx.get("launchEnvironment")`). */
export interface KeyEnvironment {
  get(name: string): { value: string } | undefined;
}

const PROCESS_ENVIRONMENT: KeyEnvironment = {
  get(name) {
    const value = process.env[name];
    return value === undefined ? undefined : { value };
  },
};

/**
 * Thrown when a configured credential reference does not name a usable API key. Its message names only the reference,
 * never the secret value or malformed text itself.
 */
export class ImageKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageKeyError";
  }
}

/**
 * Resolve the image API key fresh at request time: through DSH credentials if mounted, otherwise through the launch
 * environment / process environment.
 * @param credentials - DSH credential provider (`ctx.get("credentials")`), if mounted.
 * @param apiKeyEnv - configured credential reference name, or empty/undefined for keyless servers.
 * @param environment - DSH launch environment (`ctx.get("launchEnvironment")`), if mounted.
 * @returns trimmed API key, or undefined when no reference was configured.
 * @throws ImageKeyError when the reference is invalid or resolves to nothing usable.
 */
export async function resolveApiKey(
  credentials: KeyCredentials | undefined,
  apiKeyEnv: string | undefined,
  environment?: KeyEnvironment,
): Promise<string | undefined> {
  if (apiKeyEnv === undefined || apiKeyEnv === "") return undefined;
  if (!isCredentialRefName(apiKeyEnv)) {
    throw new ImageKeyError(
      `${SETTING} is not a credential reference name. Put the name of an environment variable there, such as ` +
        "CS_IMAGE_API_KEY (letters, digits and _, not starting with a digit), and store the key under that " +
        "name; never the key itself.",
    );
  }
  const ref = credentialRef(apiKeyEnv);
  const raw =
    credentials === undefined
      ? (environment ?? PROCESS_ENVIRONMENT).get(ref)?.value
      : (await credentials.resolve(ref))?.value;
  if (raw === undefined || raw.length === 0) {
    throw new ImageKeyError(
      `No API key is stored for ${ref}, which ${SETTING} names. Store the key as ${ref} in DSH's credential store ` +
        `or export ${ref} in the environment DSH starts in; remove \`apiKeyEnv\` only if the server needs no key.`,
    );
  }
  const key = raw.trim();
  if (key.length === 0) {
    throw new ImageKeyError(
      `The API key stored as ${ref} is blank. Store the key itself as ${ref} in DSH's credential store or export it.`,
    );
  }
  if (!LEGAL_API_KEY.test(key)) {
    throw new ImageKeyError(
      `The API key stored as ${ref} has characters an HTTP header cannot carry. Store the key alone as ${ref}.`,
    );
  }
  return key;
}

/** Encoded forms a server may echo a key in, longest first. */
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
 * Scrub secrets from server errors or HTTP client messages: API key forms, Bearer credentials, URL user-info, and
 * URL query/fragment strings (such as signed download URL signatures).
 * @param text - raw text.
 * @param key - API key used for the call, if any.
 * @returns redacted text.
 */
export function redact(text: string, key: string | undefined): string {
  let clean = text;
  for (const form of keyForms(key)) clean = clean.split(form).join("[redacted]");
  clean = clean.replace(/\bBearer\s+\S+/gi, "Bearer [redacted]");
  clean = clean.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]*@/gi, "$1");
  return clean.replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s?#]*)[?#]\S*/gi, "$1");
}

/**
 * Collapse whitespace, redact secrets, and clip a text excerpt for messages.
 * @param text - raw text.
 * @param key - API key used for the call, if any.
 * @param chars - maximum output characters.
 * @returns single-line redacted excerpt.
 */
export function excerpt(text: string, key: string | undefined, chars = BODY_EXCERPT_CHARS): string {
  const line = redact(text, key).replace(/\s+/g, " ").trim();
  return line.length > chars ? `${line.slice(0, chars)}…` : line;
}

/**
 * Stream a response body up to `limit` bytes. Stops reading immediately if the cap is exceeded.
 * @param response - fetch Response.
 * @param limit - byte cap.
 * @returns collected bytes and whether the response exceeded `limit`.
 */
export async function readCappedBytes(
  response: Response,
  limit: number,
): Promise<{ bytes: Uint8Array; over: boolean }> {
  if (response.body === null) return { bytes: new Uint8Array(0), over: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let over = false;
  try {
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
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: combined, over };
}

/**
 * Read a response body as bounded UTF-8 text (at most `limit` bytes).
 * @param response - fetch Response.
 * @param limit - byte cap.
 * @returns decoded text and whether the body exceeded `limit`.
 */
export async function readCappedText(
  response: Response,
  limit: number,
): Promise<{ text: string; over: boolean }> {
  const { bytes, over } = await readCappedBytes(response, limit);
  return { text: new TextDecoder().decode(bytes), over };
}
