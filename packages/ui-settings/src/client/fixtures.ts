// Hand-made values for the unit tests.

import type { ServerView } from "@cs/comfy-servers/types";

/** A stored server; `over` replaces fields. */
export function serverView(over: Partial<ServerView> = {}): ServerView {
  return {
    id: "abcde12345",
    name: "Desk GPU",
    kind: "local",
    base_url: "http://127.0.0.1:8188",
    created_at: "2026-11-30T00:00:00.000Z",
    updated_at: "2026-11-30T00:00:00.000Z",
    secrets: { key: false },
    ...over,
  };
}

/** A stored RunPod server with all three secrets. */
export function runpodView(over: Partial<ServerView> = {}): ServerView {
  return serverView({
    id: "runpod1234",
    name: "Pod",
    kind: "runpod",
    base_url: "https://api.runpod.ai/v2/ep1",
    volume: { endpoint: "https://s3api-eu-ro-1.runpod.io", region: "EU-RO-1", bucket: "vol1" },
    secrets: { key: true, volume_access_key: true, volume_secret_key: true },
    ...over,
  });
}
