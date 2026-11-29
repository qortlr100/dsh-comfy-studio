/**
 * A mounted stack for the tests of the Blender component: the real project layer on one Cordis context with one project
 * and an asset store over real files, and the component's operations over a fake worker with small limits. The
 * operations are registered the way `index.ts` registers them, with test timing; `index.test.ts` mounts the plugin
 * itself.
 *
 * @module @cs/blender/testing/mount
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import CsProject from "@cs/project";
import type {
  AssetFacts,
  AssetId,
  AssetStore,
  ProjectId,
  ProjectRecord,
  RecordId,
  RecordInputRef,
  RunResult,
} from "@cs/project/types";
import { agentOrigin, defined, tempRoot, userOrigin } from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import { brandString } from "@deepseek-ai/dsh-brand";
import { Context } from "@deepseek-ai/cordis";
import { onTestFinished } from "vitest";
import { createWorker } from "../client.ts";
import { blenderOperations } from "../operations.ts";
import { blenderReducer } from "../reducer.ts";
import { RenderRegistry } from "../render.ts";
import { BLENDER_COMPONENT, BLENDER_OPERATIONS } from "../types.ts";
import type { FakeWorker } from "./fake-worker.ts";
import { countingTimers } from "./support.ts";

/** An asset store over real files: an asset lives in this project's folder, or in a stranger's. */
export class FolderAssets implements AssetStore {
  /** Where this project's assets live; set once the project exists. */
  projectDir = "";
  readonly otherDir: string;
  /** Each asset's facts, copies and creating record. */
  readonly entries = new Map<
    AssetId,
    { facts: AssetFacts; own: string | null; other: string | null; createdBy: RecordId | null }
  >();
  /** When false the store keeps no local file and answers `path` with null. */
  local = true;
  /** Thrown by `importAsset` when set. */
  failImport: Error | null = null;

  constructor(otherDir: string) {
    this.otherDir = otherDir;
  }

  /**
   * Store bytes as an asset.
   * @param name - the display name.
   * @param bytes - the content.
   * @param options - the media type, whose folder it lives in, and a size the facts claim.
   * @returns the asset ID.
   */
  put(
    name: string,
    bytes: Uint8Array | string,
    options: { mime?: string; where?: "project" | "other"; claimedSize?: number } = {},
  ): AssetId {
    const data = typeof bytes === "string" ? Buffer.from(bytes) : bytes;
    return this.store(
      data,
      {
        mime: options.mime ?? "application/octet-stream",
        name,
        size_bytes: options.claimedSize ?? data.byteLength,
      },
      options.where ?? "project",
      null,
      name,
    );
  }

  /**
   * @param salt - mixed into the ID; an imported asset has none, so that identical bytes are one asset, as in the real
   *   content-addressed store (the first name stays).
   */
  private store(
    bytes: Uint8Array,
    facts: AssetFacts,
    where: "project" | "other",
    createdBy: RecordId | null,
    salt = "",
  ): AssetId {
    const id = brandString<AssetId>(createHash("sha256").update(bytes).update(salt).digest("hex"));
    const dir = join(where === "project" ? this.projectDir : this.otherDir, "objects");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, id);
    writeFileSync(path, bytes);
    const entry = this.entries.get(id) ?? { facts, own: null, other: null, createdBy };
    if (where === "project") entry.own = path;
    else entry.other = path;
    this.entries.set(id, entry);
    return id;
  }

  has(asset: AssetId): boolean {
    return this.entries.has(asset);
  }

  get(asset: AssetId): AssetFacts {
    const entry = this.entries.get(asset);
    if (entry === undefined) throw new Error(`unknown asset ${asset}`);
    return entry.facts;
  }

  read(asset: AssetId): Uint8Array {
    const entry = this.entries.get(asset);
    const path = entry?.own ?? entry?.other;
    if (path == null) throw new Error(`unknown asset ${asset}`);
    return readFileSync(path);
  }

  importAsset(
    _project: ProjectId,
    source: Uint8Array | { path: string },
    meta: { mime: string; name: string; durationSec?: number; width?: number; height?: number },
    createdBy: RecordId | null,
  ): AssetId {
    if (this.failImport !== null) throw this.failImport;
    const bytes = source instanceof Uint8Array ? source : readFileSync(source.path);
    return this.store(
      bytes,
      {
        mime: meta.mime,
        name: meta.name,
        size_bytes: bytes.byteLength,
        width: meta.width ?? null,
        height: meta.height ?? null,
        duration_sec: meta.durationSec ?? null,
      },
      "project",
      createdBy,
    );
  }

  url(asset: AssetId): string {
    return `https://assets.example/${asset}`;
  }

  path(asset: AssetId, project?: ProjectId): string | null {
    if (!this.local) return null;
    const entry = this.entries.get(asset);
    if (entry === undefined) return null;
    return project === undefined ? (entry.other ?? entry.own) : entry.own;
  }
}

/**
 * Mount the project layer with one project and an asset store; no Blender component yet.
 * @returns the context, the project and the store.
 */
export async function mountProject() {
  const root = tempRoot();
  const context = new Context();
  onTestFinished(async () => {
    await context.fiber.dispose();
  });
  const services = provideChatServices(context);
  await context
    .plugin(CsProject, {
      projectsFolder: join(root, "projects"),
      cpuConcurrency: 1,
      gpuConcurrency: 1,
      promptSectionOrder: 4900,
    })
    .await();
  const assets = new FolderAssets(join(root, "elsewhere"));
  context.csProject.registerAssetStore(assets);
  const { csProject } = context;
  const project = await chatProject(csProject, services, "Blender", userOrigin());
  assets.projectDir = csProject.getState(project).project.path;
  return { context, csProject, assets, project };
}

/** What a test says about one `blender.render` call beyond its params. */
export interface RenderOptions {
  blend?: RecordInputRef[];
  files?: RecordInputRef[];
  agent?: boolean;
}

/**
 * Mount the stack: the project layer and the component's operations over `fake`.
 * @param fake - the worker.
 * @param limits - the limits of the render and of the status read.
 * @returns the handle the tests drive.
 */
export async function mount(
  fake: FakeWorker,
  limits: { pollMs?: number; unreachableMs?: number; statusMs?: number } = {},
) {
  const base = await mountProject();
  const { csProject, project, assets } = base;
  const counting = countingTimers();
  const worker = createWorker(fake.url, {
    fetch: globalThis.fetch,
    timing: { controlMs: 10_000, stallMs: 10_000 },
    timers: counting.timers,
  });
  const registry = new RenderRegistry();
  const warnings: string[] = [];
  csProject.registerComponent(BLENDER_COMPONENT);
  csProject.registerReducer(BLENDER_COMPONENT, blenderReducer);
  for (const spec of blenderOperations({
    worker,
    assets: csProject.assets(),
    registry,
    timing: { pollMs: limits.pollMs ?? 10, unreachableMs: limits.unreachableMs ?? 500 },
    timers: counting.timers,
    statusMs: limits.statusMs ?? 5000,
    onWarning: (message) => {
      warnings.push(message);
    },
  })) {
    csProject.registerOperation(spec);
  }

  const f = {
    ...base,
    fake,
    worker,
    registry,
    /** What the operations told the warning hook. */
    warnings,
    counting,
    /** The spec of an operation of the component. */
    spec(name: string) {
      return defined(
        csProject.listOperations().find((candidate) => candidate.name === name),
        name,
      );
    },
    /** The request of a `blender.render` call. */
    request(params: Record<string, unknown>, options: RenderOptions = {}) {
      return {
        ...(options.agent === true ? agentOrigin() : userOrigin()),
        project,
        operation: BLENDER_OPERATIONS.render,
        params,
        inputs: [
          ...(options.blend ?? []).map((ref) => ({ role: "blend", ref })),
          ...(options.files ?? []).map((ref) => ({ role: "files", ref })),
        ],
      };
    },
    /** Call `blender.render`; resolves with the record as `run` wrote it (`pending`). */
    run(params: Record<string, unknown>, options: RenderOptions = {}): Promise<RunResult> {
      return csProject.run(f.request(params, options));
    },
    /** Call `blender.render` and wait until the record has ended. */
    async runToEnd(
      params: Record<string, unknown>,
      options: RenderOptions = {},
    ): Promise<ProjectRecord> {
      const queued = defined((await f.run(params, options)).record, "the blender.render record");
      await csProject.wait(project, [queued.id]);
      return csProject.getRecord(project, queued.id);
    },
    /** Call another operation of the component as the user (or the agent). */
    call(
      operation: string,
      params: Record<string, unknown> = {},
      agent = false,
    ): Promise<RunResult> {
      return csProject.run({
        ...(agent ? agentOrigin() : userOrigin()),
        project,
        operation,
        params,
        inputs: [],
      });
    },
    /** The project's current state. */
    state() {
      return csProject.getState(project);
    },
    /** Put a file into the project as an asset. */
    upload(name: string, bytes: string, mime = "application/octet-stream"): AssetId {
      return assets.put(name, bytes, { mime });
    },
  };
  return f;
}

/** The handle `mount` returns. */
export type Mounted = Awaited<ReturnType<typeof mount>>;
