/**
 * Unit tests for the `@cs/image-provider` Cordis plugin and config parsers: disabled when unconfigured, warning and
 * skip on invalid configuration, `models` parsing, dynamic credential lookup, and clean disposal.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import CsCatalog from "@cs/catalog";
import { makeImagePng } from "@cs/catalog/testing/fake-provider";
import type { RunOptions } from "@cs/catalog/types";
import { Context } from "@deepseek-ai/cordis";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { describe, expect, it, onTestFinished } from "vitest";
import * as imageProvider from "./index.ts";
import { parseBaseURL, parseModel, parseModels } from "./index.ts";

const EMPTY_ASSETS: RunOptions["assets"] = {
  get() {
    throw new Error("Unexpected asset lookup.");
  },
  read() {
    throw new Error("Unexpected asset read.");
  },
};

async function drain(iterable: AsyncIterable<unknown>): Promise<number> {
  let count = 0;
  for await (const item of iterable) {
    if (item !== undefined) count += 1;
  }
  return count;
}

function defined<T>(value: T | undefined, label = "value"): T {
  if (value === undefined) throw new Error(`Expected ${label} to be defined.`);
  return value;
}

function fakeCredentials(
  resolve: (ref: string) => Promise<{ value: string } | undefined>,
): Context["credentials"] {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- intentional partial service double for unit test.
  return { resolve } as unknown as Context["credentials"];
}

async function mount(config: imageProvider.Config, storedKey?: string) {
  const ctx = new Context();
  let currentKey = storedKey;
  if (storedKey !== undefined) {
    ctx.provide(
      "credentials",
      fakeCredentials((ref) =>
        Promise.resolve(
          ref === credentialRef("CS_IMAGE_TEST_KEY") && currentKey !== undefined
            ? { value: currentKey }
            : undefined,
        ),
      ),
    );
  }
  onTestFinished(async () => {
    await ctx.fiber.dispose();
  });
  await ctx.plugin(CsCatalog, { factsTimeoutMs: 1000 }).await();
  const pluginFiber = ctx.plugin(imageProvider, config);
  await pluginFiber.await();
  return {
    ctx,
    pluginFiber,
    setKey(next: string) {
      currentKey = next;
    },
  };
}

describe("image-provider config parsers", () => {
  it("parses models with optional labels, prepends default model if missing, and rejects invalid URLs", () => {
    expect(parseModels("gpt-image-1", undefined)).toEqual({
      models: [{ id: "gpt-image-1", label: "gpt-image-1" }],
    });
    expect(
      parseModels("gpt-image-1", "flux-pro:Flux Pro, gpt-image-1:GPT Image, flux-pro"),
    ).toEqual({
      models: [
        { id: "flux-pro", label: "Flux Pro" },
        { id: "gpt-image-1", label: "GPT Image" },
      ],
    });
    expect("problem" in parseModels("gpt-image-1", "bad\nmodel")).toBe(true);
    expect("problem" in parseModel("")).toBe(true);
    expect("problem" in parseBaseURL("ftp://images.example/v1")).toBe(true);
    const bad = parseBaseURL("https://user:pass@images.example/v1?secret=1");
    expect("problem" in bad).toBe(true);
    if ("problem" in bad) expect(bad.problem).not.toContain("pass");
  });
});

describe("cs-image-provider plugin", () => {
  it("registers nothing when image is unconfigured or invalid", async () => {
    const empty = await mount({});
    expect(empty.ctx.csCatalog.list({ primitive: "image" })).toEqual([]);

    const bad = await mount({
      image: { baseURL: "https://user:secret@images.local/v1", model: "gpt-image-1" },
    });
    expect(bad.ctx.csCatalog.list({ primitive: "image" })).toEqual([]);
  });

  it("registers an image catalog entry, resolves fresh credentials per call, and removes on dispose", async () => {
    const seenAuth: Array<string | undefined> = [];
    const png = makeImagePng([10, 200, 150]);
    const server = createServer((req, res) => {
      seenAuth.push(req.headers.authorization);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ b64_json: Buffer.from(png).toString("base64") }] }));
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    onTestFinished(
      () =>
        new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        }),
    );
    const addr = server.address();
    if (addr === null || typeof addr === "string") throw new Error("unexpected address");
    const { port }: AddressInfo = addr;

    const f = await mount(
      {
        image: {
          baseURL: `http://127.0.0.1:${String(port)}/v1`,
          model: "gpt-image-1",
          apiKeyEnv: "CS_IMAGE_TEST_KEY",
          models: "gpt-image-1:GPT Image 1, sdxl:SDXL",
          supportsEdit: true,
        },
      },
      "first-secret",
    );

    const entry = defined(
      f.ctx.csCatalog.get({
        primitive: "image",
        provider: "image-api",
        target: "default",
      }),
      "registered image entry",
    );
    expect(await entry.facts()).toMatchObject({
      label: "Image API (gpt-image-1)",
      defaultModel: "gpt-image-1",
      models: [
        { id: "gpt-image-1", label: "GPT Image 1" },
        { id: "sdxl", label: "SDXL" },
      ],
      supportsEdit: true,
    });

    const dir = mkdtempSync(join(tmpdir(), "cs-img-idx-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

    await drain(entry.run({ prompt: "One" }, { dir, assets: EMPTY_ASSETS }));
    f.setKey("rotated-secret");
    await drain(entry.run({ prompt: "Two" }, { dir, assets: EMPTY_ASSETS }));
    expect(seenAuth).toEqual(["Bearer first-secret", "Bearer rotated-secret"]);

    await f.pluginFiber.dispose();
    expect(f.ctx.csCatalog.list()).toEqual([]);
  });
});
