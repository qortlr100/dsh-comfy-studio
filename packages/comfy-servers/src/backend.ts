/**
 * Builds the `@cs/comfy` backend of one server from its fields and resolved secrets: the only
 * place this package constructs a client. `local` and `cloud` are a `ComfyClient`, `runpod` a
 * `RunPodClient` with its network volume, `modal` a `ModalClient`. The secrets live in the
 * client's frame for as long as the caller keeps the backend; nothing here stores or logs them.
 *
 * A backend built with an abort signal sends every HTTP call of its client (the volume's too)
 * with that signal joined to the call's own timeout, so the routes can stop a call to a hung
 * server instead of leaving it to run until the client's timeout.
 *
 * The design is `docs/archive/PLAN_4-1.md`.
 *
 * @module @cs/comfy-servers/backend
 */
import type { ComfyBackend } from "@cs/comfy/backend";
import { ComfyClient } from "@cs/comfy/client";
import { ModalClient } from "@cs/comfy/modal/client";
import { RunPodClient } from "@cs/comfy/runpod/client";
import { ServerError } from "./errors.ts";
import { KIND_SECRETS, type ComfyServerKind, type SecretSlot, type ServerVolume } from "./types.ts";

/** What a backend is built from: a server's fields and the secrets it is reached with. */
export interface ServerConnection {
  kind: ComfyServerKind;
  base_url: string;
  /** `runpod` only. */
  volume?: ServerVolume;
  /** The resolved secrets of the kind's slots; a slot without a value is left out. */
  secrets: Partial<Record<SecretSlot, string>>;
}

/** Builds a backend, its calls aborted with `signal` when given; the routes take one so that tests hand in a fake. */
export type BackendFactory = (connection: ServerConnection, signal?: AbortSignal) => ComfyBackend;

/**
 * @param connection - the connection.
 * @param slot - a slot the kind requires.
 * @returns its value. @throws ServerError `secret_missing` naming the slot.
 */
function required(connection: ServerConnection, slot: SecretSlot): string {
  const value = connection.secrets[slot];
  if (value === undefined || value === "")
    throw new ServerError(
      "secret_missing",
      `A ${connection.kind} server needs its ${slot}; store one in the server settings.`,
      slot,
    );
  return value;
}

/**
 * @param signal - a signal that aborts every call.
 * @returns the global `fetch` (read at call time) with `signal` joined to each call's own.
 */
export function fetchWithSignal(signal: AbortSignal): typeof fetch {
  return (input, init) =>
    fetch(input, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
    });
}

/**
 * Build the backend of a connection.
 * @param connection - the fields and resolved secrets.
 * @param signal - aborts every call of the backend; none by default.
 * @returns the `@cs/comfy` client for the kind.
 * @throws ServerError `secret_missing` when a slot the kind requires has no value, `invalid_request`
 *   when a `runpod` connection has no volume; a `ComfyError` from a client that refuses its config
 *   (its sentence names no value).
 */
export function createBackend(connection: ServerConnection, signal?: AbortSignal): ComfyBackend {
  for (const entry of KIND_SECRETS[connection.kind]) {
    if (entry.required) required(connection, entry.slot);
  }
  const fetchImpl = signal === undefined ? undefined : fetchWithSignal(signal);
  const kind = connection.kind;
  if (kind === "local" || kind === "cloud")
    return new ComfyClient(
      { kind, baseUrl: connection.base_url, apiKey: connection.secrets.key ?? null },
      fetchImpl,
    );
  if (kind === "modal")
    return new ModalClient(
      { baseUrl: connection.base_url, token: required(connection, "key") },
      fetchImpl,
    );
  const volume = connection.volume;
  if (volume === undefined)
    throw new ServerError("invalid_request", "A runpod server needs its network volume.");
  return new RunPodClient(
    {
      baseUrl: connection.base_url,
      apiKey: required(connection, "key"),
      volume: {
        endpoint: volume.endpoint,
        region: volume.region,
        bucket: volume.bucket,
        accessKeyId: required(connection, "volume_access_key"),
        secretAccessKey: required(connection, "volume_secret_key"),
      },
    },
    fetchImpl,
  );
}
