/**
 * Unit tests for `@cs/image-provider/entry`: validation, JSON `/images/generations` (`b64_json` & multi-image),
 * multipart `/images/edits` (single `image` / multi `image[]` / `mask`), cross-origin signed-URL downloads (stripping
 * `Authorization` off-origin), SSRF protections, redirect blocking, secret scrubbing on 401/500, HTML/spoofed MIME
 * rejection, size limits, and abort handling.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestRejected } from "@cs/catalog";
import { makeImagePng } from "@cs/catalog/testing/fake-provider";
import type { ImageRunEvent, RunOptions } from "@cs/catalog/types";
import type { AssetId } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it, onTestFinished } from "vitest";
import { parseImageConfig } from "./config.ts";
import { imageEntry, sniffImageFormat, validateImageDraft } from "./entry.ts";
import { isDisallowedIpAddress } from "./ssrf.ts";

const SECRET = "sk-img-secret/99+value";
const PNG_ONE = makeImagePng([20, 80, 220]);
const PNG_TWO = makeImagePng([220, 40, 90]);
const JPEG_MAGIC = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

const EMPTY_ASSETS: RunOptions["assets"] = {
  get() {
    throw new Error("Unexpected asset lookup.");
  },
  read() {
    throw new Error("Unexpected asset read.");
  },
};

function urlOf(input: string | URL | Request): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cs-img-entry-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeParsed(baseURL = "https://api.example/v1", supportsEdit = true) {
  const res = parseImageConfig({
    baseURL,
    model: "gpt-image-1",
    models: "gpt-image-1:GPT Image, flux-pro:Flux Pro",
    apiKeyEnv: "CS_IMAGE_KEY",
    supportsEdit,
  });
  if ("problem" in res) throw new Error(res.problem);
  return res.parsed;
}

async function collect(iterable: AsyncIterable<ImageRunEvent>): Promise<ImageRunEvent[]> {
  const out: ImageRunEvent[] = [];
  for await (const event of iterable) out.push(event);
  return out;
}

function fakeAssets(
  items: Record<string, { mime: string; name: string; bytes: Uint8Array }>,
): RunOptions["assets"] {
  return {
    get(id) {
      const item = items[String(id)];
      if (item === undefined) throw new Error("Missing asset.");
      return { mime: item.mime, name: item.name, size_bytes: item.bytes.byteLength };
    },
    read(id) {
      const item = items[String(id)];
      if (item === undefined) throw new Error("Missing asset.");
      return item.bytes;
    },
    path() {
      return null;
    },
  };
}

describe("validateImageDraft & sniffImageFormat", () => {
  it("enforces model, size, format, background+jpeg, count, and edit rules", () => {
    const parsed = makeParsed();
    expect(validateImageDraft({ prompt: "  " }, parsed).join(" ")).toContain("`prompt`");
    expect(validateImageDraft({ prompt: "ok", model: "unknown" }, parsed).join(" ")).toContain(
      "Unknown model",
    );
    expect(validateImageDraft({ prompt: "ok", size: "32x32" }, parsed).join(" ")).toContain(
      "`size`",
    );
    expect(
      validateImageDraft(
        { prompt: "ok", background: "transparent", outputFormat: "jpeg" },
        parsed,
      ).join(" "),
    ).toContain("Transparent background requires png or webp");
    expect(validateImageDraft({ prompt: "ok", hasMask: true }, parsed).join(" ")).toContain(
      "requires at least one source image",
    );
    expect(validateImageDraft({ prompt: "ok", count: 5 }, parsed).join(" ")).toContain("`count`");
    expect(
      validateImageDraft(
        { prompt: "ok", inputImageCount: 1 },
        makeParsed("https://api.example/v1", false),
      ).join(" "),
    ).toContain("does not support image editing");
    expect(
      validateImageDraft(
        {
          prompt: "Sunny beach",
          model: "flux-pro",
          size: "1024x1024",
          quality: "high",
          background: "transparent",
          outputFormat: "png",
          count: 2,
          inputImageCount: 1,
          hasMask: true,
        },
        parsed,
      ),
    ).toEqual([]);
  });

  it("rejects HTML/JSON and requires PNG/JPEG/WebP magic bytes", () => {
    expect(sniffImageFormat(PNG_ONE, "image/png")).toEqual({ mime: "image/png", ext: "png" });
    expect(sniffImageFormat(JPEG_MAGIC, "image/jpeg")).toEqual({
      mime: "image/jpeg",
      ext: "jpeg",
    });
    expect(sniffImageFormat(Buffer.from("<html>oops</html>"), "text/html")).toBeNull();
    expect(sniffImageFormat(Buffer.from('{"ok":true}'), "image/png")).toBeNull();
    expect(sniffImageFormat(PNG_ONE, "text/html")).toBeNull();
  });
});

describe("imageEntry", () => {
  it("generates multiple b64_json images via POST /images/generations and writes files in dir", async () => {
    let seenMethod = "";
    let seenUrl = "";
    let seenAuth: string | undefined;
    let seenBody: unknown;
    const entry = imageEntry({
      parsed: makeParsed(),
      apiKey: () => Promise.resolve(SECRET),
      fetch: (input, init) => {
        seenUrl = urlOf(input);
        seenMethod = init?.method ?? "";
        const headers = new Headers(init?.headers);
        seenAuth = headers.get("authorization") ?? undefined;
        seenBody = typeof init?.body === "string" ? JSON.parse(init.body) : null;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: [
                {
                  b64_json: Buffer.from(PNG_ONE).toString("base64"),
                  revised_prompt: "Cinematographic neon alley",
                },
                {
                  b64_json: Buffer.from(PNG_TWO).toString("base64"),
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      },
    });

    const dir = makeDir();
    const events = await collect(
      entry.run(
        {
          prompt: "Neon alley",
          model: "flux-pro",
          size: "1024x1536",
          quality: "high",
          background: "opaque",
          outputFormat: "png",
          count: 2,
        },
        { dir, assets: EMPTY_ASSETS },
      ),
    );

    expect(seenMethod).toBe("POST");
    expect(seenUrl).toBe("https://api.example/v1/images/generations");
    expect(seenAuth).toBe(`Bearer ${SECRET}`);
    expect(seenBody).toEqual({
      model: "flux-pro",
      prompt: "Neon alley",
      n: 2,
      size: "1024x1536",
      quality: "high",
      background: "opaque",
      output_format: "png",
    });

    const outputs = events.filter((event) => event.kind === "output");
    expect(outputs).toHaveLength(2);
    expect(events[0]).toEqual({ kind: "queued", run: "image-1" });
    expect(events.at(-1)).toEqual({ kind: "done" });
    const [out0, out1] = outputs;
    if (out0 === undefined || out1 === undefined) throw new Error("Expected two outputs.");
    expect(out0.revisedPrompt).toBe("Cinematographic neon alley");
    expect(out0.mime).toBe("image/png");
    expect(readFileSync(out0.path)).toEqual(Buffer.from(PNG_ONE));
    expect(readFileSync(out1.path)).toEqual(Buffer.from(PNG_TWO));
  });

  it("posts multipart FormData to /images/edits for single and multi-image edits with mask", async () => {
    const capturedForms: Array<{
      url: string;
      keys: string[];
      fieldSizes: Record<string, number[]>;
    }> = [];
    const entry = imageEntry({
      parsed: makeParsed(),
      apiKey: () => Promise.resolve(SECRET),
      fetch: async (input, init) => {
        const body = init?.body;
        if (!(body instanceof FormData)) throw new Error("Expected FormData body.");
        const keys: string[] = [];
        const fieldSizes: Record<string, number[]> = {};
        for (const [name, value] of body.entries()) {
          keys.push(name);
          if (typeof value !== "string") {
            const list = fieldSizes[name] ?? [];
            list.push(value.size);
            fieldSizes[name] = list;
          }
        }
        capturedForms.push({ url: urlOf(input), keys, fieldSizes });
        return new Response(
          JSON.stringify({ data: [{ b64_json: Buffer.from(PNG_ONE).toString("base64") }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    const imgA = brandString<AssetId>("a".repeat(64));
    const imgB = brandString<AssetId>("b".repeat(64));
    const maskId = brandString<AssetId>("c".repeat(64));
    const assets = fakeAssets({
      [imgA]: { mime: "image/png", name: "a.png", bytes: PNG_ONE },
      [imgB]: { mime: "image/png", name: "b.png", bytes: PNG_TWO },
      [maskId]: { mime: "image/png", name: "mask.png", bytes: PNG_ONE },
    });
    const dir = makeDir();

    await collect(entry.run({ prompt: "Edit one", images: [imgA], mask: maskId }, { dir, assets }));
    expect(capturedForms[0]?.url).toBe("https://api.example/v1/images/edits");
    expect(capturedForms[0]?.keys).toContain("image");
    expect(capturedForms[0]?.keys).not.toContain("image[]");
    expect(capturedForms[0]?.fieldSizes).toEqual({
      image: [PNG_ONE.byteLength],
      mask: [PNG_ONE.byteLength],
    });

    await collect(
      entry.run({ prompt: "Edit two", images: [imgA, imgB], mask: maskId }, { dir, assets }),
    );
    expect(capturedForms[1]?.fieldSizes).toEqual({
      "image[]": [PNG_ONE.byteLength, PNG_TWO.byteLength],
      mask: [PNG_ONE.byteLength],
    });

    // Rejects non-PNG mask or audio image with RequestRejected before calling server.
    const badAssets = fakeAssets({
      [imgA]: { mime: "image/jpeg", name: "a.jpg", bytes: JPEG_MAGIC },
      [maskId]: { mime: "image/jpeg", name: "mask.jpg", bytes: JPEG_MAGIC },
    });
    await expect(
      collect(
        entry.run({ prompt: "Bad mask", images: [imgA], mask: maskId }, { dir, assets: badAssets }),
      ),
    ).rejects.toBeInstanceOf(RequestRejected);
  });

  it("downloads cross-origin signed URL outputs across redirect without leaking Authorization off-origin", async () => {
    const apiAuth: Array<string | undefined> = [];
    const storageAuth: Array<string | undefined> = [];

    const storageServer = createServer((req, res) => {
      storageAuth.push(req.headers.authorization);
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from(PNG_TWO));
    });
    await new Promise<void>((resolve) => storageServer.listen(0, "127.0.0.1", () => resolve()));
    onTestFinished(() => new Promise<void>((resolve) => storageServer.close(() => resolve())));
    const storageAddr = storageServer.address();
    if (storageAddr === null || typeof storageAddr === "string")
      throw new Error("No storage port.");
    const storagePort: AddressInfo["port"] = storageAddr.port;
    const signedStorageUrl = `http://127.0.0.1:${String(storagePort)}/bucket/out.png?sig=${encodeURIComponent(SECRET)}`;

    const apiServer = createServer((req, res) => {
      apiAuth.push(req.headers.authorization);
      if (req.url === "/v1/images/generations" && req.method === "POST") {
        const apiAddr = apiServer.address();
        if (apiAddr === null || typeof apiAddr === "string") throw new Error("No API port.");
        const base = `http://127.0.0.1:${String(apiAddr.port)}`;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ url: `${base}/download/first` }] }));
        return;
      }
      if (req.url === "/download/first") {
        res.writeHead(302, { location: signedStorageUrl });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => apiServer.listen(0, "127.0.0.1", () => resolve()));
    onTestFinished(() => new Promise<void>((resolve) => apiServer.close(() => resolve())));
    const apiAddr = apiServer.address();
    if (apiAddr === null || typeof apiAddr === "string") throw new Error("No API port.");
    const apiPort = apiAddr.port;

    const entry = imageEntry({
      parsed: makeParsed(`http://127.0.0.1:${String(apiPort)}/v1`),
      fetch: globalThis.fetch,
      apiKey: () => Promise.resolve(SECRET),
    });

    const dir = makeDir();
    const events = await collect(entry.run({ prompt: "URL image" }, { dir, assets: EMPTY_ASSETS }));
    const outputs = events.filter((e) => e.kind === "output");
    expect(outputs).toHaveLength(1);
    const [out0] = outputs;
    if (out0 === undefined) throw new Error("Expected one output.");
    expect(readFileSync(out0.path)).toEqual(Buffer.from(PNG_TWO));
    // API origin received Bearer SECRET for submission + same-origin hop; off-origin storage received NO Authorization!
    expect(apiAuth).toEqual([`Bearer ${SECRET}`, `Bearer ${SECRET}`]);
    expect(storageAuth).toEqual([undefined]);
  });

  it("blocks SSRF download URLs including DNS-resolved loopback/link-local/private and IPv6-mapped addresses", async () => {
    expect(isDisallowedIpAddress("::1", { allowLoopback: false, allowPrivate: false })).toBe(true);
    expect(
      isDisallowedIpAddress("::ffff:7f00:1", { allowLoopback: false, allowPrivate: false }),
    ).toBe(true);
    expect(
      isDisallowedIpAddress("::ffff:a9fe:a9fe", { allowLoopback: true, allowPrivate: true }),
    ).toBe(true);
    expect(
      isDisallowedIpAddress("64:ff9b::169.254.169.254", {
        allowLoopback: true,
        allowPrivate: true,
      }),
    ).toBe(true);
    expect(
      isDisallowedIpAddress("10.20.30.40", { allowLoopback: false, allowPrivate: false }),
    ).toBe(true);
    expect(isDisallowedIpAddress("fc00::1", { allowLoopback: false, allowPrivate: false })).toBe(
      true,
    );
    expect(
      isDisallowedIpAddress("93.184.216.34", { allowLoopback: false, allowPrivate: false }),
    ).toBe(false);

    // Live local server verifies DNS-resolved loopback (real OS `localhost` + mock `ip6-localhost` -> `::1`) never connects.
    let hits = 0;
    const localServer = createServer((_req, res) => {
      hits += 1;
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from(PNG_ONE));
    });
    await new Promise<void>((resolve) => localServer.listen(0, "127.0.0.1", () => resolve()));
    onTestFinished(() => new Promise<void>((resolve) => localServer.close(() => resolve())));
    const localAddr = localServer.address();
    if (localAddr === null || typeof localAddr === "string") throw new Error("No local port.");
    const localPort = localAddr.port;

    for (const badUrl of [
      `http://127.0.0.1:${String(localPort)}/secret.png`,
      `http://localhost:${String(localPort)}/secret.png`,
      "http://[::ffff:7f00:1]:9999/secret.png",
      "http://169.254.169.254/latest/meta-data",
    ]) {
      const entry = imageEntry({
        parsed: makeParsed("https://api.example/v1"),
        apiKey: () => Promise.resolve(SECRET),
        fetch: (input) => {
          if (urlOf(input) === "https://api.example/v1/images/generations") {
            return Promise.resolve(
              new Response(JSON.stringify({ data: [{ url: badUrl }] }), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
          }
          hits += 1;
          return Promise.resolve(new Response(PNG_ONE, { status: 200 }));
        },
      });
      await expect(
        collect(entry.run({ prompt: "ssrf" }, { dir: makeDir(), assets: EMPTY_ASSETS })),
      ).rejects.toThrow("restricted output URL address");
    }

    // Hostname like `ip6-localhost` resolving to `[public, ::1]` or `::1` via DNS is blocked before dialing.
    const dnsMapped = imageEntry({
      parsed: makeParsed("https://api.example/v1"),
      apiKey: () => Promise.resolve(SECRET),
      lookup: (hostname) => {
        if (hostname === "ip6-localhost") {
          return Promise.resolve([{ address: "::1", family: 6 }]);
        }
        if (hostname === "redirect-hop.example") {
          return Promise.resolve([{ address: "93.184.216.34", family: 4 }]);
        }
        return Promise.resolve([
          { address: "93.184.216.34", family: 4 },
          { address: "127.0.0.1", family: 4 },
        ]);
      },
      fetch: (input) => {
        const url = urlOf(input);
        if (url === "https://api.example/v1/images/generations") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                data: [{ url: `http://ip6-localhost:${String(localPort)}/p.png` }],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        hits += 1;
        return Promise.resolve(new Response(PNG_ONE, { status: 200 }));
      },
    });
    await expect(
      collect(dnsMapped.run({ prompt: "ip6" }, { dir: makeDir(), assets: EMPTY_ASSETS })),
    ).rejects.toThrow("restricted output URL address");

    // Redirect hop to a hostname resolving to `::1` is also blocked before dialing hop 2.
    let hop2Called = false;
    const redirectSsrf = imageEntry({
      parsed: makeParsed("https://api.example/v1"),
      apiKey: () => Promise.resolve(SECRET),
      lookup: (hostname) =>
        Promise.resolve(
          hostname === "redirect-hop.example"
            ? [{ address: "93.184.216.34", family: 4 }]
            : [{ address: "::1", family: 6 }],
        ),
      fetch: (input) => {
        const url = urlOf(input);
        if (url === "https://api.example/v1/images/generations") {
          return Promise.resolve(
            new Response(
              JSON.stringify({ data: [{ url: "https://redirect-hop.example/start" }] }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            ),
          );
        }
        if (url === "https://redirect-hop.example/start") {
          return Promise.resolve(
            new Response(null, {
              status: 302,
              headers: { location: "http://ip6-localhost:8080/private" },
            }),
          );
        }
        hop2Called = true;
        return Promise.resolve(new Response(PNG_ONE, { status: 200 }));
      },
    });
    await expect(
      collect(redirectSsrf.run({ prompt: "redir-ssrf" }, { dir: makeDir(), assets: EMPTY_ASSETS })),
    ).rejects.toThrow("restricted output URL address");
    expect(hop2Called).toBe(false);
    expect(hits).toBe(0);
  });

  it("pins download connections to validated resolved addresses without a second DNS lookup", async () => {
    let seenHost = "";
    const storageServer = createServer((req, res) => {
      seenHost = req.headers.host ?? "";
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from(PNG_ONE));
    });
    await new Promise<void>((resolve) => storageServer.listen(0, "127.0.0.1", () => resolve()));
    onTestFinished(() => new Promise<void>((resolve) => storageServer.close(() => resolve())));
    const storageAddr = storageServer.address();
    if (storageAddr === null || typeof storageAddr === "string")
      throw new Error("No storage port.");
    const storagePort = storageAddr.port;

    const apiServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: [{ url: `http://pinned-only.invalid:${String(storagePort)}/out.png` }],
        }),
      );
    });
    await new Promise<void>((resolve) => apiServer.listen(0, "127.0.0.1", () => resolve()));
    onTestFinished(() => new Promise<void>((resolve) => apiServer.close(() => resolve())));
    const apiAddr = apiServer.address();
    if (apiAddr === null || typeof apiAddr === "string") throw new Error("No API port.");

    let lookupCount = 0;
    const entry = imageEntry({
      parsed: makeParsed(`http://127.0.0.1:${String(apiAddr.port)}/v1`),
      fetch: globalThis.fetch,
      apiKey: () => Promise.resolve(SECRET),
      lookup(hostname) {
        lookupCount += 1;
        if (hostname !== "pinned-only.invalid" || lookupCount > 1) {
          return Promise.reject(
            new Error(`Unexpected DNS lookup #${String(lookupCount)}: ${hostname}`),
          );
        }
        return Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
      },
    });

    const events = await collect(
      entry.run({ prompt: "pinned" }, { dir: makeDir(), assets: EMPTY_ASSETS }),
    );
    const out = events.find((e) => e.kind === "output");
    if (out === undefined) throw new Error("Expected output.");
    expect(readFileSync(out.path)).toEqual(Buffer.from(PNG_ONE));
    expect(lookupCount).toBe(1);
    expect(seenHost).toBe(`pinned-only.invalid:${String(storagePort)}`);
  });

  it("rejects redirects, scrubs secrets on 401/500/signed-url failures, maps 400 to RequestRejected, and handles aborts", async () => {
    const dir = makeDir();
    // 1. 302 on submit
    const redir = imageEntry({
      parsed: makeParsed(),
      apiKey: () => Promise.resolve(SECRET),
      fetch: () =>
        Promise.resolve(
          new Response(null, { status: 302, headers: { location: "https://evil.local" } }),
        ),
    });
    await expect(
      collect(redir.run({ prompt: "hi" }, { dir, assets: EMPTY_ASSETS })),
    ).rejects.toThrow(/redirect/i);

    // 2. 401 never quotes response body
    const authErr = imageEntry({
      parsed: makeParsed(),
      apiKey: () => Promise.resolve(SECRET),
      fetch: () => Promise.resolve(new Response(`invalid key ${SECRET} in body`, { status: 401 })),
    });
    const e401 = await collect(authErr.run({ prompt: "hi" }, { dir, assets: EMPTY_ASSETS })).catch(
      (err: unknown) => err,
    );
    expect(e401).toBeInstanceOf(Error);
    expect(String(e401)).not.toContain(SECRET);
    expect(String(e401)).not.toContain("in body");

    // 3. 500 scrubs raw, JSON-escaped (\/), and upper/lower URL-encoded key + signed query params
    const escaped = SECRET.replaceAll("/", "\\/");
    const encoded = encodeURIComponent(SECRET).toLowerCase();
    const err500 = imageEntry({
      parsed: makeParsed(),
      apiKey: () => Promise.resolve(SECRET),
      fetch: () =>
        Promise.resolve(
          new Response(
            `fail raw=${SECRET} esc=${escaped} pct=${encoded} url=https://cdn.example/f.png?sig=${SECRET}`,
            { status: 500 },
          ),
        ),
    });
    const e500 = await collect(err500.run({ prompt: "hi" }, { dir, assets: EMPTY_ASSETS })).catch(
      (err: unknown) => err,
    );
    const msg500 = String(e500);
    expect(msg500).toContain("[redacted]");
    expect(msg500).not.toContain(SECRET);
    expect(msg500).not.toContain(escaped);
    expect(msg500).not.toContain(encoded);
    expect(msg500).not.toContain("sig=");

    // 4. 400 -> RequestRejected
    const badReq = imageEntry({
      parsed: makeParsed(),
      apiKey: () => Promise.resolve(SECRET),
      fetch: () => Promise.resolve(new Response(`bad prompt ${SECRET}`, { status: 400 })),
    });
    const e400 = await collect(badReq.run({ prompt: "hi" }, { dir, assets: EMPTY_ASSETS })).catch(
      (err: unknown) => err,
    );
    expect(e400).toBeInstanceOf(RequestRejected);
    expect(e400 instanceof RequestRejected ? e400.problems.join(" ") : "").not.toContain(SECRET);

    // 5. Aborted signal stops before fetch
    const ctrl = new AbortController();
    ctrl.abort(new Error("user stopped"));
    let called = false;
    const abortable = imageEntry({
      parsed: makeParsed(),
      apiKey: () => Promise.resolve(SECRET),
      fetch: () => {
        called = true;
        return Promise.resolve(new Response());
      },
    });
    await expect(
      collect(abortable.run({ prompt: "hi" }, { dir, assets: EMPTY_ASSETS, signal: ctrl.signal })),
    ).rejects.toThrow("user stopped");
    expect(called).toBe(false);
  });
});
