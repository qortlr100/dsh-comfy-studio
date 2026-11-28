import { createHash, randomBytes } from "node:crypto";
import { symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { asError } from "@cs/project/testing/support";
import { UNSIGNED_PAYLOAD, uriEncode } from "@cs/comfy/support/sigv4";
import { S3Error, checkConfig, createS3, type S3Deps } from "./s3.ts";
import { errorXml, TEST_BUCKET, TEST_KEYS, verifySignature } from "./testing/fake-s3.ts";
import {
  ACCESS_REF,
  SECRET_REF,
  expectNoSecrets,
  fakeS3,
  rejection,
  settings,
  tempDir,
} from "./testing/support.ts";
import type { S3Config } from "./types.ts";

/**
 * @param config - the settings.
 * @param deps - parts of the dependencies to replace.
 * @returns the client and how often it asked for the keys.
 */
function client(config: S3Config, deps: Partial<S3Deps> = {}) {
  const asked = { count: 0 };
  const s3 = createS3(config, {
    credentials: () => {
      asked.count += 1;
      return Promise.resolve({ ...TEST_KEYS });
    },
    fetch: (input, init) => globalThis.fetch(input, init),
    ...deps,
  });
  return { s3, asked };
}

/**
 * @param error - what a call threw.
 * @param kind - the kind the test expects.
 * @returns it as an {@link S3Error} of that kind.
 */
function s3Error(error: unknown, kind: S3Error["kind"]): S3Error {
  const typed = asError(error, S3Error);
  expect(typed.kind).toBe(kind);
  return typed;
}

/** A fetch that answers 200 itself and records what it was given, with the signature verified. */
function recordingFetch() {
  const seen: {
    url: URL;
    method: string;
    headers: Record<string, string>;
    body: Buffer;
    problem: string | null;
  }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(init?.headers ?? {})) {
      if (typeof value === "string") headers[name.toLowerCase()] = value;
    }
    headers.host = url.host;
    const body =
      init?.body === undefined || init.body === null
        ? Buffer.alloc(0)
        : Buffer.from(await new Response(init.body).arrayBuffer());
    const method = init?.method ?? "GET";
    seen.push({ url, method, headers, body, problem: verifySignature(method, url, headers) });
    return new Response(null, { status: 200, headers: { "content-length": "0" } });
  };
  return { seen, fetch };
}

describe("addressing", () => {
  it("builds path-style and virtual-hosted addresses, joining the prefix without double slashes", () => {
    const path = client(settings("https://s3.example.test/", { prefix: "backups/studio/" })).s3;
    expect(path.url("p1/records.jsonl").href).toBe(
      `https://s3.example.test/${TEST_BUCKET}/backups/studio/p1/records.jsonl`,
    );
    const hosted = client(settings("https://s3.example.test", { pathStyle: false, prefix: "" })).s3;
    expect(hosted.url("p1/line.json").href).toBe(
      `https://${TEST_BUCKET}.s3.example.test/p1/line.json`,
    );
    const based = client(settings("https://gateway.example.test/s3/", { prefix: "x" })).s3;
    expect(based.url("k").href).toBe(`https://gateway.example.test/s3/${TEST_BUCKET}/x/k`);
  });

  it("encodes each key segment as SigV4 wants it: spaces, Korean and +", () => {
    const { s3 } = client(settings("https://s3.example.test"));
    expect(s3.url("폴더/a b+c(1).txt").pathname).toBe(
      `/${TEST_BUCKET}/%ED%8F%B4%EB%8D%94/a%20b%2Bc%281%29.txt`,
    );
  });

  it("refuses keys that are not relative paths of usable names", async () => {
    const { s3 } = client(settings("https://s3.example.test"));
    for (const key of ["/abs", "a/../b", "a//b", "./a", "a\\b", "a\u0001b", ""]) {
      s3Error(await rejection(Promise.resolve().then(() => s3.url(key))), "local");
    }
  });

  it("signs a virtual-hosted request for the bucket's own host", async () => {
    const { seen, fetch } = recordingFetch();
    const { s3 } = client(
      settings("https://s3.example.test", { pathStyle: false, prefix: "pre" }),
      { fetch },
    );
    await s3.putBytes("p/one two", Buffer.from("hello"));
    const [request] = seen;
    expect(request?.url.host).toBe(`${TEST_BUCKET}.s3.example.test`);
    expect(request?.url.pathname).toBe("/pre/p/one%20two");
    expect(request?.problem).toBeNull();
    expect(request?.body.toString()).toBe("hello");
  });

  it("sends a base path with characters SigV4 encodes exactly as it signs it", async () => {
    const { seen, fetch } = recordingFetch();
    // The URL parser leaves ! ' ( ) * as they are; SigV4 encodes them. `%7E` is `~`, which SigV4 leaves as it is.
    const { s3 } = client(settings("https://gw.example.test/a!b'(c)*/d%7Ee/", { prefix: "p(1)" }), {
      fetch,
    });
    await s3.putBytes("k*", Buffer.from("x"));
    const [request] = seen;
    const sent = request?.url.pathname ?? "";
    expect(sent).toBe(`/a%21b%27%28c%29%2A/d~e/${TEST_BUCKET}/p%281%29/k%2A`);
    // What a service computes as the canonical URI: each segment decoded, then encoded with the SigV4 rules.
    const canonical = sent
      .split("/")
      .map((segment) => uriEncode(decodeURIComponent(segment)))
      .join("/");
    expect(sent).toBe(canonical);
    expect(request?.problem).toBeNull();
  });

  it("refuses virtual-hosted addressing for an IP address or localhost, and a base path with an empty part", () => {
    for (const endpoint of [
      "http://127.0.0.1:9000",
      "http://localhost:9000",
      "http://[::1]:9000",
      "https://10.0.0.5",
    ]) {
      const message = refusal(settings(endpoint, { pathStyle: false }));
      expect(message).toContain("`pathStyle`");
    }
    expect(checkConfig(settings("http://127.0.0.1:9000", { pathStyle: true })).pathStyle).toBe(
      true,
    );
    expect(refusal(settings("https://gw.example.test/a//b"))).toContain("empty");
  });
});

/**
 * @param config - settings that are expected to be refused.
 * @returns the refusal's message.
 */
function refusal(config: S3Config): string {
  try {
    checkConfig(config);
  } catch (error) {
    expectNoSecrets(error);
    return s3Error(error, "config").message;
  }
  throw new Error("Expected the settings to be refused.");
}

describe("settings", () => {
  const base = settings("https://s3.example.test");

  it("allows plain http only for this machine, and says so", () => {
    expect(refusal({ ...base, endpoint: "http://s3.example.test" })).toContain(
      "localhost, 127.0.0.1 or [::1]",
    );
    for (const endpoint of [
      "http://localhost:9000",
      "http://127.0.0.1:9000",
      "http://[::1]:9000",
    ]) {
      expect(checkConfig({ ...base, endpoint }).endpoint.protocol).toBe("http:");
    }
    expect(refusal({ ...base, endpoint: "ftp://s3.example.test" })).toContain("https");
  });

  it("refuses an endpoint with user-info, a query or a fragment, without repeating it", () => {
    const message = refusal({ ...base, endpoint: "https://user:hunter2@s3.example.test" });
    expect(message).toContain("user name or password");
    expect(message).not.toContain("hunter2");
    expect(refusal({ ...base, endpoint: "https://s3.example.test/?x=1" })).toContain("query");
    expect(refusal({ ...base, endpoint: "https://s3.example.test/#a" })).toContain("fragment");
    expect(refusal({ ...base, endpoint: "not an address" })).toContain("absolute address");
  });

  it("refuses a prefix with '..', a leading slash or control characters, and odd bucket names", () => {
    for (const prefix of ["a/../b", "..", "/abs", "a//b", "a\nb", "a\\b"]) {
      expect(refusal({ ...base, prefix })).toContain("`prefix`");
    }
    expect(checkConfig({ ...base, prefix: "a/b/" }).prefix).toBe("a/b");
    expect(refusal({ ...base, pathStyle: false, bucket: "Upper_Case" })).toContain("host name");
    expect(checkConfig({ ...base, pathStyle: true, bucket: "Upper_Case" }).bucket).toBe(
      "Upper_Case",
    );
    expect(refusal({ ...base, bucket: "a..b" })).toContain("`bucket`");
    expect(refusal({ ...base, region: "us east" })).toContain("`region`");
  });
});

describe("requests against the fake service", () => {
  it("streams a 3 MiB file with content-length, no chunking, and the declared payload hash", async () => {
    const fake = await fakeS3();
    const dir = tempDir();
    const bytes = randomBytes(3 * 1024 * 1024);
    const path = join(dir, "big.bin");
    writeFileSync(path, bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const { s3 } = client(settings(fake.endpoint));
    await s3.putFile("p/assets/objects/big", path, { size: bytes.byteLength, sha256 });
    const [put] = fake.of("PUT");
    expect(put?.headers["content-length"]).toBe(String(bytes.byteLength));
    expect(put?.headers["transfer-encoding"]).toBeUndefined();
    expect(put?.headers["x-amz-content-sha256"]).toBe(sha256);
    expect(fake.object("p/assets/objects/big")?.equals(bytes)).toBe(true);
  });

  it("sends only the first `size` bytes of a file that is longer", async () => {
    const fake = await fakeS3();
    const path = join(tempDir(), "log.jsonl");
    writeFileSync(path, "line one\nline two\n");
    const { s3 } = client(settings(fake.endpoint));
    await s3.putFile("p/log.jsonl", path, { size: 9 });
    expect(fake.object("p/log.jsonl")?.toString()).toBe("line one\n");
    // Over http without a given hash the client hashes the bytes first: the service checks them.
    expect(fake.of("PUT")[0]?.headers["x-amz-content-sha256"]).toBe(
      createHash("sha256").update("line one\n").digest("hex"),
    );
  });

  it("does not follow a file that was swapped for a symbolic link", async () => {
    const fake = await fakeS3();
    const dir = tempDir();
    writeFileSync(join(dir, "elsewhere.txt"), "not part of the project");
    symlinkSync(join(dir, "elsewhere.txt"), join(dir, "object"));
    const { s3 } = client(settings(fake.endpoint));
    for (const options of [{ size: 10, sha256: "0".repeat(64) }, { size: 10 }]) {
      const error = s3Error(
        await rejection(s3.putFile("p/object", join(dir, "object"), options)),
        "local",
      );
      expect(error.message).toContain("link");
    }
    expect(fake.requests).toHaveLength(0);
  });

  it("sends UNSIGNED-PAYLOAD over https when no hash is given", async () => {
    const { seen, fetch } = recordingFetch();
    const path = join(tempDir(), "f.txt");
    writeFileSync(path, "streamed without a hash");
    const { s3 } = client(settings("https://s3.example.test"), { fetch });
    await s3.putFile("p/f.txt", path, { size: 23 });
    expect(seen[0]?.headers["x-amz-content-sha256"]).toBe(UNSIGNED_PAYLOAD);
    expect(seen[0]?.headers["content-length"]).toBe("23");
    expect(seen[0]?.problem).toBeNull();
    expect(seen[0]?.body.toString()).toBe("streamed without a hash");
  });

  it("puts, heads, gets and deletes a key with spaces, Korean and +", async () => {
    const fake = await fakeS3();
    const { s3, asked } = client(settings(fake.endpoint, { prefix: "백업/studio" }));
    const key = "프로젝트/a b+c.txt";
    expect(await s3.head(key)).toBeNull();
    await s3.putBytes(key, Buffer.from("안녕"));
    expect(fake.object(`백업/studio/${key}`)?.toString()).toBe("안녕");
    const head = await s3.head(key);
    expect(head?.size).toBe(Buffer.byteLength("안녕"));
    expect(head?.etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(Buffer.from((await s3.get(key)) ?? []).toString()).toBe("안녕");
    await s3.delete(key);
    expect(await s3.get(key)).toBeNull();
    await s3.delete(key);
    // The keys were asked for at every request, and every request was signed as sent.
    expect(asked.count).toBe(fake.requests.length);
    expect(
      fake.requests.every(
        (request) => verifySignature(request.method, request.url, request.headers) === null,
      ),
    ).toBe(true);
  });

  it("refuses to read an object longer than the limit", async () => {
    const fake = await fakeS3();
    const { s3 } = client(settings(fake.endpoint));
    await s3.putBytes("big", Buffer.alloc(2048));
    expect(s3Error(await rejection(s3.get("big", { limit: 1024 })), "service").message).toContain(
      "longer than 1024",
    );
  });

  it("is refused by the fake service when signed with another secret", async () => {
    const fake = await fakeS3();
    const { s3 } = client(settings(fake.endpoint), {
      credentials: () =>
        Promise.resolve({ accessKeyId: TEST_KEYS.accessKeyId, secretAccessKey: "another-secret" }),
    });
    const error = s3Error(await rejection(s3.putBytes("k", Buffer.from("x"))), "refused");
    expect(error.code).toBe("SignatureDoesNotMatch");
    expect(error.message).toContain("secret key or the region may be wrong");
    expect(error.message).not.toContain("another-secret");
  });
});

describe("failures", () => {
  it("names the service and both references on a 403, never the keys the body echoes", async () => {
    const fake = await fakeS3();
    fake.hook = (request) => ({
      status: 403,
      body: errorXml(
        "AccessDenied",
        `Key ${TEST_KEYS.accessKeyId} secret ${TEST_KEYS.secretAccessKey} ${String(request.headers.authorization)}`,
      ),
    });
    const { s3 } = client(settings(fake.endpoint));
    const error = s3Error(await rejection(s3.putBytes("k", Buffer.from("x"))), "refused");
    expect(error.status).toBe(403);
    expect(error.code).toBe("AccessDenied");
    expect(error.message).toContain(`bucket ${TEST_BUCKET}`);
    expect(error.message).toContain(new URL(fake.endpoint).host);
    // The settings by name, never the (here key-shaped) references they hold: `rejection` checked that.
    expect(error.message).toContain("`accessKeyEnv`");
    expect(error.message).toContain("CS_S3_SECRET_KEY_REF");
    expect(error.message).toContain("DSH's credential settings");
    expect(error.message).not.toContain(ACCESS_REF);
    expect(error.message).not.toContain(SECRET_REF);
    expect(error.message).not.toMatch(/Signature=|Credential=|AWS4-HMAC/);
    // A key where the code goes is not quoted either.
    fake.hook = () => ({ status: 403, body: errorXml(TEST_KEYS.accessKeyId) });
    expect(s3Error(await rejection(s3.get("k")), "refused").code).toBeNull();
  });

  it("reads at most 64 KiB of an error body", async () => {
    const fake = await fakeS3();
    const { s3 } = client(settings(fake.endpoint));
    fake.hook = () => ({
      status: 500,
      body: `${errorXml("InternalError")}${"x".repeat(1024 * 1024)}`,
    });
    const early = s3Error(await rejection(s3.get("k")), "service");
    expect(early.code).toBe("InternalError");
    expect(early.message.length).toBeLessThan(200);
    fake.hook = () => ({
      status: 500,
      body: `<Error>${" ".repeat(70 * 1024)}<Code>Late</Code></Error>`,
    });
    expect(s3Error(await rejection(s3.get("k")), "service").code).toBeNull();
  });

  it("refuses a redirect", async () => {
    const fake = await fakeS3();
    fake.hook = () => ({ status: 307, headers: { location: "http://127.0.0.1:1/elsewhere" } });
    const { s3 } = client(settings(fake.endpoint));
    expect(
      s3Error(await rejection(s3.putBytes("k", Buffer.from("x"))), "redirect").message,
    ).toContain("not followed");
    expect(fake.requests).toHaveLength(1);
  });

  it("ends promptly when a hanging request is stopped, and clears its timer", async () => {
    const fake = await fakeS3();
    fake.hook = () => "hang";
    const requestMs = 123_457;
    const setSpy = vi.spyOn(globalThis, "setTimeout");
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { s3 } = client(settings(fake.endpoint), { requestMs });
    const stop = new AbortController();
    const started = Date.now();
    const pending = rejection(s3.get("k", { signal: stop.signal }));
    setTimeout(() => {
      stop.abort();
    }, 50);
    s3Error(await pending, "aborted");
    expect(Date.now() - started).toBeLessThan(2000);
    const ours = setSpy.mock.results.filter(
      (_, index) => setSpy.mock.calls[index]?.[1] === requestMs,
    );
    expect(ours).toHaveLength(1);
    expect(clearSpy.mock.calls.map(([handle]) => handle)).toContain(ours[0]?.value);
  });

  it("gives up on a request after its time budget", async () => {
    const fake = await fakeS3();
    fake.hook = () => "hang";
    const { s3 } = client(settings(fake.endpoint), { requestMs: 150 });
    expect(s3Error(await rejection(s3.head("k")), "timeout").message).toContain("did not answer");
  });

  it("says the service could not be reached when nothing listens", async () => {
    const port = await new Promise<number>((resolve) => {
      const server = createServer();
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        server.close(() => {
          resolve(typeof address === "object" && address !== null ? address.port : 1);
        });
      });
    });
    const { s3 } = client(settings(`http://127.0.0.1:${String(port)}`));
    const error = s3Error(await rejection(s3.putBytes("k", Buffer.from("x"))), "unreachable");
    expect(error.message).toContain("could not be reached");
    expect(error.message).toContain("ECONNREFUSED");
  });

  it("passes on a credentials refusal and hides any other error of the credential store", async () => {
    const fake = await fakeS3();
    const own = new S3Error("credentials", "No key is stored for X.");
    const refused = client(settings(fake.endpoint), { credentials: () => Promise.reject(own) }).s3;
    expect(await rejection(refused.head("k"))).toBe(own);
    const broken = client(settings(fake.endpoint), {
      credentials: () => Promise.reject(new Error(`store broke near ${TEST_KEYS.secretAccessKey}`)),
    }).s3;
    const error = asError(await rejection(broken.head("k")), S3Error);
    expect(error.kind).toBe("credentials");
    expect(fake.requests).toHaveLength(0);
  });
});

/** @returns the error fetch rejects with when its signal stops it. */
function abortError(): DOMException {
  return new DOMException("This operation was aborted", "AbortError");
}

/**
 * A fetch that takes a streamed body one chunk at a time with a pause before each read, as a slow line would, then
 * answers 200, or with `hangAfterBody` never answers. Like the real one, it stops when the request's signal does.
 * @param pauseMs - the pause before each read of the body.
 * @param hangAfterBody - take the whole body, then never answer.
 * @returns the fetch and what it took.
 */
function slowFetch(pauseMs: number, hangAfterBody = false) {
  const taken = { bytes: 0, reads: 0 };
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    const signal = init?.signal ?? null;
    const wait = (ms: number): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        if (signal?.aborted === true) {
          reject(abortError());
          return;
        }
        const onAbort = (): void => {
          clearTimeout(timer);
          reject(abortError());
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    const body = init?.body;
    if (body instanceof ReadableStream) {
      const reader = body.getReader();
      try {
        for (;;) {
          await wait(pauseMs);
          const next = await reader.read();
          if (next.done) break;
          const chunk: unknown = next.value;
          if (chunk instanceof Uint8Array) {
            taken.bytes += chunk.byteLength;
            taken.reads += 1;
          }
        }
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
      }
    }
    if (hangAfterBody) await wait(2 ** 31 - 1);
    return new Response(null, { status: 200, headers: { "content-length": "0" } });
  };
  return { taken, fetch };
}

/**
 * Spy on the timers of the current test.
 * @param delays - the delays of the timers that are the client's own.
 * @returns the handles of the client's timers and of every cleared timer.
 */
function timerSpy(delays: number[]) {
  const setSpy = vi.spyOn(globalThis, "setTimeout");
  const clearSpy = vi.spyOn(globalThis, "clearTimeout");
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  return {
    ours: (): unknown[] =>
      setSpy.mock.results
        .filter((_, index) => delays.includes(Number(setSpy.mock.calls[index]?.[1])))
        .map((result) => result.value),
    cleared: (): unknown[] => clearSpy.mock.calls.map(([handle]) => handle),
  };
}

describe("time limits of an upload", () => {
  it("gives up an upload the service stopped reading after the stall time, not the request time", async () => {
    const fake = await fakeS3();
    const stallMs = 211;
    const requestMs = 30_011;
    const timers = timerSpy([stallMs, requestMs]);
    // Larger than what the sockets of both ends can buffer, so the client cannot hand out the whole body.
    const bytes = Buffer.alloc(32 * 1024 * 1024, 7);
    const path = join(tempDir(), "big.bin");
    writeFileSync(path, bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    fake.reading = { stallAfterBytes: 256 * 1024 };
    const { s3 } = client(settings(fake.endpoint), { stallMs, requestMs });
    const started = Date.now();
    const error = s3Error(
      await rejection(s3.putFile("p/assets/objects/big", path, { size: bytes.byteLength, sha256 })),
      "timeout",
    );
    const elapsed = Date.now() - started;
    expect(error.message).toContain("took none of the file's bytes for 211 ms");
    expect(elapsed).toBeGreaterThanOrEqual(stallMs);
    expect(elapsed).toBeLessThan(5_000);
    expect(fake.stalled).toHaveLength(1);
    expect(fake.stalled[0]).toBeLessThan(bytes.byteLength);
    expect(fake.object("p/assets/objects/big")).toBeUndefined();
    // The stall timer was re-armed as chunks went out, and every timer the client armed was cleared.
    const ours = timers.ours();
    expect(ours.length).toBeGreaterThan(1);
    const cleared = timers.cleared();
    for (const handle of ours) expect(cleared).toContain(handle);

    // The caller's signal still stops a stalled upload at once.
    const patient = client(settings(fake.endpoint), { stallMs: 60_000, requestMs: 60_000 }).s3;
    const stop = new AbortController();
    const again = Date.now();
    const pending = rejection(
      patient.putFile("p/assets/objects/big", path, {
        size: bytes.byteLength,
        sha256,
        signal: stop.signal,
      }),
    );
    setTimeout(() => {
      stop.abort();
    }, 100);
    s3Error(await pending, "aborted");
    expect(Date.now() - again).toBeLessThan(2_000);
  });

  it("lets a slow upload that keeps moving take longer than the request time", async () => {
    const chunk = 64 * 1024;
    const size = 10 * chunk;
    const path = join(tempDir(), "slow.bin");
    writeFileSync(path, randomBytes(size));
    const { taken, fetch } = slowFetch(40);
    const { s3 } = client(settings("https://s3.example.test"), {
      fetch,
      requestMs: 100,
      stallMs: 1_000,
    });
    const started = Date.now();
    await s3.putFile("p/slow.bin", path, { size });
    expect(Date.now() - started).toBeGreaterThan(300);
    expect(taken.bytes).toBe(size);
    expect(taken.reads).toBeGreaterThanOrEqual(10);
  });

  it("bounds the wait for the answer by the request time once the whole body is taken", async () => {
    const path = join(tempDir(), "f.bin");
    writeFileSync(path, randomBytes(200 * 1024));
    const { taken, fetch } = slowFetch(0, true);
    const { s3 } = client(settings("https://s3.example.test"), {
      fetch,
      requestMs: 150,
      stallMs: 60_000,
    });
    const started = Date.now();
    const error = s3Error(
      await rejection(s3.putFile("p/f.bin", path, { size: 200 * 1024 })),
      "timeout",
    );
    expect(error.message).toContain("did not answer within 150 ms");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(taken.bytes).toBe(200 * 1024);
  });

  it("keeps the request time for a body that is not a file", async () => {
    // A small PUT carries its bytes, not a stream: the stall time does not apply to it.
    const { s3 } = client(settings("https://s3.example.test"), {
      fetch: slowFetch(0, true).fetch,
      requestMs: 100,
      stallMs: 60_000,
    });
    const started = Date.now();
    const error = s3Error(await rejection(s3.putBytes("p/x", Buffer.from("x"))), "timeout");
    expect(error.message).toContain("did not answer within 100 ms");
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
