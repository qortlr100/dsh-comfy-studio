/**
 * The contract of the storage plugin: its configuration, the layout of a replica, its routes and what they answer.
 * Stage plan: `docs/PLAN_2-8.md`.
 *
 * The bucket holds a replica. A project's own folder on this machine stays the original: nothing here deletes or
 * rewrites a local file, and nothing deletes a remote file except the health check's own probe object.
 *
 * @module @cs/storage/types
 */
import type { ProjectId } from "@cs/project/types";

/** An S3-compatible bucket. */
export interface S3Config {
  /** The service's address, such as `https://s3.example.com`; no bucket in it. */
  endpoint: string;
  region: string;
  bucket: string;
  /** A key prefix inside the bucket, without a leading or trailing slash; empty for none. */
  prefix: string;
  /** Address the bucket in the path (`<endpoint>/<bucket>/<key>`) instead of the host name. */
  pathStyle: boolean;
  /** The credential reference (an environment-variable-shaped name) of the access key ID. */
  accessKeyEnv: string;
  /** The credential reference of the secret access key. */
  secretKeyEnv: string;
}

/** `csStorage` plugin configuration. */
export interface Config {
  /** Absent: no bucket is configured, and the routes answer that. */
  s3?: S3Config;
}

/**
 * The key of a project's file in the bucket: `<prefix>/<project id>/<path under .comfy-studio>`, with `/` separators.
 * The layout is the folder's own, so any S3 tool can bring a replica back into a folder.
 */
export type ReplicaKey = string;

/** The routes of the plugin: for the signed-in user's screens, not agent tools. */
export const STORAGE_ROUTES = {
  /** `GET`: whether a bucket is configured, and the last job of each project. */
  status: "/api/cs/storage",
  /** `POST`: write, read and delete one small object, and say what failed. */
  check: "/api/cs/storage/check",
  /** `POST { project }`: start copying the project's folder to the bucket; answers at once with the job. */
  mirror: "/api/cs/storage/mirror",
} as const;

/** The limits of the plugin. */
export const STORAGE_LIMITS = {
  /** How many files of one job are sent at once. */
  parallel: 4,
  /** Milliseconds a request without a file body (HEAD, GET, DELETE, a small PUT) may take before it is given up. */
  requestMs: 60_000,
  /**
   * Milliseconds the upload of a file may go without any of its bytes being taken before it is given up. A file's
   * upload has no limit on its whole duration: a large file on a slow line is slow, not stuck.
   */
  stallMs: 120_000,
  /**
   * The largest file one request can send (the S3 limit of a single PUT). A larger object is not sent, is listed as
   * a failure that says so, and does not hold the logs back: it could never be sent, so waiting for it would stop
   * the replica for good.
   */
  maxObjectBytes: 5 * 1024 * 1024 * 1024,
  /** How many failed files a job lists by path; the rest are counted. */
  failuresListed: 20,
} as const;

/** A copy job of one project. */
export interface MirrorJob {
  project: ProjectId;
  status: "running" | "done" | "failed";
  /** ISO-8601 UTC. */
  started_at: string;
  finished_at: string | null;
  /** The files of the folder when the job started. */
  total: number;
  /** Sent in this job. */
  uploaded: number;
  /** Already in the bucket with the same content (objects are content-addressed), so not sent. */
  skipped: number;
  failed: number;
  /** Bytes sent in this job. */
  bytes: number;
  /** The first failures: the file's path under `.comfy-studio` and a sentence without secrets. */
  failures: { path: string; message: string }[];
  /** Why the whole job stopped, when it did; a sentence without secrets. */
  error: string | null;
}

/** What `GET /api/cs/storage` answers. */
export interface StorageStatus {
  configured: boolean;
  /** The bucket as the user configured it, without credentials: for the screen to show where copies go. */
  target: { endpoint: string; bucket: string; prefix: string } | null;
  /** The last job of each project that had one since the service started. */
  jobs: MirrorJob[];
}

/** What `POST /api/cs/storage/check` answers. */
export interface StorageCheck {
  ok: boolean;
  /** The step that failed (`put`, `get`, `delete`), or null. */
  failed: "configure" | "put" | "get" | "delete" | null;
  /** A sentence without secrets. */
  message: string;
}
