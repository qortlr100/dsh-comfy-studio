import { afterEach, describe, expect, it, vi } from "vitest";
import { ComfyClient, ComfyError, ComfyUnknownJobError, ComfyValidationError } from "./client.ts";
import { standIn } from "./testing/support.ts";

type Call = { url: string; headers: Record<string, string>; body?: string; form?: FormData };

function mockFetch(handler: (url: string) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        headers: { ...standIn<Record<string, string> | undefined>(init?.headers) },
        body: typeof init?.body === "string" ? init.body : undefined,
        form: init?.body instanceof FormData ? init.body : undefined,
      });
      return handler(url);
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

/** One entry of a `GET /queue` list: `[number, prompt_id, prompt, extra_data, outputs]`. */
const queueEntry = (id: string) => [3, id, {}, {}, ["9"]];

const cloudClient = () =>
  new ComfyClient({ kind: "cloud", baseUrl: "https://cloud.comfy.org", apiKey: "k" });

describe("ComfyClient", () => {
  it("talks to a local server at the root, with an optional bearer token", async () => {
    const calls = mockFetch(() => Response.json({ system: { comfyui_version: "0.3.60" } }));
    const stats = await new ComfyClient({
      kind: "local",
      baseUrl: "http://gpu:8188/",
      apiKey: "proxy-token",
    }).systemStats();
    expect(stats.comfyuiVersion).toBe("0.3.60");
    expect(calls[0]!.url).toBe("http://gpu:8188/system_stats");
    expect(calls[0]!.headers.Authorization).toBe("Bearer proxy-token");
  });

  it("uses /api and X-API-Key for Comfy Cloud, also when the URL already ends in /api", async () => {
    const calls = mockFetch(() => Response.json({ prompt_id: "abc", node_errors: {} }));
    const client = new ComfyClient({
      kind: "cloud",
      baseUrl: "https://cloud.comfy.org/api",
      apiKey: "cloud-key",
    });
    expect(await client.queuePrompt({}, "c1")).toBe("abc");
    expect(calls[0]!.url).toBe("https://cloud.comfy.org/api/prompt");
    expect(calls[0]!.headers["X-API-Key"]).toBe("cloud-key");
    expect(calls[0]!.headers.Authorization).toBeUndefined();
  });

  it("sends the Cloud key in extra_data for Partner Nodes, never for local servers", async () => {
    const calls = mockFetch(() => Response.json({ prompt_id: "abc", node_errors: {} }));
    await new ComfyClient({
      kind: "cloud",
      baseUrl: "https://cloud.comfy.org",
      apiKey: "cloud-key",
    }).queuePrompt({}, "c1");
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({
      extra_data: { api_key_comfy_org: "cloud-key" },
    });
    await new ComfyClient({
      kind: "local",
      baseUrl: "http://gpu:8188",
      apiKey: "proxy-token",
    }).queuePrompt({}, "c1");
    expect(JSON.parse(calls[1]!.body!).extra_data).toBeUndefined();
  });

  it("reads Cloud node definitions from the bulk endpoint", async () => {
    const calls = mockFetch(() =>
      Response.json({ KSampler: { input: { required: {} } }, Other: { input: {} } }),
    );
    const info = await new ComfyClient({
      kind: "cloud",
      baseUrl: "https://cloud.comfy.org",
      apiKey: "k",
    }).objectInfo(["KSampler", "Missing"]);
    expect(Object.keys(info)).toEqual(["KSampler"]);
    expect(calls.map((c) => c.url)).toEqual(["https://cloud.comfy.org/api/object_info"]);
  });

  it("adds the account's model library to loader choices under either tag scheme", async () => {
    const calls = mockFetch((url) => {
      if (url.endsWith("/api/object_info"))
        return Response.json({
          CheckpointLoaderSimple: {
            input: { required: { ckpt_name: [["public.safetensors"], {}] } },
          },
          LoraLoader: { input: { required: { lora_name: [["lora-a.safetensors"], {}] } } },
        });
      if (url.endsWith("/api/features")) return new Response("nope", { status: 404 });
      const u = new URL(url);
      if (u.searchParams.get("after") === "c1")
        return Response.json({
          assets: [{ name: "second.safetensors", tags: ["models", "loras/style"] }],
          has_more: false,
        });
      return Response.json({
        assets: [
          {
            name: "0123abcd",
            tags: ["models", "model_type:checkpoints"],
            loader_path: "mine.safetensors",
            user_metadata: { filename: "mine.safetensors" },
          },
          // The loader path wins over a bare filename; legacy records only have `metadata`.
          {
            name: "0123abce",
            tags: ["models", "checkpoints"],
            loader_path: "sub/other.safetensors",
            user_metadata: { filename: "other.safetensors" },
          },
          {
            name: "0123abcf",
            tags: ["models", "checkpoints"],
            user_metadata: null,
            metadata: { filename: "legacy.safetensors" },
          },
          // A typed record without a loader path cannot be loaded: not offered.
          {
            name: "0123abd0",
            tags: ["models", "model_type:checkpoints"],
            loader_path: null,
            user_metadata: { filename: "orphan.safetensors" },
          },
          { name: "untagged.safetensors", tags: ["models"] },
        ],
        has_more: true,
        next_cursor: "c1",
      });
    });
    const info = await new ComfyClient({
      kind: "cloud",
      baseUrl: "https://cloud.comfy.org",
      apiKey: "k",
    }).objectInfo(["CheckpointLoaderSimple", "LoraLoader"]);
    expect(info.CheckpointLoaderSimple!.input!.required!.ckpt_name![0]).toEqual([
      "mine.safetensors",
      "sub/other.safetensors",
      "legacy.safetensors",
      "public.safetensors",
    ]);
    expect(info.LoraLoader!.input!.required!.lora_name![0]).toEqual([
      "second.safetensors",
      "lora-a.safetensors",
    ]);
    // One walk over the account's models, paged by cursor.
    const assetCalls = calls.filter((c) => c.url.includes("/api/assets"));
    expect(assetCalls).toHaveLength(2);
    const q = new URL(assetCalls[0]!.url).searchParams;
    expect(q.get("include_tags")).toBe("models");
    expect(q.get("exclude_tags")).toBe("missing");
    expect(q.get("include_public")).toBe("false");
    expect(new URL(assetCalls[1]!.url).searchParams.get("after")).toBe("c1");
    expect(assetCalls.every((c) => c.headers["X-API-Key"] === "k")).toBe(true);
  });

  it("offers only assets with a loader path when the server declares the model_type scheme", async () => {
    mockFetch((url) => {
      if (url.endsWith("/api/object_info"))
        return Response.json({ VAELoader: { input: { required: { vae_name: [[], {}] } } } });
      if (url.endsWith("/api/features")) return Response.json({ supports_model_type_tags: true });
      return Response.json({
        assets: [
          { name: "a", tags: ["models", "model_type:vae"], loader_path: "ae.safetensors" },
          // Not migrated yet: bare tag, no loader path. The server cannot load it.
          { name: "b", tags: ["models", "vae"], user_metadata: { filename: "old.safetensors" } },
        ],
        has_more: false,
      });
    });
    const info = await new ComfyClient({
      kind: "cloud",
      baseUrl: "https://cloud.comfy.org",
      apiKey: "k",
    }).objectInfo(["VAELoader"]);
    expect(info.VAELoader!.input!.required!.vae_name![0]).toEqual(["ae.safetensors"]);
  });

  it("keeps the node definitions when the model library cannot be read", async () => {
    const calls = mockFetch((url) =>
      url.endsWith("/api/object_info")
        ? Response.json({
            LoraLoader: { input: { required: { lora_name: [["lora-a.safetensors"], {}] } } },
            KSampler: { input: { required: {} } },
          })
        : new Response("disabled", { status: 503 }),
    );
    const cloud = new ComfyClient({
      kind: "cloud",
      baseUrl: "https://cloud.comfy.org",
      apiKey: "k",
    });
    const info = await cloud.objectInfo(["LoraLoader"]);
    expect(info.LoraLoader!.input!.required!.lora_name![0]).toEqual(["lora-a.safetensors"]);
    // A graph without model loaders never touches the library.
    await cloud.objectInfo(["KSampler"]);
    expect(calls.filter((c) => c.url.includes("/api/assets"))).toHaveLength(1);
  });

  it("logs a model library failure by its status only, never in the server's words", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      mockFetch((url) =>
        url.endsWith("/api/object_info")
          ? Response.json({ LoraLoader: { input: { required: { lora_name: [[], {}] } } } })
          : Response.json({ error: "bad key cloud-key-echoed" }, { status: 500 }),
      );
      const cloud = new ComfyClient({
        kind: "cloud",
        baseUrl: "https://cloud.comfy.org",
        apiKey: "cloud-key-echoed",
      });
      await cloud.objectInfo(["LoraLoader"]);
      await cloud.listNodeClasses();
      expect(warn).toHaveBeenCalledTimes(2);
      const logged = warn.mock.calls.flat().map(String).join("\n");
      expect(logged).toContain("(500)");
      expect(logged).not.toContain("cloud-key-echoed");
    } finally {
      warn.mockRestore();
    }
  });

  it("lists every node class from the bulk /object_info, with the Cloud model library merged", async () => {
    const calls = mockFetch(() =>
      Response.json({
        KSampler: { input: { required: {} }, output: ["LATENT"] },
        CheckpointLoaderSimple: {
          input: { required: { ckpt_name: [["public.safetensors"], {}] } },
        },
        junk: 3,
      }),
    );
    const local = await new ComfyClient({
      kind: "local",
      baseUrl: "http://gpu:8188",
      apiKey: null,
    }).listNodeClasses();
    expect(Object.keys(local).toSorted()).toEqual(["CheckpointLoaderSimple", "KSampler"]);
    expect(calls.map((c) => c.url)).toEqual(["http://gpu:8188/object_info"]);

    mockFetch((url) => {
      if (url.endsWith("/api/object_info"))
        return Response.json({
          CheckpointLoaderSimple: {
            input: { required: { ckpt_name: [["public.safetensors"], {}] } },
          },
        });
      if (url.endsWith("/api/features")) return new Response("nope", { status: 404 });
      return Response.json({
        assets: [
          {
            name: "mine",
            tags: ["models", "model_type:checkpoints"],
            loader_path: "mine.safetensors",
          },
        ],
        has_more: false,
      });
    });
    const cloud = await new ComfyClient({
      kind: "cloud",
      baseUrl: "https://cloud.comfy.org",
      apiKey: "k",
    }).listNodeClasses();
    expect(cloud.CheckpointLoaderSimple!.input!.required!.ckpt_name![0]).toEqual([
      "mine.safetensors",
      "public.safetensors",
    ]);
    // Loader classes the server lacks get a minimal definition from the library, as in objectInfo.
    expect(cloud.LoraLoader).toBeUndefined();
  });

  it("follows Cloud job status, then lists outputs from history_v2", async () => {
    mockFetch(() => Response.json({ status: "executing" }));
    expect(await cloudClient().result("j1")).toEqual({ state: "pending" });

    mockFetch(() => Response.json({ status: "error", error_message: "GPU lost" }));
    expect(await cloudClient().result("j1")).toEqual({ state: "failed", error: "GPU lost" });

    mockFetch(() => Response.json({ status: "cancelled" }));
    expect(await cloudClient().result("j1")).toEqual({ state: "interrupted" });

    const calls = mockFetch((url) =>
      url.endsWith("/status")
        ? Response.json({ status: "success" })
        : Response.json({
            history: [
              {
                prompt_id: "j1",
                outputs: {
                  "9": { images: [{ filename: "a.png", subfolder: "", type: "output" }] },
                },
              },
            ],
          }),
    );
    expect(await cloudClient().result("j1")).toEqual({
      state: "succeeded",
      files: [{ nodeId: "9", filename: "a.png", subfolder: "", type: "output" }],
    });
    expect(calls.map((c) => c.url)).toEqual([
      "https://cloud.comfy.org/api/job/j1/status",
      "https://cloud.comfy.org/api/history_v2/j1",
    ]);
  });

  it("follows /view redirects without sending the key to another origin", async () => {
    const calls = mockFetch((url) =>
      url.startsWith("https://cloud.comfy.org")
        ? new Response(null, { status: 302, headers: { location: "https://storage.example/x" } })
        : new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }),
    );
    const client = new ComfyClient({
      kind: "cloud",
      baseUrl: "https://cloud.comfy.org",
      apiKey: "cloud-key",
    });
    const out = await client.view({ filename: "a.png", subfolder: "", type: "output" });
    expect(Array.from(new Uint8Array(await new Response(out.body).arrayBuffer()))).toEqual([
      1, 2, 3,
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain("/api/view?filename=a.png");
    expect(calls[1]!.url).toBe("https://storage.example/x");
    expect(calls[1]!.headers["X-API-Key"]).toBeUndefined();
  });

  it("releases each redirect's body before following it", async () => {
    let cancelled = 0;
    const redirectBody = () =>
      new ReadableStream<Uint8Array>({
        pull(c) {
          c.enqueue(new TextEncoder().encode("moved"));
        },
        cancel() {
          cancelled += 1;
        },
      });
    const calls = mockFetch((url) =>
      url.startsWith("https://cloud.comfy.org/api/view")
        ? new Response(redirectBody(), {
            status: 302,
            headers: { location: "https://cloud.comfy.org/signed/a" },
          })
        : url.startsWith("https://cloud.comfy.org/signed")
          ? new Response(redirectBody(), {
              status: 307,
              headers: { location: "https://storage.example/a" },
            })
          : new Response(new Uint8Array([7]), { headers: { "content-type": "image/png" } }),
    );
    const out = await cloudClient().view({ filename: "a.png", subfolder: "", type: "output" });
    expect(Array.from(new Uint8Array(await new Response(out.body).arrayBuffer()))).toEqual([7]);
    expect(cancelled).toBe(2);
    // The same-origin hop carries the key; the one to storage does not.
    expect(calls.map((c) => c.headers["X-API-Key"])).toEqual(["k", "k", undefined]);
  });

  it("sends every call through the fetch it was given", async () => {
    const urls: string[] = [];
    const fetchImpl = standIn<typeof fetch>(async (input: string | URL) => {
      urls.push(String(input));
      return Response.json({ system: { comfyui_version: "0.3.61" } });
    });
    const global = mockFetch(() => new Response("unused", { status: 500 }));
    const client = new ComfyClient(
      { kind: "local", baseUrl: "http://gpu:8188", apiKey: null },
      fetchImpl,
    );
    expect((await client.systemStats()).comfyuiVersion).toBe("0.3.61");
    expect(urls).toEqual(["http://gpu:8188/system_stats"]);
    expect(global).toHaveLength(0);
  });

  it("does not follow a redirect with the key, but does without one", async () => {
    const redirects: (string | undefined)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: string | URL, init?: RequestInit) => {
        redirects.push(init?.redirect);
        return new Response(null, { status: 307, headers: { location: "https://elsewhere/x" } });
      }),
    );
    const keyed = new ComfyClient({ kind: "cloud", baseUrl: "https://c.example", apiKey: "k1" });
    const err = await keyed.systemStats().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ComfyError);
    expect(err instanceof ComfyError ? err.status : null).toBe(307);
    await expect(keyed.queuePrompt({}, "c1")).rejects.toThrow("리다이렉트");
    // A local server with a key (sent as a bearer token) is refused the same way.
    const local = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: "k2" });
    await expect(local.systemStats()).rejects.toThrow("리다이렉트");
    expect(redirects).toEqual(["manual", "manual", "manual"]);

    // Without a key there is nothing to leak: fetch follows as it always did.
    redirects.length = 0;
    const open = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    await open.systemStats().catch(() => undefined);
    expect(redirects).toEqual([undefined]);
  });

  it("fails the output stream once it exceeds the size cap", async () => {
    // Content-Length is absent, so only the streamed byte count can catch it.
    const big = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 65; i++) c.enqueue(new Uint8Array(8 * 1024 * 1024));
        c.close();
      },
    });
    mockFetch(() => new Response(big));
    const client = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    const out = await client.view({ filename: "v.mp4", subfolder: "", type: "output" });
    await expect(new Response(out.body).arrayBuffer()).rejects.toThrow("너무 큽니다");
  });

  it("turns auth failures and node errors into readable ComfyErrors", async () => {
    mockFetch(() => new Response("nope", { status: 401 }));
    const client = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    await expect(client.systemStats()).rejects.toThrow(/인증/);

    mockFetch(() =>
      Response.json(
        {
          error: { message: "Prompt outputs failed validation" },
          node_errors: {
            "4": { class_type: "Loader", errors: [{ message: "Value not in list" }] },
          },
        },
        { status: 400 },
      ),
    );
    const err = await client.queuePrompt({}, "c1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ComfyError);
    expect(err instanceof ComfyError ? err.message : null).toBe("노드 4 Loader: Value not in list");
  });

  it("reports a prompt queued with node errors as a validation error that names the prompt", async () => {
    // ComfyUI answers 200 when only some output nodes fail validation, and runs the rest.
    mockFetch(() =>
      Response.json({
        prompt_id: "partial-1",
        number: 3,
        node_errors: {
          "9": { class_type: "SaveImage", errors: [{ message: "Required input is missing" }] },
        },
      }),
    );
    const client = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    const err = await client.queuePrompt({}, "c1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ComfyValidationError);
    expect(err instanceof ComfyValidationError ? err.promptId : null).toBe("partial-1");
    expect(err instanceof ComfyError ? err.message : null).toBe(
      "노드 9 SaveImage: Required input is missing",
    );
  });

  it("reports an unreachable server", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") });
      }),
    );
    const client = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    await expect(client.systemStats()).rejects.toThrow("연결할 수 없습니다 (ECONNREFUSED)");
  });

  it("lists recent runs from /history on local servers only", async () => {
    const calls = mockFetch(() =>
      Response.json({
        p1: {
          prompt: [
            7,
            "p1",
            { "9": { class_type: "SaveImage", inputs: { filename_prefix: "x" } } },
            {},
            ["9"],
          ],
          outputs: {},
          status: { status_str: "success", completed: true, messages: [] },
        },
      }),
    );
    const local = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    const runs = await local.listHistory!(25);
    expect(runs.map((r) => r.promptId)).toEqual(["p1"]);
    expect(calls[0]!.url).toBe("http://gpu:8188/history?max_items=25");
    const cloud = new ComfyClient({
      kind: "cloud",
      baseUrl: "https://cloud.comfy.org",
      apiKey: "k",
    });
    expect(cloud.listHistory).toBeUndefined();
  });

  it("lists models and reads safetensors metadata on local servers only", async () => {
    const calls = mockFetch((url) => {
      if (url.includes("/models/")) return Response.json(["a.safetensors", "sub/b.ckpt", 3]);
      if (url.includes("missing")) return new Response(null, { status: 404 });
      if (url.includes("empty")) return new Response("");
      if (url.includes("huge")) return new Response("{" + " ".repeat(2 * 1024 * 1024) + "}");
      return Response.json({ "modelspec.title": "T", n: 5, o: { x: 1 } });
    });
    const local = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    expect(await local.listModels!("loras")).toEqual(["a.safetensors", "sub/b.ckpt"]);
    expect(calls[0]!.url).toBe("http://gpu:8188/models/loras");
    expect(await local.modelMetadata!("loras", "sub/a.safetensors")).toEqual({
      "modelspec.title": "T",
    });
    expect(calls[1]!.url).toBe("http://gpu:8188/view_metadata/loras?filename=sub%2Fa.safetensors");
    expect(await local.modelMetadata!("loras", "missing.safetensors")).toBeNull();
    expect(await local.modelMetadata!("loras", "empty.safetensors")).toBeNull();
    expect(await local.modelMetadata!("loras", "huge.safetensors")).toBeNull();
    const cloud = new ComfyClient({ kind: "cloud", baseUrl: "https://c.example", apiKey: "k" });
    expect(cloud.listModels).toBeUndefined();
    expect(cloud.modelMetadata).toBeUndefined();
  });

  it("knows a run in the queue (running or pending) without reading the history", async () => {
    const calls = mockFetch(() =>
      Response.json({
        queue_running: [queueEntry("p-run")],
        queue_pending: [queueEntry("p-wait")],
      }),
    );
    const local = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    expect(await local.knows!("p-run")).toBe(true);
    expect(await local.knows!("p-wait")).toBe(true);
    expect(calls.map((c) => c.url)).toEqual(["http://gpu:8188/queue", "http://gpu:8188/queue"]);
  });

  it("knows a run in the history, and not one the server has no trace of", async () => {
    const calls = mockFetch((url) => {
      if (url.endsWith("/queue")) return Response.json({ queue_running: [], queue_pending: [] });
      // ComfyUI answers a prompt it does not have with an empty object.
      if (url.endsWith("/history/p-done"))
        return Response.json({ "p-done": { outputs: {}, status: { completed: true } } });
      return Response.json({});
    });
    const local = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    expect(await local.knows!("p-done")).toBe(true);
    expect(await local.knows!("p-lost")).toBe(false);
    expect(calls.map((c) => c.url)).toEqual([
      "http://gpu:8188/queue",
      "http://gpu:8188/history/p-done",
      "http://gpu:8188/queue",
      "http://gpu:8188/history/p-lost",
    ]);
  });

  it("throws rather than answers when the server cannot be asked whether it knows a run", async () => {
    mockFetch((url) =>
      url.endsWith("/queue")
        ? Response.json({ queue_running: [], queue_pending: [] })
        : new Response("down", { status: 502 }),
    );
    const local = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    await expect(local.knows!("p-1")).rejects.toBeInstanceOf(ComfyError);
    expect(cloudClient().knows).toBeUndefined();
  });

  it("fails a model list that is missing or not an array", async () => {
    mockFetch(() => new Response(null, { status: 404 }));
    const local = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    await expect(local.listModels!("loras")).rejects.toBeInstanceOf(ComfyError);
    mockFetch(() => Response.json({ a: 1 }));
    await expect(local.listModels!("loras")).rejects.toBeInstanceOf(ComfyError);
  });
  it("lists and reads saved workflows on local servers only", async () => {
    const calls = mockFetch((url) => {
      if (url.includes("/userdata?"))
        return Response.json([
          { path: "a/b.json", size: 10, modified: 1_700_000_000, created: 1 },
          { path: "../x.json", size: 1, modified: 1, created: 1 },
        ]);
      if (url.includes("missing")) return new Response(null, { status: 404 });
      if (url.includes("broken")) return new Response("{nope");
      if (url.includes("huge")) return new Response(" ".repeat(8 * 1024 * 1024 + 1));
      if (url.includes("down")) return new Response("x", { status: 500 });
      return Response.json({ nodes: [] });
    });
    const local = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    expect((await local.listSavedWorkflows!()).map((w) => w.path)).toEqual(["a/b.json"]);
    expect(calls[0]!.url).toBe(
      "http://gpu:8188/userdata?dir=workflows&recurse=true&split=false&full_info=true",
    );
    expect(await local.readSavedWorkflow!("a/b.json")).toEqual({ nodes: [] });
    expect(calls[1]!.url).toBe("http://gpu:8188/userdata/workflows%2Fa%2Fb.json");
    expect(await local.readSavedWorkflow!("missing.json")).toBeNull();
    await expect(local.readSavedWorkflow!("broken.json")).rejects.toBeInstanceOf(ComfyError);
    await expect(local.readSavedWorkflow!("huge.json")).rejects.toBeInstanceOf(ComfyError);
    await expect(local.readSavedWorkflow!("down.json")).rejects.toBeInstanceOf(ComfyError);
    const before = calls.length;
    await expect(local.readSavedWorkflow!("../secret.json")).rejects.toBeInstanceOf(ComfyError);
    expect(calls).toHaveLength(before);
    const cloud = new ComfyClient({ kind: "cloud", baseUrl: "https://c.example", apiKey: "k" });
    expect(cloud.listSavedWorkflows).toBeUndefined();
    expect(cloud.readSavedWorkflow).toBeUndefined();
  });

  it("distinguishes Cloud /job/{id}/status 404 as ComfyUnknownJobError and handles cancel 404", async () => {
    mockFetch((url) => {
      if (url.endsWith("/api/job/missing/status"))
        return Response.json({ message: "job not found" }, { status: 404 });
      if (url.endsWith("/api/job/boom/status")) return new Response("down", { status: 500 });
      if (url.endsWith("/api/job/j1/status")) return Response.json({ status: "success" });
      if (url.endsWith("/api/history_v2/j1")) return new Response("no history", { status: 404 });
      if (url.endsWith("/api/queue"))
        return url.includes("cloud")
          ? Response.json({ queue_running: [], queue_pending: [] })
          : Response.json({});
      return new Response("not found", { status: 404 });
    });
    const cloud = cloudClient();
    const unknown = await cloud.result("missing").catch((e: unknown) => e);
    expect(unknown).toBeInstanceOf(ComfyUnknownJobError);
    expect(unknown).toMatchObject({ status: 404 });

    // A 404 on `/history_v2/{id}` or on a local `/history/{id}` is a plain ComfyError, not unknown job.
    const missingHistory = await cloud.result("j1").catch((e: unknown) => e);
    expect(missingHistory).toBeInstanceOf(ComfyError);
    expect(missingHistory).not.toBeInstanceOf(ComfyUnknownJobError);

    const local = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    const localMissing = await local.result("p1").catch((e: unknown) => e);
    expect(localMissing).toBeInstanceOf(ComfyError);
    expect(localMissing).not.toBeInstanceOf(ComfyUnknownJobError);

    // Cancel returns "canceled" when Cloud /status answers 404 for an unqueued job, and still fails on 500.
    expect(await cloud.cancel("missing")).toBe("canceled");
    await expect(cloud.cancel("boom")).rejects.toMatchObject({ status: 500 });
  });

  it("sends overwrite=false by default and overwrite=true when requested in uploadImage", async () => {
    const calls = mockFetch(() => Response.json({ name: "in.png", subfolder: "", type: "input" }));
    const client = new ComfyClient({ kind: "local", baseUrl: "http://gpu:8188", apiKey: null });
    await client.uploadImage(new Blob([new Uint8Array([1, 2])]), "in.png");
    await client.uploadImage(new Blob([new Uint8Array([1, 2])]), "in.png", { overwrite: true });
    expect(calls[0]?.form?.get("overwrite")).toBe("false");
    expect(calls[1]?.form?.get("overwrite")).toBe("true");
  });
});
