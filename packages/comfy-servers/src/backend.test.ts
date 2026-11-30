import { ComfyClient } from "@cs/comfy/client";
import { ModalClient } from "@cs/comfy/modal/client";
import { RunPodClient } from "@cs/comfy/runpod/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBackend, type ServerConnection } from "./backend.ts";
import { ServerError } from "./errors.ts";
import { asError } from "./testing/support.ts";

const VOLUME = { endpoint: "https://s3api-eu-ro-1.runpod.io", region: "EU-RO-1", bucket: "vol1" };

function refusal(run: () => unknown): ServerError {
  try {
    run();
  } catch (error) {
    return asError(error, ServerError);
  }
  throw new Error("Expected a refusal");
}

describe("createBackend", () => {
  it("builds the client of each kind", () => {
    const local = createBackend({ kind: "local", base_url: "http://gpu:8188", secrets: {} });
    expect(local).toBeInstanceOf(ComfyClient);
    expect(Reflect.get(local, "listModels")).toBeTypeOf("function");
    const cloud = createBackend({
      kind: "cloud",
      base_url: "https://cloud.comfy.org",
      secrets: { key: "cs-test-k" },
    });
    expect(cloud).toBeInstanceOf(ComfyClient);
    expect(Reflect.get(cloud, "listModels")).toBeUndefined();
    const pod = createBackend({
      kind: "runpod",
      base_url: "https://api.runpod.ai/v2/e",
      volume: VOLUME,
      secrets: { key: "k", volume_access_key: "a", volume_secret_key: "s" },
    });
    expect(pod).toBeInstanceOf(RunPodClient);
    const modal = createBackend({
      kind: "modal",
      base_url: "https://w--g.modal.run/gpu",
      secrets: { key: "wk-a:ws-b" },
    });
    expect(modal).toBeInstanceOf(ModalClient);
  });

  it("names the slot a required secret is missing from", () => {
    expect(
      refusal(() => createBackend({ kind: "cloud", base_url: "https://c", secrets: {} })),
    ).toMatchObject({
      code: "secret_missing",
      slot: "key",
    });
    expect(
      refusal(() =>
        createBackend({
          kind: "runpod",
          base_url: "https://api.runpod.ai/v2/e",
          volume: VOLUME,
          secrets: { key: "k", volume_access_key: "a" },
        }),
      ),
    ).toMatchObject({ code: "secret_missing", slot: "volume_secret_key" });
    expect(
      refusal(() =>
        createBackend({
          kind: "runpod",
          base_url: "https://api.runpod.ai/v2/e",
          secrets: { key: "k", volume_access_key: "a", volume_secret_key: "s" },
        }),
      ).code,
    ).toBe("invalid_request");
  });

  describe("with an abort signal", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const connections: ServerConnection[] = [
      { kind: "local", base_url: "http://gpu:8188", secrets: {} },
      { kind: "cloud", base_url: "https://cloud.comfy.org", secrets: { key: "cs-test-k" } },
      {
        kind: "runpod",
        base_url: "https://api.runpod.ai/v2/e",
        volume: VOLUME,
        secrets: { key: "cs-test-k", volume_access_key: "a", volume_secret_key: "s" },
      },
      { kind: "modal", base_url: "https://w--g.modal.run/gpu", secrets: { key: "wk-a:ws-b" } },
    ];

    it("sends every call of each kind with the signal joined to the call's own", async () => {
      for (const connection of connections) {
        const seen: (AbortSignal | null | undefined)[] = [];
        vi.stubGlobal(
          "fetch",
          vi.fn((_input: unknown, init?: RequestInit) => {
            seen.push(init?.signal);
            return Promise.reject(new Error("cs-test offline"));
          }),
        );
        const controller = new AbortController();
        const backend = createBackend(connection, controller.signal);
        await expect(backend.systemStats()).rejects.toThrow();
        expect(seen.length, connection.kind).toBeGreaterThan(0);
        expect(
          seen.some((signal) => signal?.aborted === true),
          connection.kind,
        ).toBe(false);
        controller.abort();
        expect(
          seen.every((signal) => signal?.aborted === true),
          connection.kind,
        ).toBe(true);
      }
    });
  });
});
