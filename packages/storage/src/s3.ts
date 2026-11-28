/**
 * A small client of an S3-compatible bucket: `PUT` (a file streamed from disk, or bytes), `GET` (capped, for the health
 * check), `HEAD` and `DELETE` of one object. No listing, no multipart upload. Requests are signed with AWS Signature
 * Version 4 (`@cs/comfy/support/sigv4`). Stage plan: `docs/PLAN_2-8.md` ("3. S3 복제").
 *
 * Secrets: the keys are asked of `deps.credentials()` for every request and live only in that request's frame; they go
 * into the signature and the `Authorization` header and nowhere else. No message of an {@link S3Error} quotes what the
 * service answered beyond its error `Code` (checked against a strict pattern and against the keys), and none quotes a
 * request header, a signature, a query string or the text of a network error; the service is named by the host of
 * the configured endpoint and the bucket, which the user configured and are not secret.
 *
 * The references themselves (the settings `accessKeyEnv` and `secretKeyEnv`) are never quoted either: a key pasted
 * there by mistake looks like a reference name. Messages name the setting instead.
 *
 * A file is sent as a stream of a fixed length: a pull-only web stream (high-water mark 0) over `createReadStream` of
 * the first `size` bytes, with `duplex: "half"` and an explicit `content-length`. Node 24's fetch (undici) then sends
 * the body with that length and no chunked encoding, and never holds the file in memory (the unit tests check both
 * against a local server).
 *
 * Time limits. A request without a file body may take {@link STORAGE_LIMITS.requestMs}. A file upload has no limit on
 * its whole duration: it is given up when the HTTP client takes none of its bytes for {@link STORAGE_LIMITS.stallMs}.
 * The stall timer starts with the request and is reset each time the body stream hands a chunk to the client (the
 * stream is pull-only, so a chunk is handed out only when the client asks for the next one, which it does as the
 * socket drains); once the last byte is handed out, the wait for the answer is bounded by `requestMs`. The caller's
 * signal stops a request at any time, and the one timer is cleared on every path.
 *
 * @module @cs/storage/s3
 */
import { constants, createReadStream, openSync } from "node:fs";
import { open } from "node:fs/promises";
import {
  EMPTY_PAYLOAD_HASH,
  UNSIGNED_PAYLOAD,
  sha256Hex,
  signRequest,
  uriEncode,
} from "@cs/comfy/support/sigv4";
import { createHash } from "node:crypto";
import { STORAGE_LIMITS, type S3Config } from "./types.ts";

/** The most bytes of an error answer that are read, to find its `Code`. */
const ERROR_BODY_LIMIT_BYTES = 64 * 1024;
/** The most bytes `get` reads unless told otherwise: the health check's object is far smaller. */
const GET_LIMIT_BYTES = 1024 * 1024;
/** Host names over which plain `http:` is allowed: this machine only, for tests and a local service. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** A bucket name as path-style addressing allows it. */
const BUCKET_PATH = /^[A-Za-z0-9][A-Za-z0-9._-]{1,254}$/;
/** A bucket name that can be a DNS label set, as virtual-hosted addressing needs it. */
const BUCKET_HOST = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
/** A region name. */
const REGION = /^[A-Za-z0-9_-]{1,64}$/;
/** An S3 error code as services write it (`AccessDenied`, `NoSuchBucket`). */
const ERROR_CODE = /^[A-Za-z][A-Za-z0-9.]{0,63}$/;
/** An error code of Node's network layer (`ECONNREFUSED`, `UND_ERR_SOCKET`). */
const NETWORK_CODE = /^[A-Z][A-Z0-9_]{1,40}$/;
/** An IPv4 address literal, which cannot take a bucket name in front of it. */
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * Open flags for reading a file of the project without following a symbolic link in its last part, where the
 * platform has `O_NOFOLLOW` (elsewhere it is undefined and the expression is plain `O_RDONLY`).
 */
export const READ_NO_FOLLOW: number = constants.O_RDONLY | constants.O_NOFOLLOW;

/** How the messages name the setting that holds the access key's reference, never its value. */
export const ACCESS_KEY_SETTING =
  "the access key reference (`accessKeyEnv` in the cs-storage settings, set from CS_S3_ACCESS_KEY_REF in the " +
  "bundle, CS_S3_ACCESS_KEY_ID when that is unset)";
/** How the messages name the setting that holds the secret key's reference, never its value. */
export const SECRET_KEY_SETTING =
  "the secret key reference (`secretKeyEnv` in the cs-storage settings, set from CS_S3_SECRET_KEY_REF in the " +
  "bundle, CS_S3_SECRET_ACCESS_KEY when that is unset)";

/** The keys of one request. */
export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

/** What the client needs from its host. */
export interface S3Deps {
  /** The keys, asked for at every request and never kept; throws {@link S3Error} `credentials` when there are none. */
  credentials(): Promise<S3Credentials>;
  fetch: typeof fetch;
  /** Milliseconds a request without a file body may take; {@link STORAGE_LIMITS.requestMs} by default. */
  requestMs?: number;
  /** Milliseconds a file upload may go without its bytes being taken; {@link STORAGE_LIMITS.stallMs} by default. */
  stallMs?: number;
}

/**
 * @param ms - a duration.
 * @returns it for a message: whole seconds, or milliseconds below one second.
 */
function duration(ms: number): string {
  return ms < 1000 ? `${String(ms)} ms` : `${String(Math.round(ms / 1000))} s`;
}

/**
 * Why a request failed:
 * - `config`: the settings cannot address a bucket; nothing was sent.
 * - `credentials`: no usable keys; nothing was sent.
 * - `refused`: the service answered 401 or 403.
 * - `unreachable`, `timeout`, `redirect`: no usable answer came.
 * - `aborted`: the caller stopped the request.
 * - `service`: any other answer that is not a success.
 * - `local`: the local file could not be read as declared.
 */
export type S3ErrorKind =
  | "config"
  | "credentials"
  | "refused"
  | "unreachable"
  | "timeout"
  | "redirect"
  | "aborted"
  | "service"
  | "local";

/** A failed request, with a message that holds no secret. */
export class S3Error extends Error {
  readonly kind: S3ErrorKind;
  /** The HTTP status; 0 when no answer came. */
  readonly status: number;
  /** The S3 error code of the answer's XML body, when it had one. */
  readonly code: string | null;

  /**
   * @param kind - why the request failed.
   * @param message - a sentence without secrets.
   * @param status - the HTTP status, or 0.
   * @param code - the S3 error code, or null.
   */
  constructor(kind: S3ErrorKind, message: string, status = 0, code: string | null = null) {
    super(message);
    this.name = "S3Error";
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

/** What `head` answers for an object that exists. */
export interface S3Head {
  size: number;
  etag: string | null;
}

/** Options every call takes. */
export interface S3CallOptions {
  /** Stops the request. */
  signal?: AbortSignal;
}

/** The client of one bucket. */
export interface S3Client {
  /** The host of the configured endpoint, for messages. */
  readonly host: string;
  /**
   * @param key - an object key under the configured prefix, `/`-separated.
   * @returns the object's address.
   * @throws S3Error `local` for a key that is not a sane relative path.
   */
  url(key: string): URL;
  /**
   * Send the first `size` bytes of a file as an object, streamed.
   * @param key - the object key under the prefix.
   * @param path - the local file.
   * @param options - the byte count, the SHA-256 of those bytes when known (else the payload is unsigned over
   *   `https:`, and hashed in a first pass over `http:`), and a signal.
   */
  putFile(
    key: string,
    path: string,
    options: S3CallOptions & { size: number; sha256?: string },
  ): Promise<void>;
  /** Send bytes as an object. */
  putBytes(key: string, bytes: Uint8Array, options?: S3CallOptions): Promise<void>;
  /**
   * @returns the object's bytes, or null when it does not exist.
   * @throws S3Error `service` when it is longer than `limit` (1 MiB by default).
   */
  get(key: string, options?: S3CallOptions & { limit?: number }): Promise<Uint8Array | null>;
  /** @returns the object's size and ETag, or null when it does not exist. */
  head(key: string, options?: S3CallOptions): Promise<S3Head | null>;
  /** Delete an object; a missing object is not an error. */
  delete(key: string, options?: S3CallOptions): Promise<void>;
}

/**
 * @param text - a text from the settings.
 * @returns whether it holds an ASCII control character or a backslash.
 */
function hasControl(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 32 || code === 127 || code === 92) return true;
  }
  return false;
}

/**
 * @param path - a `/`-separated path.
 * @returns whether every segment is a usable name: not empty, not `.` or `..`, no control character or backslash.
 */
function isSanePath(path: string): boolean {
  if (path === "" || hasControl(path)) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** The settings of a bucket, checked and in the form requests use. */
interface Target {
  endpoint: URL;
  /** The segments of the endpoint's base path, decoded; empty for none. */
  basePath: string[];
  bucket: string;
  region: string;
  /** Without slashes at either end; empty for none. */
  prefix: string;
  pathStyle: boolean;
}

/**
 * @param message - why the settings are refused.
 * @returns the refusal.
 */
function bad(message: string): S3Error {
  return new S3Error("config", message);
}

/** A success that needs no reading. */
function nothing(): Promise<void> {
  return Promise.resolve();
}

/**
 * @param path - a local file.
 * @param size - the bytes of it to hash.
 * @returns the SHA-256 of its first `size` bytes, read as a stream.
 * @throws S3Error `local` when the file cannot be read.
 */
async function hashFile(path: string, size: number): Promise<string> {
  const hash = createHash("sha256");
  if (size === 0) return hash.digest("hex");
  try {
    const file = await open(path, READ_NO_FOLLOW);
    try {
      for await (const chunk of file.createReadStream({
        start: 0,
        end: size - 1,
        autoClose: false,
      })) {
        if (Buffer.isBuffer(chunk)) hash.update(chunk);
      }
    } finally {
      await file.close();
    }
  } catch {
    throw new S3Error("local", "The local file could not be read (it is gone, or a link).");
  }
  return hash.digest("hex");
}

/**
 * Check the settings of a bucket.
 * @param config - the settings.
 * @returns them in the form requests use.
 * @throws S3Error `config` with a sentence that says which setting is wrong; it never repeats a rejected endpoint,
 *   which could hold a password.
 */
export function checkConfig(config: S3Config): Target {
  let endpoint: URL;
  try {
    endpoint = new URL(config.endpoint);
  } catch {
    throw bad(
      "`endpoint` in the cs-storage settings is not an absolute address such as https://s3.example.com.",
    );
  }
  if (endpoint.username !== "" || endpoint.password !== "") {
    throw bad(
      "`endpoint` in the cs-storage settings holds a user name or password. Remove them; the keys are given " +
        "through `accessKeyEnv` and `secretKeyEnv`.",
    );
  }
  if (endpoint.protocol !== "https:") {
    const local = endpoint.protocol === "http:" && LOCAL_HOSTS.has(endpoint.hostname);
    if (!local) {
      throw bad(
        "`endpoint` in the cs-storage settings must be an https address. Plain http is allowed only for a " +
          "service on this machine (localhost, 127.0.0.1 or [::1]), such as a local test server.",
      );
    }
  }
  if (
    endpoint.search !== "" ||
    endpoint.hash !== "" ||
    config.endpoint.includes("?") ||
    config.endpoint.includes("#")
  ) {
    throw bad(
      "`endpoint` in the cs-storage settings must not have a query (`?`) or a fragment (`#`).",
    );
  }
  if (!REGION.test(config.region)) {
    throw bad(
      "`region` in the cs-storage settings must be a region name such as us-east-1: letters, digits, - and _.",
    );
  }
  if (
    !config.pathStyle &&
    (IPV4.test(endpoint.hostname) ||
      endpoint.hostname.startsWith("[") ||
      LOCAL_HOSTS.has(endpoint.hostname))
  ) {
    throw bad(
      "`endpoint` in the cs-storage settings is an IP address or localhost, which cannot take the bucket name in " +
        "front of it. Set `pathStyle` to address the bucket in the path.",
    );
  }
  const bucketShape = config.pathStyle ? BUCKET_PATH : BUCKET_HOST;
  if (!bucketShape.test(config.bucket) || config.bucket.includes("..")) {
    throw bad(
      config.pathStyle
        ? "`bucket` in the cs-storage settings must be a bucket name: letters, digits, '.', '-' and '_', 2 to 255 characters, no '..'."
        : "`bucket` in the cs-storage settings must be a bucket name that can be part of a host name (lower-case " +
            "letters, digits, '.' and '-', 3 to 63 characters, no '..'), or set `pathStyle` for another name.",
    );
  }
  const prefix = config.prefix.replace(/\/+$/, "");
  if (prefix !== "" && (prefix.startsWith("/") || !isSanePath(prefix))) {
    throw bad(
      "`prefix` in the cs-storage settings must be a relative key prefix such as backups/studio: no leading " +
        "slash, no empty, '.' or '..' part, no control character or backslash.",
    );
  }
  // The base path of the endpoint, if any, as decoded segments: the request path is built from them again with the
  // SigV4 encoding, so the path sent and the path signed are the same bytes.
  const trimmed = endpoint.pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  const basePath: string[] = [];
  for (const raw of trimmed === "" ? [] : trimmed.split("/")) {
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      segment = "";
    }
    if (segment === "" || segment === "." || segment === ".." || hasControl(segment)) {
      throw bad(
        "The path of `endpoint` in the cs-storage settings has an empty, '.' or '..' part, a control character or a " +
          "backslash. Give the service's address with a plain path, or none.",
      );
    }
    basePath.push(segment);
  }
  return {
    endpoint,
    basePath,
    bucket: config.bucket,
    region: config.region,
    prefix,
    pathStyle: config.pathStyle,
  };
}

/**
 * @param target - the checked settings.
 * @param key - an object key under the prefix.
 * @returns the object's address: `<endpoint>/<bucket>/<prefix>/<key>` path-style, else
 *   `<scheme>://<bucket>.<endpoint host>/<prefix>/<key>`; each segment URI-encoded as SigV4 wants it.
 * @throws S3Error `local` for a key that is not a sane relative path.
 */
function objectUrl(target: Target, key: string): URL {
  if (key.startsWith("/") || !isSanePath(key)) {
    // `local`, not `config`: one oddly named file must not stop a whole copy.
    throw new S3Error(
      "local",
      "The file's path cannot be an object key: it has an empty, '.' or '..' part, or a control character or backslash.",
    );
  }
  const full = target.prefix === "" ? key : `${target.prefix}/${key}`;
  const segments = [
    ...target.basePath,
    ...(target.pathStyle ? [target.bucket] : []),
    ...full.split("/"),
  ];
  // Every segment in the SigV4 form: only unreserved characters and `%XX` remain, which the URL parser keeps as they
  // are, so the path sent is the canonical URI signed.
  const path = `/${segments.map((segment) => uriEncode(segment)).join("/")}`;
  const url = new URL(target.endpoint.origin);
  if (!target.pathStyle) {
    const host = `${target.bucket}.${url.hostname}`;
    url.hostname = host;
    // The URL parser ignores a host it cannot take; a request must never go to the endpoint without its bucket.
    if (url.hostname !== host) {
      throw new S3Error(
        "config",
        "The bucket cannot be put in front of the endpoint's host name. Set `pathStyle` in the cs-storage settings.",
      );
    }
  }
  url.pathname = path;
  if (url.pathname !== path) {
    throw new S3Error("local", "The file's path cannot be sent as it is signed.");
  }
  return url;
}

/**
 * Read a response's body up to a limit.
 * @param response - the response.
 * @param limit - the most bytes to read.
 * @returns the bytes read, and whether the body was longer.
 */
async function readCapped(
  response: Response,
  limit: number,
): Promise<{ bytes: Uint8Array; over: boolean }> {
  if (response.body === null) return { bytes: new Uint8Array(), over: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { bytes: Buffer.concat(chunks, size), over: false };
    const room = limit - size;
    if (value.byteLength > room) {
      chunks.push(value.subarray(0, room));
      await reader.cancel();
      return { bytes: Buffer.concat(chunks, limit), over: true };
    }
    chunks.push(value);
    size += value.byteLength;
  }
}

/**
 * @param body - the start of an error answer.
 * @param keys - the keys of the request, which a code must not hold.
 * @returns the S3 error code it names, or null when it names none that looks like one.
 */
function errorCode(body: Uint8Array, keys: S3Credentials): string | null {
  const text = new TextDecoder().decode(body);
  const code = /<Code>\s*([^<]*?)\s*<\/Code>/.exec(text)?.[1];
  if (code === undefined || !ERROR_CODE.test(code)) return null;
  // A service that put a key where the code goes gets no quote at all.
  if (code.includes(keys.accessKeyId) || code.includes(keys.secretAccessKey)) return null;
  return code;
}

/**
 * @param error - what `fetch` threw.
 * @returns its cause, when it has one that is an error.
 */
function causeOf(error: unknown): (Error & { code?: unknown }) | null {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error ? cause : null;
}

/**
 * Create the client of a bucket. The settings are checked here, at use.
 * @param config - the bucket's settings.
 * @param deps - the keys and the HTTP client.
 * @returns the client.
 * @throws S3Error `config` for settings that cannot address a bucket.
 */
export function createS3(config: S3Config, deps: S3Deps): S3Client {
  const target = checkConfig(config);
  const host = target.endpoint.host;
  const requestMs = deps.requestMs ?? STORAGE_LIMITS.requestMs;
  const stallMs = deps.stallMs ?? STORAGE_LIMITS.stallMs;

  /** What a streamed body tells the request about its progress. */
  interface Progress {
    /** A chunk was handed to the HTTP client. */
    chunk(): void;
    /** The last byte was handed to the HTTP client. */
    end(): void;
    /** The file could not be read as declared. */
    failed(): void;
  }

  /** A request's body. */
  interface Built {
    body: NonNullable<RequestInit["body"]>;
    length: number;
    /** A file's stream: timed by the stall timer until its last byte is handed out. */
    streamed?: boolean;
    close?: () => void;
  }

  /** One request, from signing to the end of reading its answer. */
  interface Send {
    method: "PUT" | "GET" | "HEAD" | "DELETE";
    key: string;
    payloadHash: string;
    /** Builds the body when the request is sent; called once. */
    body?: (progress: Progress) => Built;
    signal: AbortSignal | undefined;
    /** Reads a success; the body is cancelled after it when it returns without reading. */
    read: (response: Response) => Promise<void>;
    /** Statuses that are not failures besides 2xx (404 for HEAD and DELETE). */
    accept?: (status: number) => boolean;
  }

  const refusedMessage = (status: number, code: string | null): string => {
    const hint =
      code === "SignatureDoesNotMatch"
        ? " The service computed another signature: the secret key or the region may be wrong."
        : code === "InvalidAccessKeyId"
          ? " The service does not know the access key ID."
          : "";
    return (
      `The bucket ${target.bucket} at ${host} refused the request (${String(status)}${code === null ? "" : ` ${code}`}): ` +
      "the credentials or the bucket policy do not allow it." +
      hint +
      ` Check the keys stored under the names that ${ACCESS_KEY_SETTING} and ${SECRET_KEY_SETTING} give, ` +
      "in DSH's credential settings, and that they may read and write the bucket."
    );
  };

  const failureOf = async (
    response: Response,
    method: string,
    keys: S3Credentials,
  ): Promise<S3Error> => {
    const status = response.status;
    let code: string | null = null;
    if (method !== "HEAD") {
      const read = await readCapped(response, ERROR_BODY_LIMIT_BYTES);
      code = errorCode(read.bytes, keys);
    } else {
      await response.body?.cancel();
    }
    if (status === 401 || status === 403)
      return new S3Error("refused", refusedMessage(status, code), status, code);
    if (status >= 300 && status <= 399) {
      return new S3Error(
        "redirect",
        `The storage service at ${host} answered ${method} with a redirect (${String(status)}), which is not followed. ` +
          "Set `endpoint` to the address the service itself uses, and check `pathStyle` and `region`.",
        status,
        code,
      );
    }
    if (code === "NoSuchBucket") {
      return new S3Error(
        "service",
        `The bucket ${target.bucket} does not exist at ${host}.`,
        status,
        code,
      );
    }
    return new S3Error(
      "service",
      `The storage service at ${host} answered ${method} with ${String(status)}${code === null ? "" : ` ${code}`}.`,
      status,
      code,
    );
  };

  const send = async (request: Send): Promise<void> => {
    const url = objectUrl(target, request.key);
    const callerStopped = (): boolean => request.signal?.aborted === true;
    if (callerStopped()) throw new S3Error("aborted", "The request was stopped.");
    let keys: S3Credentials;
    try {
      keys = await deps.credentials();
    } catch (error) {
      if (error instanceof S3Error) throw error;
      // Only our own sentence: another error could come from anywhere in the credential provider.
      throw new S3Error(
        "credentials",
        "The storage keys could not be read from DSH's credential store.",
      );
    }
    // One signal stops the request: the caller's, or the request's own timer. There is one timer at a time, re-armed
    // by a streamed body's progress, and it is cleared in every case.
    const budget = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expired: "request" | "stall" | null = null;
    let localFailure = false;
    /** Set once the answer's head has come: from then on only `requestMs` bounds the request. */
    let answered = false;
    /** Set when the request has ended: no timer is armed again. */
    let settled = false;
    /** What the timer armed now bounds (an object, so that the callbacks' writes are seen by the checks below). */
    const clock: { for: "request" | "stall" } = { for: "request" };
    const arm = (ms: number, why: "request" | "stall"): void => {
      if (settled) return;
      clock.for = why;
      clearTimeout(timer);
      timer = setTimeout(() => {
        expired = why;
        budget.abort();
      }, ms);
    };
    const signal =
      request.signal === undefined
        ? budget.signal
        : AbortSignal.any([request.signal, budget.signal]);
    const timedOut = (): S3Error =>
      new S3Error(
        "timeout",
        expired === "stall"
          ? `The storage service at ${host} took none of the file's bytes for ${duration(stallMs)}, so the upload ` +
              "was given up."
          : `The storage service at ${host} did not answer within ${duration(requestMs)}.`,
      );
    const built = request.body?.({
      chunk: () => {
        if (!answered) arm(stallMs, "stall");
      },
      end: () => {
        if (!answered) arm(requestMs, "request");
      },
      failed: () => {
        localFailure = true;
      },
    });
    if (built?.streamed === true) arm(stallMs, "stall");
    else arm(requestMs, "request");
    try {
      const headers = signRequest({
        method: request.method,
        url,
        headers: {},
        payloadHash: request.payloadHash,
        region: target.region,
        accessKeyId: keys.accessKeyId,
        secretAccessKey: keys.secretAccessKey,
      });
      if (built !== undefined) headers["content-length"] = String(built.length);
      let response: Response;
      try {
        response = await deps.fetch(url, {
          method: request.method,
          headers,
          ...(built === undefined ? {} : { body: built.body, duplex: "half" as const }),
          signal,
          redirect: "error",
          cache: "no-store",
        });
      } catch (error) {
        if (callerStopped()) throw new S3Error("aborted", "The request was stopped.");
        if (budget.signal.aborted) throw timedOut();
        if (localFailure) {
          throw new S3Error(
            "local",
            "The local file could not be read as it was when the copy began (it is gone, shorter, or a link), so it " +
              "was not sent.",
          );
        }
        const cause = causeOf(error);
        if (cause !== null && /redirect/i.test(cause.message)) {
          throw new S3Error(
            "redirect",
            `The storage service at ${host} answered with a redirect, which is not followed. Set \`endpoint\` to the ` +
              "address the service itself uses, and check `pathStyle` and `region`.",
          );
        }
        if (
          cause !== null &&
          /content-length|ContentLength/i.test(`${cause.name} ${cause.message}`)
        ) {
          throw new S3Error(
            "local",
            "The local file was shorter than when the copy began, so it was not sent.",
          );
        }
        const code =
          typeof cause?.code === "string" && NETWORK_CODE.test(cause.code) ? cause.code : null;
        throw new S3Error(
          "unreachable",
          `The storage service at ${host} could not be reached${code === null ? "" : ` (${code})`}. Check that ` +
            "`endpoint` in the cs-storage settings is right and that the service is running.",
        );
      }
      // An answer that came before the whole body was taken (an early refusal) is read within `requestMs`.
      answered = true;
      if (clock.for === "stall") arm(requestMs, "request");
      try {
        const ok =
          (response.status >= 200 && response.status <= 299) ||
          (request.accept?.(response.status) ?? false);
        if (!ok) throw await failureOf(response, request.method, keys);
        await request.read(response);
        // A body that `read` left alone is let go, so that the connection is free again.
        if (response.body !== null && !response.body.locked) await response.body.cancel();
      } catch (error) {
        if (error instanceof S3Error) throw error;
        if (callerStopped()) throw new S3Error("aborted", "The request was stopped.");
        if (budget.signal.aborted) throw timedOut();
        throw new S3Error("unreachable", `The answer of the storage service at ${host} broke off.`);
      }
    } finally {
      settled = true;
      clearTimeout(timer);
      built?.close?.();
    }
  };

  /**
   * The body of a file upload: exactly the first `size` bytes, whatever is appended to the file meanwhile, read only as
   * the HTTP client asks for them (high-water mark 0), so each chunk handed out is a sign the upload is moving.
   * @param path - the local file, opened without following a link in its last part.
   * @param size - the bytes to send.
   * @param progress - told about each chunk, the end, and a file that does not read as declared.
   * @returns the body.
   */
  const fileBody = (path: string, size: number, progress: Progress): Built => {
    if (size === 0) return { body: new Uint8Array(), length: 0 };
    let fd: number;
    try {
      fd = openSync(path, READ_NO_FOLLOW);
    } catch {
      throw new S3Error(
        "local",
        "The local file could not be opened (it is gone, or a link), so it was not sent.",
      );
    }
    // The stream owns the descriptor from here and closes it when it ends or is destroyed.
    const stream = createReadStream(path, { fd, start: 0, end: size - 1 });
    const chunks = stream[Symbol.asyncIterator]();
    let handed = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          let next: IteratorResult<unknown>;
          try {
            next = await chunks.next();
          } catch (error) {
            progress.failed();
            controller.error(error);
            return;
          }
          const chunk: unknown = next.value;
          if (next.done === true || !(chunk instanceof Uint8Array)) {
            if (handed !== size) {
              progress.failed();
              controller.error(new Error("The file ended early."));
              return;
            }
            controller.close();
            return;
          }
          handed += chunk.byteLength;
          controller.enqueue(chunk);
          if (handed >= size) progress.end();
          else progress.chunk();
        },
        cancel() {
          stream.destroy();
        },
      },
      { highWaterMark: 0 },
    );
    return {
      body,
      length: size,
      streamed: true,
      close: () => {
        stream.destroy();
      },
    };
  };

  return {
    host,
    url: (key) => objectUrl(target, key),
    async putFile(key, path, options) {
      const { size } = options;
      if (!Number.isSafeInteger(size) || size < 0)
        throw new S3Error("local", "The file size is not a byte count.");
      const payloadHash =
        options.sha256 ??
        (target.endpoint.protocol === "https:" ? UNSIGNED_PAYLOAD : await hashFile(path, size));
      await send({
        method: "PUT",
        key,
        payloadHash,
        signal: options.signal,
        body: (progress) => fileBody(path, size, progress),
        read: nothing,
      });
    },
    async putBytes(key, bytes, options = {}) {
      await send({
        method: "PUT",
        key,
        payloadHash: sha256Hex(bytes),
        signal: options.signal,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- fetch's BodyInit wants an ArrayBuffer-backed view; the bytes given are never SharedArrayBuffer-backed.
        body: () => ({ body: bytes as Uint8Array<ArrayBuffer>, length: bytes.byteLength }),
        read: nothing,
      });
    },
    async get(key, options = {}) {
      const limit = options.limit ?? GET_LIMIT_BYTES;
      let result: Uint8Array | null = null;
      await send({
        method: "GET",
        key,
        payloadHash: EMPTY_PAYLOAD_HASH,
        signal: options.signal,
        accept: (status) => status === 404,
        read: async (response) => {
          if (response.status === 404) return;
          const read = await readCapped(response, limit);
          if (read.over) {
            throw new S3Error(
              "service",
              `The object at ${host} is longer than ${String(limit)} bytes, so it was not read.`,
              response.status,
            );
          }
          result = read.bytes;
        },
      });
      return result;
    },
    async head(key, options = {}) {
      let result: S3Head | null = null;
      await send({
        method: "HEAD",
        key,
        payloadHash: EMPTY_PAYLOAD_HASH,
        signal: options.signal,
        accept: (status) => status === 404,
        read: (response) => {
          if (response.status !== 404) {
            const length = Number(response.headers.get("content-length"));
            result = {
              size:
                response.headers.has("content-length") && Number.isSafeInteger(length)
                  ? length
                  : -1,
              etag: response.headers.get("etag"),
            };
          }
          return Promise.resolve();
        },
      });
      return result;
    },
    async delete(key, options = {}) {
      await send({
        method: "DELETE",
        key,
        payloadHash: EMPTY_PAYLOAD_HASH,
        signal: options.signal,
        accept: (status) => status === 404,
        read: nothing,
      });
    },
  };
}
