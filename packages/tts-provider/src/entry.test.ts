/**
 * Unit tests for `@cs/tts-provider/entry`: HTTP `/v1/audio/speech` protocol, facts, validation, secret scrubbing,
 * redirect refusal, HTML/JSON rejection, response byte cap, and abort/early-return handling.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestRejected } from "@cs/catalog";
import { makeSpeechWav } from "@cs/catalog/testing/fake-provider";
import type { RunOptions } from "@cs/catalog/types";
import { describe, expect, it, onTestFinished } from "vitest";
import { parseTtsConfig } from "./config.ts";
import { ttsEntry } from "./entry.ts";
import { readCappedBytes, redact } from "./redact.ts";

const EMPTY_ASSETS: RunOptions["assets"] = {
  get() {
    throw new Error("Unexpected asset lookup.");
  },
  read() {
    throw new Error("Unexpected asset read.");
  },
};

function asError(value: unknown): Error {
  if (!(value instanceof Error)) throw new Error(`Expected Error, got ${String(value)}`);
  return value;
}

function parseJsonObject(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected JSON object.");
  }
  return Object.fromEntries(Object.entries(value));
}

async function drain(iterable: AsyncIterable<unknown>): Promise<number> {
  let count = 0;
  for await (const item of iterable) {
    if (item !== undefined) count += 1;
  }
  return count;
}

function makeScratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cs-tts-entry-"));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

async function startTtsServer(
  handler: (req: IncomingMessage, body: string, res: ServerResponse) => void,
): Promise<{ baseURL: string }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      handler(req, Buffer.concat(chunks).toString("utf8"), res);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  onTestFinished(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Unexpected server address.");
  }
  return { baseURL: `http://127.0.0.1:${String(address.port)}/v1` };
}

function configuredEntry(
  baseURL: string,
  options: {
    model?: string;
    voices?: string;
    apiKeyEnv?: string;
    timeoutMs?: number;
    key?: string | undefined;
    fetch?: typeof globalThis.fetch;
  } = {},
) {
  const checked = parseTtsConfig({
    baseURL,
    model: options.model ?? "tts-1",
    voices: options.voices ?? "alloy:Alloy,nova:Nova",
    apiKeyEnv: options.apiKeyEnv,
    timeoutMs: options.timeoutMs,
  });
  if ("problem" in checked) throw new Error(checked.problem);
  return ttsEntry({
    parsed: checked.parsed,
    fetch: options.fetch ?? globalThis.fetch,
    apiKey: () => Promise.resolve(options.key),
  });
}

describe("ttsEntry", () => {
  it("reports facts without exposing URLs or secrets and validates drafts", async () => {
    const entry = configuredEntry("http://127.0.0.1:49999/v1");
    const facts = await entry.facts();
    expect(facts).toEqual({
      label: "TTS (tts-1)",
      model: "tts-1",
      voices: [
        { id: "alloy", label: "Alloy" },
        { id: "nova", label: "Nova" },
      ],
      formats: ["wav", "mp3", "opus", "aac", "flac"],
      defaultFormat: "wav",
      speedRange: [0.25, 4],
      supportsReferenceAudio: false,
    });
    expect(JSON.stringify(facts)).not.toContain("127.0.0.1");

    expect(await entry.validate({ text: "Hello", voice: "nova" })).toEqual([]);
    expect(await entry.validate({ text: "   ", voice: "nova" })).toEqual([
      "`text` must not be empty.",
    ]);
    expect(await entry.validate({ text: "a".repeat(4097), voice: "nova" })).toEqual([
      expect.stringContaining("4096"),
    ]);
    expect(await entry.validate({ text: "Hi", voice: "unknown" })).toEqual([
      expect.stringContaining("alloy, nova"),
    ]);
    expect(await entry.validate({ text: "Hi", voice: "alloy", speed: 5 })).toEqual([
      expect.stringContaining("0.25 and 4"),
    ]);
    expect(await entry.validate({ text: "Hi", voice: "alloy", hasReferenceAudio: true })).toEqual([
      expect.stringContaining("reference_audio"),
    ]);
  });

  it("validates bad apiKeyEnv syntax without echoing raw secret-like text", async () => {
    const pastedSecret = "sk-live-do-not-leak-me";
    const entry = configuredEntry("http://127.0.0.1:49999/v1", { apiKeyEnv: pastedSecret });
    const problems = await entry.validate({ text: "Hi", voice: "alloy" });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("credential reference");
    expect(problems[0]).not.toContain(pastedSecret);
  });

  it("synthesizes WAV and MP3 audio via POST /v1/audio/speech with Bearer auth", async () => {
    const received: Array<{ url: string | undefined; auth: string | undefined; body: unknown }> =
      [];
    const wavBytes = makeSpeechWav(200);
    const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00]);
    const { baseURL } = await startTtsServer((req, body, res) => {
      received.push({
        url: req.url,
        auth: req.headers.authorization,
        body: JSON.parse(body),
      });
      const parsed = parseJsonObject(body);
      if (parsed["response_format"] === "mp3") {
        res.writeHead(200, { "Content-Type": "audio/mpeg" });
        res.end(Buffer.from(mp3Bytes));
        return;
      }
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.end(Buffer.from(wavBytes));
    });

    const dir = makeScratchDir();
    const entry = configuredEntry(baseURL, { key: "tts-secret-token" });

    const events = [];
    for await (const event of entry.run(
      { text: "Quiet on set.", voice: "nova", speed: 1.25 },
      { dir, assets: EMPTY_ASSETS },
    )) {
      events.push(event);
    }

    expect(received[0]).toEqual({
      url: "/v1/audio/speech",
      auth: "Bearer tts-secret-token",
      body: {
        model: "tts-1",
        input: "Quiet on set.",
        voice: "nova",
        response_format: "wav",
        speed: 1.25,
      },
    });
    expect(events).toEqual([
      { kind: "queued", run: "tts-1" },
      { kind: "output", name: "speech.wav", mime: "audio/wav", path: join(dir, "speech-1.wav") },
      { kind: "done" },
    ]);
    expect(readFileSync(join(dir, "speech-1.wav"))).toEqual(Buffer.from(wavBytes));

    const mp3Dir = makeScratchDir();
    const mp3Events = [];
    for await (const event of entry.run(
      { text: "Action!", voice: "alloy", format: "mp3" },
      { dir: mp3Dir, assets: EMPTY_ASSETS },
    )) {
      mp3Events.push(event);
    }
    expect(mp3Events).toEqual([
      { kind: "queued", run: "tts-2" },
      {
        kind: "output",
        name: "speech.mp3",
        mime: "audio/mpeg",
        path: join(mp3Dir, "speech-1.mp3"),
      },
      { kind: "done" },
    ]);
    expect(readFileSync(join(mp3Dir, "speech-1.mp3"))).toEqual(Buffer.from(mp3Bytes));
  });

  it("maps 400 to RequestRejected, suppresses 401 bodies, and scrubs echoed secrets on 500", async () => {
    const secret = "sk+secret/value=abc";
    let mode: "400" | "401" | "500" = "400";
    const { baseURL } = await startTtsServer((_req, _body, res) => {
      if (mode === "400") {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "bad voice choice" } }));
        return;
      }
      if (mode === "401") {
        res.writeHead(401, { "Content-Type": "text/plain" });
        res.end(`rejected key ${secret}`);
        return;
      }
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(
        `raw=${secret} escaped=${JSON.stringify(secret).slice(1, -1).replaceAll("/", "\\/")} encoded=${encodeURIComponent(secret).toLowerCase()} https://u:p@evil.test/v1?k=1`,
      );
    });
    const entry = configuredEntry(baseURL, { key: secret });
    const dir = makeScratchDir();

    const rejected = await drain(
      entry.run({ text: "Hi", voice: "alloy" }, { dir, assets: EMPTY_ASSETS }),
    ).catch((error: unknown) => error);
    expect(rejected).toBeInstanceOf(RequestRejected);
    expect(rejected instanceof RequestRejected ? rejected.problems[0] : "").toContain(
      "bad voice choice",
    );

    mode = "401";
    const authErr = asError(
      await drain(entry.run({ text: "Hi", voice: "alloy" }, { dir, assets: EMPTY_ASSETS })).catch(
        (error: unknown) => error,
      ),
    );
    expect(authErr.message).toContain("401");
    expect(authErr.message).not.toContain(secret);
    expect(authErr.message).not.toContain("rejected key");

    mode = "500";
    const serverErr = asError(
      await drain(entry.run({ text: "Hi", voice: "alloy" }, { dir, assets: EMPTY_ASSETS })).catch(
        (error: unknown) => error,
      ),
    );
    const msg = serverErr.message;
    expect(msg).not.toContain(secret);
    expect(msg).not.toContain(encodeURIComponent(secret).toLowerCase());
    expect(msg).not.toContain("u:p@");
    expect(msg).not.toContain("?k=1");
    expect(msg).toContain("[redacted]");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses 302 redirects and HTML/JSON 200 responses", async () => {
    let mode: "redirect" | "html" | "empty" = "redirect";
    const { baseURL } = await startTtsServer((_req, _body, res) => {
      if (mode === "redirect") {
        res.writeHead(302, { Location: "http://127.0.0.1:9/steal" });
        res.end();
        return;
      }
      if (mode === "html") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<html>login</html>");
        return;
      }
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.end();
    });
    const entry = configuredEntry(baseURL, { key: "secret-key" });
    const dir = makeScratchDir();

    for (const next of ["redirect", "html", "empty"] as const) {
      mode = next;
      await expect(
        drain(entry.run({ text: "Hi", voice: "alloy" }, { dir, assets: EMPTY_ASSETS })),
      ).rejects.toThrow();
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  it("honors pre-aborted signals without calling fetch, and stops writing when caller exits after queued", async () => {
    let calls = 0;
    const { baseURL } = await startTtsServer((_req, _body, res) => {
      calls += 1;
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.end(Buffer.from(makeSpeechWav(100)));
    });
    const entry = configuredEntry(baseURL);
    const dir = makeScratchDir();

    const preAborted = new AbortController();
    preAborted.abort(new Error("already stopped"));
    await expect(
      drain(
        entry.run(
          { text: "Hi", voice: "alloy" },
          { dir, assets: EMPTY_ASSETS, signal: preAborted.signal },
        ),
      ),
    ).rejects.toThrow("already stopped");
    expect(calls).toBe(0);

    for await (const event of entry.run(
      { text: "Hi", voice: "alloy" },
      { dir, assets: EMPTY_ASSETS },
    )) {
      if (event.kind === "queued") break;
    }
    expect(readdirSync(dir)).toEqual([]);
    expect(existsSync(join(dir, "speech-1.wav"))).toBe(false);
  });

  it("caps streamed response bytes in readCappedBytes and redacts URL/Bearer tokens", async () => {
    const chunked = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        controller.enqueue(new Uint8Array([5, 6, 7, 8]));
        controller.close();
      },
    });
    const capped = await readCappedBytes(new Response(chunked), 6);
    expect(capped.over).toBe(true);
    expect(capped.bytes).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6]));
    expect(redact("Bearer abc https://a:b@h.test/x?tok=1#f", "abc")).toBe(
      "Bearer [redacted] https://h.test/x",
    );
  });
});
