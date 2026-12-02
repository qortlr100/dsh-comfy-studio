/**
 * Unit tests for the `@cs/tts-provider` Cordis plugin and config parser: disabled when unconfigured, warning and
 * skip on invalid configuration, `voices` parsing, dynamic credential lookup, and clean disposal.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import CsCatalog from "@cs/catalog";
import { makeSpeechWav } from "@cs/catalog/testing/fake-provider";
import type { RunOptions } from "@cs/catalog/types";
import { Context } from "@deepseek-ai/cordis";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { describe, expect, it, onTestFinished } from "vitest";
import * as ttsProvider from "./index.ts";
import { parseBaseURL, parseModel, parseVoices } from "./index.ts";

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

async function mount(config: ttsProvider.Config, storedKey?: string) {
  const ctx = new Context();
  let currentKey = storedKey;
  if (storedKey !== undefined) {
    ctx.provide(
      "credentials",
      fakeCredentials((ref) =>
        Promise.resolve(
          ref === credentialRef("CS_TTS_TEST_KEY") && currentKey !== undefined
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
  const pluginFiber = ctx.plugin(ttsProvider, config);
  await pluginFiber.await();
  return {
    ctx,
    pluginFiber,
    setKey(next: string) {
      currentKey = next;
    },
  };
}

describe("config parsers", () => {
  it("parses voices with optional labels and deduplicates IDs", () => {
    expect(parseVoices(undefined)).toEqual({ voices: [] });
    expect(parseVoices("   ")).toEqual({ voices: [] });
    expect(parseVoices("alloy, nova:Nova Calm, alloy, echo:Echo:Warm")).toEqual({
      voices: [
        { id: "alloy", label: "alloy" },
        { id: "nova", label: "Nova Calm" },
        { id: "echo", label: "Echo:Warm" },
      ],
    });
    expect("problem" in parseVoices("bad\nvoice")).toBe(true);
    expect("problem" in parseModel("")).toBe(true);
    expect("problem" in parseBaseURL("ftp://tts.example/v1")).toBe(true);
    const bad = parseBaseURL("https://user:pass@tts.example/v1?secret=1");
    expect("problem" in bad).toBe(true);
    if ("problem" in bad) expect(bad.problem).not.toContain("pass");
  });
});

describe("cs-tts-provider plugin", () => {
  it("registers nothing when tts is unconfigured", async () => {
    const { ctx } = await mount({});
    expect(ctx.csCatalog.list({ primitive: "speech" })).toEqual([]);
  });

  it("logs and registers nothing when baseURL or model is invalid", async () => {
    const { ctx } = await mount({
      tts: { baseURL: "https://user:secret@tts.local/v1", model: "tts-1" },
    });
    expect(ctx.csCatalog.list({ primitive: "speech" })).toEqual([]);
  });

  it("registers a speech catalog entry, resolves fresh credentials per call, and removes on dispose", async () => {
    const seenAuth: Array<string | undefined> = [];
    const server = createServer((req, res) => {
      seenAuth.push(req.headers.authorization);
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.end(Buffer.from(makeSpeechWav(100)));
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

    const f = await mount(
      {
        tts: {
          baseURL: `http://127.0.0.1:${String(addr.port)}/v1`,
          model: "kokoro-tts",
          apiKeyEnv: "CS_TTS_TEST_KEY",
          voices: "af_heart:Heart",
        },
      },
      "first-secret",
    );

    const entry = defined(
      f.ctx.csCatalog.get({
        primitive: "speech",
        provider: "tts",
        target: "default",
      }),
      "registered speech entry",
    );
    expect(await entry.facts()).toMatchObject({
      label: "TTS (kokoro-tts)",
      model: "kokoro-tts",
      voices: [{ id: "af_heart", label: "Heart" }],
    });

    const dir = mkdtempSync(join(tmpdir(), "cs-tts-idx-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

    await drain(entry.run({ text: "One", voice: "af_heart" }, { dir, assets: EMPTY_ASSETS }));
    f.setKey("rotated-secret");
    await drain(entry.run({ text: "Two", voice: "af_heart" }, { dir, assets: EMPTY_ASSETS }));
    expect(seenAuth).toEqual(["Bearer first-secret", "Bearer rotated-secret"]);

    await f.pluginFiber.dispose();
    expect(f.ctx.csCatalog.list()).toEqual([]);
  });
});
