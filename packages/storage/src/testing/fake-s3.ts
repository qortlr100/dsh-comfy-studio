/**
 * A fake S3 service for the unit tests: a real HTTP server on 127.0.0.1 (port 0) that keeps objects in memory, speaks
 * path-style `PUT`/`GET`/`HEAD`/`DELETE`, and verifies every request's SigV4 signature itself with the test keys, so a
 * request whose canonical form differs from what was signed fails the test. A hook lets a test answer otherwise (403,
 * 500, a redirect, a slow or a hanging answer, a body that echoes the keys).
 *
 * The keys here are made up for the tests and name no account.
 *
 * @module @cs/storage/testing/fake-s3
 */
import { createHash } from "node:crypto";
import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { UNSIGNED_PAYLOAD, sha256Hex, signRequest } from "@cs/comfy/support/sigv4";

/** The made-up keys the tests sign with. */
export const TEST_KEYS = {
  accessKeyId: "AKIACSFAKE0TEST0ONLY",
  secretAccessKey: "cs+fake/secret-for-unit-tests-only-0000000",
} as const;
/** The region the fake service expects. */
export const TEST_REGION = "test-region-1";
/** The bucket the tests use. */
export const TEST_BUCKET = "cs-test-bucket";

/** One request as the fake service received it. */
export interface FakeRequest {
  method: string;
  url: URL;
  /** Empty for a request to the service root. */
  bucket: string;
  /** The object key, decoded. */
  key: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/**
 * How the service reads the body of a `PUT`, set for a test: stop reading for good after some bytes (a stalled
 * upload: the client's socket fills and it can hand out no more), or pause after every chunk it receives (a slow line).
 */
export interface FakeReading {
  /** Stop reading once this many bytes have come; the request is then never answered. */
  stallAfterBytes?: number;
  /** Milliseconds to stop reading after each chunk that came. */
  pauseMs?: number;
}

/** What a hook may answer instead of the service. */
export type FakeAnswer =
  | { status: number; body?: string | Buffer; headers?: Record<string, string>; delayMs?: number }
  | "hang";

/**
 * @param stamp - an `x-amz-date` value, `20130524T000000Z`.
 * @returns the time, or null when it is not one.
 */
function parseAmzDate(stamp: string): Date | null {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(stamp);
  if (match === null) return null;
  const [, y, mo, d, h, mi, s] = match;
  return new Date(`${y ?? ""}-${mo ?? ""}-${d ?? ""}T${h ?? ""}:${mi ?? ""}:${s ?? ""}Z`);
}

/**
 * @param headers - request headers.
 * @param name - a lower-case name.
 * @returns its single value, or undefined.
 */
function header(
  headers: IncomingHttpHeaders | Record<string, string>,
  name: string,
): string | undefined {
  const value: unknown = headers[name];
  return typeof value === "string" ? value : undefined;
}

/**
 * Verify a request's SigV4 signature with the test keys, as the service would.
 * @param method - the method.
 * @param url - the address as sent (its path in the encoded form that was on the wire).
 * @param headers - the request headers, lower-case names.
 * @returns null when the signature holds, else why not.
 */
export function verifySignature(
  method: string,
  url: URL,
  headers: IncomingHttpHeaders | Record<string, string>,
): string | null {
  const authorization = header(headers, "authorization");
  if (authorization === undefined) return "no authorization header";
  const match =
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(
      authorization,
    );
  if (match === null) return "malformed authorization header";
  const [, keyId, day, region, signedNames = ""] = match;
  if (keyId !== TEST_KEYS.accessKeyId) return "unknown access key";
  if (region !== TEST_REGION) return "wrong region";
  const stamp = header(headers, "x-amz-date") ?? "";
  const date = parseAmzDate(stamp);
  if (date === null || stamp.slice(0, 8) !== day) return "bad x-amz-date";
  const payloadHash = header(headers, "x-amz-content-sha256");
  if (payloadHash === undefined) return "no x-amz-content-sha256";
  const names = signedNames.split(";");
  for (const needed of ["host", "x-amz-date", "x-amz-content-sha256"]) {
    if (!names.includes(needed)) return `${needed} is not signed`;
  }
  const signed: Record<string, string> = {};
  for (const name of names) {
    if (name === "host") continue;
    const value = header(headers, name);
    if (value === undefined) return `signed header ${name} is missing`;
    signed[name] = value;
  }
  const expected = signRequest({
    method,
    url,
    headers: signed,
    payloadHash,
    region: TEST_REGION,
    accessKeyId: TEST_KEYS.accessKeyId,
    secretAccessKey: TEST_KEYS.secretAccessKey,
    date,
  });
  return expected.authorization === authorization ? null : "signature does not match";
}

/**
 * @param bytes - an object's bytes.
 * @returns its ETag as S3 gives it for a single PUT: the quoted MD5.
 */
function etag(bytes: Buffer): string {
  return `"${createHash("md5").update(bytes).digest("hex")}"`;
}

/**
 * @param code - an S3 error code.
 * @param message - its message.
 * @returns the XML error body.
 */
export function errorXml(code: string, message = ""): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${message}</Message></Error>`;
}

/** The fake service. */
export class FakeS3 {
  /** `<bucket>/<key>` → bytes. */
  readonly objects = new Map<string, Buffer>();
  /** Every request, in the order the service read them to their end. */
  readonly requests: FakeRequest[] = [];
  /** Answers a request instead of the service when it returns something. */
  hook: ((request: FakeRequest) => FakeAnswer | undefined) | null = null;
  /** How the bodies of `PUT` requests are read; at full speed when null. */
  reading: FakeReading | null = null;
  /** The bytes of each `PUT` body that stopped being read, when it stopped: one entry per stalled request. */
  readonly stalled: number[] = [];
  /** The answers left hanging, ended when the server closes. */
  private readonly hanging = new Set<ServerResponse>();
  private readonly server: Server;
  /** `http://127.0.0.1:<port>`. */
  readonly endpoint: string;

  private constructor(server: Server, endpoint: string) {
    this.server = server;
    this.endpoint = endpoint;
  }

  /** @returns a started service on a free port. */
  static async start(): Promise<FakeS3> {
    const holder: { fake: FakeS3 | null } = { fake: null };
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      const reading = req.method === "PUT" ? holder.fake?.reading : undefined;
      let received = 0;
      req.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        received += chunk.byteLength;
        const fake = holder.fake;
        if (reading === undefined || reading === null || fake === null) return;
        if (reading.stallAfterBytes !== undefined && received >= reading.stallAfterBytes) {
          // Never read again: the client can only wait. The server's close destroys the answer.
          req.pause();
          fake.stalled.push(received);
          fake.hanging.add(res);
          return;
        }
        if (reading.pauseMs !== undefined) {
          req.pause();
          setTimeout(() => {
            if (!req.destroyed) req.resume();
          }, reading.pauseMs);
        }
      });
      req.on("end", () => {
        holder.fake?.answer(
          req.method ?? "",
          req.url ?? "/",
          req.headers,
          Buffer.concat(chunks),
          res,
        );
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const fake = new FakeS3(
      server,
      `http://127.0.0.1:${String((address satisfies AddressInfo).port)}`,
    );
    holder.fake = fake;
    return fake;
  }

  /** @param key - an object key under the bucket. @returns the stored bytes. */
  object(key: string, bucket = TEST_BUCKET): Buffer | undefined {
    return this.objects.get(`${bucket}/${key}`);
  }

  /** @returns the requests of one method. */
  of(method: string): FakeRequest[] {
    return this.requests.filter((request) => request.method === method);
  }

  /** Stop the server and every connection, the hanging ones too. */
  async close(): Promise<void> {
    for (const res of this.hanging) res.destroy();
    this.hanging.clear();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
  }

  /** Answer one request whose body has been read. */
  private answer(
    method: string,
    rawUrl: string,
    headers: IncomingHttpHeaders,
    body: Buffer,
    res: ServerResponse,
  ): void {
    const url = new URL(rawUrl, `http://${header(headers, "host") ?? "127.0.0.1"}`);
    const [bucketPart = "", ...keyParts] = url.pathname.slice(1).split("/");
    const request: FakeRequest = {
      method,
      url,
      bucket: decodeURIComponent(bucketPart),
      key: keyParts.map((part) => decodeURIComponent(part)).join("/"),
      headers,
      body,
    };
    this.requests.push(request);
    const hooked = this.hook?.(request);
    if (hooked === "hang") {
      this.hanging.add(res);
      return;
    }
    if (hooked !== undefined) {
      const send = (): void => {
        res.writeHead(hooked.status, { "content-type": "application/xml", ...hooked.headers });
        res.end(method === "HEAD" ? undefined : hooked.body);
      };
      if (hooked.delayMs === undefined) send();
      else {
        this.hanging.add(res);
        setTimeout(() => {
          this.hanging.delete(res);
          if (!res.destroyed) send();
        }, hooked.delayMs);
      }
      return;
    }
    this.serve(request, res);
  }

  /** The service's own answer. */
  private serve(request: FakeRequest, res: ServerResponse): void {
    const fail = (status: number, code: string): void => {
      res.writeHead(status, { "content-type": "application/xml" });
      res.end(request.method === "HEAD" ? undefined : errorXml(code));
    };
    const problem = verifySignature(request.method, request.url, request.headers);
    if (problem !== null) {
      fail(403, "SignatureDoesNotMatch");
      return;
    }
    const payloadHash = header(request.headers, "x-amz-content-sha256");
    if (payloadHash !== UNSIGNED_PAYLOAD && payloadHash !== sha256Hex(request.body)) {
      fail(400, "XAmzContentSHA256Mismatch");
      return;
    }
    if (request.bucket !== TEST_BUCKET) {
      fail(404, "NoSuchBucket");
      return;
    }
    const id = `${request.bucket}/${request.key}`;
    const stored = this.objects.get(id);
    switch (request.method) {
      case "PUT":
        this.objects.set(id, request.body);
        res.writeHead(200, { etag: etag(request.body) });
        res.end();
        return;
      case "GET":
      case "HEAD":
        if (stored === undefined) {
          fail(404, "NoSuchKey");
          return;
        }
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": String(stored.byteLength),
          etag: etag(stored),
        });
        res.end(request.method === "HEAD" ? undefined : stored);
        return;
      case "DELETE":
        this.objects.delete(id);
        res.writeHead(204);
        res.end();
        return;
      default:
        fail(405, "MethodNotAllowed");
    }
  }
}
