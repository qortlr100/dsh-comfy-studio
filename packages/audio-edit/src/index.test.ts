/**
 * Service lifecycle tests of `@cs/audio-edit`: component & operation registration on
 * `CsProject`, clean disposal, `Config` defaults, and `ffmpeg_unavailable` failure handling.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import CsAsset, { ASSET_OPERATIONS } from "@cs/asset";
import CsProject, {
  type AssetId,
  type ProjectId,
  type ProjectRecord,
  type RunRequest,
} from "@cs/project";
import { tempRoot, userOrigin } from "@cs/project/testing/support";
import { provideChatServices } from "@cs/project/testing/workspaces";
import { Context } from "@deepseek-ai/cordis";
import { brandString } from "@deepseek-ai/dsh-brand";
import { afterEach, describe, expect, it } from "vitest";
import CsAudioEdit, { AUDIOEDIT_COMPONENT, AUDIOEDIT_OPERATIONS, Config } from "./index.ts";

const disposers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
});

function minimalWav(durationSec = 0.5, sampleRate = 16_000): Buffer {
  const samples = Math.floor(durationSec * sampleRate);
  const dataBytes = samples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVEfmt ", 8, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

async function importAudio(
  ctx: Context,
  project: ProjectId,
  data: Buffer,
  mime: string,
  name: string,
): Promise<AssetId> {
  const staged = ctx.csAsset.stage(project, data, { mime, name });
  const res = await ctx.csProject.run({
    ...userOrigin({ session: null }),
    project,
    operation: ASSET_OPERATIONS.import,
    params: {},
    inputs: [{ role: "file", ref: { asset: staged } }],
  });
  return brandString<AssetId>(res.outputs[0] ?? "");
}

async function runAndWait(ctx: Context, request: RunRequest): Promise<ProjectRecord> {
  const queued = await ctx.csProject.run(request);
  expect(queued.record?.status).toBe("pending");
  expect(queued.outputs).toEqual([]);
  const id = queued.record?.id;
  if (id === undefined) throw new Error("Expected pending record ID.");
  await ctx.csProject.wait(request.project, [id]);
  return ctx.csProject.getRecord(request.project, id);
}

describe("CsAudioEdit service", () => {
  it("validates Config defaults and registers/unregisters component and operations", async () => {
    expect(Config({})).toEqual({ pauseDb: -35, minPauseSec: 0.3 });

    const root = tempRoot();
    const ctx = new Context();
    disposers.push(async () => {
      await ctx.fiber.dispose();
    });
    provideChatServices(ctx);
    await ctx
      .plugin(CsProject, {
        projectsFolder: join(root, "projects"),
        cpuConcurrency: 1,
        gpuConcurrency: 1,
        promptSectionOrder: 4900,
      })
      .await();

    const fork = ctx.plugin(CsAudioEdit, {});
    await fork.await();

    expect(ctx.csAudioEdit).toBeInstanceOf(CsAudioEdit);
    expect(() => ctx.csProject.registerComponent(AUDIOEDIT_COMPONENT)).toThrow();
    const ops = ctx.csProject.listOperations();
    const splitSpec = ops.find((spec) => spec.name === AUDIOEDIT_OPERATIONS.split);
    const speedSpec = ops.find((spec) => spec.name === AUDIOEDIT_OPERATIONS.speed);
    expect(splitSpec?.label).toBe("오디오 분할");
    expect(splitSpec?.background).toBe(true);
    expect(speedSpec?.label).toBe("오디오 배속 조절");
    expect(speedSpec?.background).toBe(true);

    await fork.dispose();
    const removeAgain = ctx.csProject.registerComponent(AUDIOEDIT_COMPONENT);
    removeAgain();
    const afterOps = ctx.csProject.listOperations();
    expect(afterOps.find((spec) => spec.name === AUDIOEDIT_OPERATIONS.split)).toBeUndefined();
    expect(afterOps.find((spec) => spec.name === AUDIOEDIT_OPERATIONS.speed)).toBeUndefined();
  });

  it("fails records cleanly with ffmpeg_unavailable when csFfmpeg is absent", async () => {
    const root = mkdtempSync(join(tmpdir(), "cs-audio-no-ffmpeg-"));
    disposers.push(() => {
      rmSync(root, { recursive: true, force: true });
      return Promise.resolve();
    });
    const ctx = new Context();
    disposers.push(async () => {
      await ctx.fiber.dispose();
    });
    provideChatServices(ctx);
    await ctx
      .plugin(CsProject, {
        projectsFolder: join(root, "projects"),
        cpuConcurrency: 1,
        gpuConcurrency: 1,
        promptSectionOrder: 4900,
      })
      .await();
    await ctx.plugin(CsAsset, { publicBaseUrl: "", maxUploadBytes: 10 * 1024 * 1024 }).await();
    await ctx.plugin(CsAudioEdit, {}).await();

    const folder = await ctx.csProject.newProjectFolder("NoFfmpeg");
    const project = (
      await ctx.csProject.createProject(folder, "NoFfmpeg", userOrigin({ session: null }))
    ).id;
    const asset = await importAudio(ctx, project, minimalWav(), "audio/wav", "clip.wav");

    const split = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.split,
      params: { at: [0.2] },
      inputs: [{ role: "audio", ref: { asset } }],
    });
    expect(split.outputs).toEqual([]);
    expect(split.status).toBe("failed");
    expect(split.error?.code).toBe("ffmpeg_unavailable");

    const speed = await runAndWait(ctx, {
      ...userOrigin({ session: null }),
      project,
      operation: AUDIOEDIT_OPERATIONS.speed,
      params: { speed: 2 },
      inputs: [{ role: "audio", ref: { asset } }],
    });
    expect(speed.outputs).toEqual([]);
    expect(speed.status).toBe("failed");
    expect(speed.error?.code).toBe("ffmpeg_unavailable");
  });
});
