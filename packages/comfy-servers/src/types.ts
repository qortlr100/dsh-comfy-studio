/**
 * Types of the ComfyUI server registry: the servers the user registered (they belong to no
 * project: they live in the dsh home's storage), the secrets each kind of server takes (kept in
 * dsh's credential store, never in a record or an answer), and what the routes of the settings
 * screen send and answer.
 *
 * This module is read by the browser half of the settings screen too: it imports no dsh host
 * package, and only types and plain constants live here.
 *
 * Field case: what is stored or sent over the wire is snake_case.
 */
import { COMFY_SERVER_KINDS, type ComfyServerKind } from "@cs/comfy/types";

export { COMFY_SERVER_KINDS };
export type { ComfyServerKind };

/**
 * The server kinds a graph runs on: the generation provider (`@cs/comfy-provider`, its
 * `RUNNABLE_KINDS`) makes a place to run of every registered server of these kinds, and the
 * settings screen offers only these for a new server. A server of another kind (`runpod`: the
 * user chose not to run on it, 2026-11-30) stays registered and listed, as no place to run.
 */
export const RUNNABLE_SERVER_KINDS: readonly ComfyServerKind[] = ["local", "cloud", "modal"];

/** The storage domain of the registry in the dsh home (`$DSH_HOME/storages/<domain>/`). */
export const SERVERS_DOMAIN = "cs_comfy_servers";

/** The ID of a registered server: made by the registry, lowercase letters and digits. */
export type ServerId = string;
/** The shape of a {@link ServerId}. It is also a catalog target ID and part of a credential name. */
export const SERVER_ID_PATTERN = /^[a-z0-9]{10}$/;

/**
 * A secret of a server, by the place it fills.
 * - `key`: the API key (`local`: optional; `cloud` and `runpod`: required), or the proxy auth
 *   token of a `modal` gateway (`<token id>:<token secret>`, required).
 * - `volume_access_key`, `volume_secret_key`: the S3 keys of a `runpod` endpoint's network volume.
 */
export const SECRET_SLOTS = ["key", "volume_access_key", "volume_secret_key"] as const;
export type SecretSlot = (typeof SECRET_SLOTS)[number];

/** The secrets each kind of server takes, and whether the server can be reached without them. */
export const KIND_SECRETS: Readonly<
  Record<ComfyServerKind, readonly { slot: SecretSlot; required: boolean }[]>
> = {
  local: [{ slot: "key", required: false }],
  cloud: [{ slot: "key", required: true }],
  runpod: [
    { slot: "key", required: true },
    { slot: "volume_access_key", required: true },
    { slot: "volume_secret_key", required: true },
  ],
  modal: [{ slot: "key", required: true }],
};

export const SERVER_LIMITS = {
  /** The most servers the registry holds. */
  servers: 50,
  /** The longest name, in characters. */
  nameChars: 80,
  /** The longest address, in characters. */
  urlChars: 2000,
  /** The longest volume field (region, bucket), in characters. */
  volumeFieldChars: 200,
  /** The longest secret, in characters. */
  secretChars: 4000,
  /** The longest sentence of a failed connection test or model listing that is sent to the page. */
  messageChars: 500,
} as const;

/** The network volume of a `runpod` endpoint, without its keys. */
export interface ServerVolume {
  /** `https://s3api-<datacenter>.runpod.io`, no bucket in it. */
  endpoint: string;
  /** The datacenter ID as RunPod spells it. */
  region: string;
  /** The network volume ID. */
  bucket: string;
}

/** One registered server as it is stored. It holds no secret. */
export interface ServerRecord {
  id: ServerId;
  /** The name the user gave it; unique among the servers, compared without case. */
  name: string;
  kind: ComfyServerKind;
  /**
   * Where the server is reached, `http:` or `https:`, without user info, query or fragment.
   * `runpod`: `https://api.runpod.ai/v2/<endpoint id>`. `modal`: the gateway address, with the
   * GPU profile path if any.
   */
  base_url: string;
  /** `runpod` only. */
  volume?: ServerVolume;
  created_at: string;
  updated_at: string;
}

/** A server as the routes answer it: the record and, per secret of its kind, whether one is stored. */
export interface ServerView extends ServerRecord {
  secrets: Partial<Record<SecretSlot, boolean>>;
}

/**
 * The fields of a server as the form sends them. A secret: a string stores it, `null` removes
 * the stored one, and a slot left out keeps what is stored — as long as the server keeps its kind
 * and the origin (scheme, host and port) the secret was given for: `key` goes with the origin of
 * `base_url`, the two volume keys with the origin of `volume.endpoint`. When the kind or that
 * origin changes, the stored value does not follow: a slot the kind requires must be sent again
 * in the same save (`secret_missing` otherwise), and one it does not require is dropped.
 */
export interface ServerDraft {
  name: string;
  kind: ComfyServerKind;
  base_url: string;
  volume?: ServerVolume;
  secrets?: Partial<Record<SecretSlot, string | null>>;
}

/** What a connection test found. */
export type TestResult =
  | {
      ok: true;
      /** The ComfyUI version the server reports; null when it reports none. */
      version: string | null;
      /** The devices the server reports, by name. */
      devices: string[];
    }
  | {
      ok: false;
      /** One sentence, cut to `SERVER_LIMITS.messageChars`; it never holds a secret. */
      message: string;
    };

/**
 * The storage domain of the model families the user declared (`$DSH_HOME/storages/<domain>/`):
 * one record per server, keyed by its ID, `{ declared: Array<{ folder, file, family }> }`. It
 * holds no secret.
 */
export const FAMILIES_DOMAIN = "cs_comfy_model_families";

export const FAMILY_LIMITS = {
  /** The most declared files one server holds. */
  perServer: 2000,
} as const;

/** A family the user can pick. */
export interface ModelFamilyChoice {
  /** The family's ID (`@cs/comfy/model-families`). */
  id: string;
  /** Its name for people. */
  name: string;
}

/** How the settings listing told a file's family (no metadata is read there). */
export type ListedFamilyEvidence = "declared" | "filename" | "unknown" | "conflict";

/** One listed file of a folder that has families, with its family. */
export interface ListedModelFamily {
  file: string;
  /** The family in force: the declared one, else the one the file name tells; null when unknown. */
  family: string | null;
  evidence: ListedFamilyEvidence;
  /** What the file name alone tells, whatever is declared; null when unknown or a conflict. */
  detected: string | null;
}

/**
 * What the model listing of one folder answers. In a folder that has families (`checkpoints`,
 * `diffusion_models`, `loras`), a listing that worked also gives `families` (one per file, in the
 * order of `files`) and `choices` (every family the user can declare); in any other folder both
 * are left out.
 */
export type ModelsResult =
  | { supported: false }
  | {
      supported: true;
      ok: true;
      files: string[];
      families?: ListedModelFamily[];
      choices?: ModelFamilyChoice[];
    }
  | { supported: true; ok: false; message: string };

/** The routes of the registry. All need the dsh login; none is reachable by the agent. */
export const SERVER_ROUTES = {
  /** `GET` → `{ servers: ServerView[] }`, oldest first. */
  list: "/api/cs/comfy-server/list",
  /** `POST { id?: ServerId, draft: ServerDraft }` → `{ server: ServerView }`. Without `id` a server is made. */
  save: "/api/cs/comfy-server/save",
  /** `POST { id: ServerId }` → `{ ok: true }`. The record and its stored secrets go. */
  delete: "/api/cs/comfy-server/delete",
  /**
   * `POST { id?: ServerId, draft?: ServerDraft }` → `TestResult`. With a draft, the draft is
   * tested without being stored; a secret the draft leaves out is the stored one of `id` when the
   * draft keeps that server's kind and the origin the secret was given for, and nothing otherwise.
   */
  test: "/api/cs/comfy-server/test",
  /** `GET ?id=<ServerId>&folder=<folder>` → `ModelsResult`. */
  models: "/api/cs/comfy-server/models",
  /** `GET` → `{ folders: string[] }`: the model folders a listing can be asked for. */
  folders: "/api/cs/comfy-server/folders",
  /**
   * `POST { id: ServerId, folder: string, file: string, family: string | null }` → `{ ok: true }`.
   * Declares the family of one model file of the server (`null` removes the declaration). A folder
   * without families, an unknown family or a bad file name is `invalid_request`; a new declaration
   * on a server that holds `FAMILY_LIMITS.perServer` already is `too_many_families`.
   */
  family: "/api/cs/comfy-server/family",
} as const;

/** The codes a refused request answers with, next to its HTTP status and one sentence. */
export type ServerErrorCode =
  | "invalid_request"
  | "unknown_server"
  | "name_taken"
  | "too_many_servers"
  | "too_many_families"
  | "secret_missing"
  | "storage_failed";
