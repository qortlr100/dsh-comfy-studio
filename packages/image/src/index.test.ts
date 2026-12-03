/**
 * End-to-end component tests for `@cs/image` (`CsImage`) mounted on the real project layer, asset library,
 * character/location/style/document components, and `csCatalog`: dynamic tool gating (`whileServing(["image"])`),
 * approval mode (`agent_run`), background queuing, multi-output pending image import, edit inputs (`images` +
 * PNG `mask`) & `<record>#<n>` pipelining, 4-kind lineage & `retake_of`/`replace: true` `stale` propagation,
 * per-target concurrency, `RequestRejected` -> `not_queued`, cancellation, and `OperationSpec` word-count bounds.
 */
import { join } from "node:path";
import CsAsset from "@cs/asset";
import CsCatalog from "@cs/catalog";
import { fakeImageEntry, makeImagePng } from "@cs/catalog/testing/fake-provider";
import CsCharacter from "@cs/character";
import CsDocument from "@cs/document";
import CsLocation from "@cs/location";
import CsProject, { OperationFailure, ProjectError } from "@cs/project";
import type { AssetId, ProjectId, RecordId } from "@cs/project/types";
import {
  agentOrigin,
  asError,
  defined,
  standIn,
  tempRoot,
  userOrigin,
} from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import CsStyle from "@cs/style";
import { Context } from "@deepseek-ai/cordis";
import { describe, expect, it, onTestFinished } from "vitest";
import CsImage from "./index.ts";
import { IMAGE_OPERATIONS, type ImageTargetsReport } from "./types.ts";

async function mount(options: { gpuPerTarget?: number } = {}) {
  const root = tempRoot();
  const ctx = new Context();
  onTestFinished(async () => {
    await ctx.fiber.dispose();
  });
  const services = provideChatServices(ctx);
  await ctx
    .plugin(CsProject, {
      projectsFolder: join(root, "projects"),
      cpuConcurrency: 2,
      gpuConcurrency: 1,
      gpuPerTargetConcurrency: options.gpuPerTarget ?? 1,
      gpuTotalConcurrency: 4,
      promptSectionOrder: 4900,
    })
    .await();
  await ctx.plugin(CsCatalog, { factsTimeoutMs: 1000 }).await();
  await ctx.plugin(CsAsset, { publicBaseUrl: "", maxUploadBytes: 1_000_000 }).await();
  await ctx.plugin(CsCharacter, {}).await();
  await ctx.plugin(CsLocation, {}).await();
  await ctx.plugin(CsStyle, {}).await();
  await ctx.plugin(CsDocument, {}).await();
  await ctx.plugin(CsImage, {}).await();
  const project: ProjectId = await chatProject(ctx.csProject, services, "Image", userOrigin());
  let seq = 0;
  return {
    root,
    ctx,
    services,
    project,
    csAsset: ctx.csAsset,
    csProject: ctx.csProject,
    csCatalog: ctx.csCatalog,
    assets: () => ctx.csProject.assets(),
    stageImage(
      name = "ref.png",
      mime = "image/png",
      targetProject: ProjectId = project,
      color?: readonly [number, number, number],
    ): AssetId {
      seq += 1;
      const bytes =
        mime === "image/jpeg"
          ? new Uint8Array([
              0xff,
              0xd8,
              0xff,
              0xe0,
              0x00,
              0x10,
              0x4a,
              0x46,
              0x49,
              0x46,
              seq & 0xff,
              0xff,
              0xd9,
            ])
          : makeImagePng(color ?? [(24 + seq * 37) % 256, 180, 96]);
      return ctx.csAsset.stage(targetProject, bytes, { mime, name });
    },
    stageText(name = "note.txt", targetProject: ProjectId = project): AssetId {
      return ctx.csAsset.stage(targetProject, new TextEncoder().encode("not an image"), {
        mime: "text/plain",
        name,
      });
    },
  };
}

describe("CsImage", () => {
  it("keeps image.targets and image.generate unregistered until an image catalog entry serves", async () => {
    const f = await mount();
    const names = (): string[] =>
      f.csProject
        .listOperations()
        .filter((spec) => spec.component === "image")
        .map((spec) => spec.name)
        .toSorted();

    expect(names()).toEqual([IMAGE_OPERATIONS.settings]);
    expect(
      f.csProject.listOperations().find((spec) => spec.name === IMAGE_OPERATIONS.settings),
    ).toMatchObject({ agent: "none", outsideHistory: true });

    const remove = f.csCatalog.register(fakeImageEntry({ target: "api-1" }));
    expect(names()).toEqual([
      IMAGE_OPERATIONS.generate,
      IMAGE_OPERATIONS.settings,
      IMAGE_OPERATIONS.targets,
    ]);
    // Only the generation makes results, for the call guards of the drama team.
    const stages = f.csProject
      .listOperations()
      .filter((spec) => spec.component === "image")
      .map((spec) => [spec.name, spec.pipelineStage]);
    expect(Object.fromEntries(stages)).toEqual({
      [IMAGE_OPERATIONS.generate]: "production",
      [IMAGE_OPERATIONS.settings]: undefined,
      [IMAGE_OPERATIONS.targets]: undefined,
    });

    remove();
    expect(names()).toEqual([IMAGE_OPERATIONS.settings]);
    expect(
      f.csProject.listOperations().find((spec) => spec.name === IMAGE_OPERATIONS.settings),
    ).toMatchObject({ agent: "none", outsideHistory: true });
  });

  it("proposes generation by default, imports pending PNG on acceptance, and runs multi-count immediately once agent_run=true", async () => {
    const f = await mount();
    const image = fakeImageEntry({
      target: "default",
      label: "OpenAI Image",
      revisedPrompt: "Enhanced harbor composition",
    });
    f.csCatalog.register(image);

    // 1. image.targets lists capabilities.
    const targetsRes = await f.csProject.run({
      ...agentOrigin(),
      project: f.project,
      operation: IMAGE_OPERATIONS.targets,
      params: {},
      inputs: [],
    });
    const targetsReport = standIn<ImageTargetsReport>(targetsRes.report);
    expect(targetsReport.targets).toHaveLength(1);
    expect(targetsReport.targets[0]).toMatchObject({
      provider: "fake-image",
      target: "default",
      label: "OpenAI Image",
      default_model: "gpt-image-1",
      supports_edit: true,
    });

    // 2. Agent calls image.generate while agent_run=false -> must use propose.
    const refused = asError(
      await f.csProject
        .run({
          ...agentOrigin(),
          project: f.project,
          operation: IMAGE_OPERATIONS.generate,
          params: { prompt: "Rainy harbor pier", label: "Harbor Key" },
          inputs: [],
        })
        .catch((err: unknown) => err),
      ProjectError,
    );
    expect(refused.message).toContain("proposes");

    const proposal = await f.csProject.propose({
      ...agentOrigin(),
      project: f.project,
      operation: IMAGE_OPERATIONS.generate,
      params: { prompt: "Rainy harbor pier", label: "Harbor Key" },
      inputs: [],
    });
    expect(proposal.operation).toBe("proj.propose");
    expect(f.csProject.getState(f.project).components.proj.proposals[proposal.id]).toBeDefined();
    expect(image.runs).toHaveLength(0);

    const accepted = await f.csProject.decideProposal(
      f.project,
      proposal.id,
      "accept",
      userOrigin(),
    );
    const queuedRecord = defined(accepted.result?.record);
    expect(["pending", "running", "done"]).toContain(queuedRecord.status);
    await f.csProject.wait(f.project, [queuedRecord.id]);
    const doneRecord = defined(f.csProject.getRecord(f.project, queuedRecord.id));
    expect(doneRecord.status).toBe("done");
    expect(doneRecord.outputs).toHaveLength(1);
    expect(doneRecord.report).toMatchObject({
      count: 1,
      format: "png",
      revised_prompts: ["Enhanced harbor composition"],
      output_names: ["Harbor Key.png"],
    });
    const outAsset = defined(doneRecord.outputs[0]);
    expect(f.assets().get(outAsset).mime).toBe("image/png");
    expect(f.assets().get(outAsset).name).toBe("Harbor Key.png");
    expect(f.csProject.getState(f.project).components.asset?.items[outAsset]?.review).toBe(
      "pending",
    );

    // 3. User enables immediate agent runs -> survives history undo; count=2 produces numbered pending assets.
    await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: IMAGE_OPERATIONS.settings,
      params: { agent_run: true },
      inputs: [],
    });
    await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: "doc.create",
      params: { name: "Temp Note", content: "undo me" },
      inputs: [],
    });
    await f.csProject.undo(f.project);
    expect(f.csProject.getState(f.project).components.image?.settings.agent_run).toBe(true);

    const immediate = await f.csProject.run({
      ...agentOrigin(),
      project: f.project,
      operation: IMAGE_OPERATIONS.generate,
      params: {
        prompt: "Neon alleyway",
        model: "gpt-image-1",
        size: "1024x1024",
        quality: "high",
        count: 2,
        label: "Alley Take",
      },
      inputs: [],
    });
    const immediateRec = defined(immediate.record);
    expect(["pending", "running"]).toContain(immediateRec.status);
    await f.csProject.wait(f.project, [immediateRec.id]);
    const finished = defined(f.csProject.getRecord(f.project, immediateRec.id));
    expect(finished.status).toBe("done");
    expect(finished.outputs).toHaveLength(2);
    expect(finished.report).toMatchObject({
      output_names: ["Alley Take-1.png", "Alley Take-2.png"],
    });
    expect(image.runs).toHaveLength(2);
    expect(image.runs[1]).toEqual({
      prompt: "Neon alleyway",
      model: "gpt-image-1",
      size: "1024x1024",
      quality: "high",
      count: 2,
    });
  });

  it("tracks 4-kind lineage and retake_of/replace stale propagation", async () => {
    const f = await mount();
    f.csCatalog.register(fakeImageEntry({ target: "default" }));

    const charId = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "char.create",
          params: { name: "Hana", appearance: "Navy trench coat" },
          inputs: [],
        })
      ).record,
    ).id;
    const locId = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "loc.create",
          params: { name: "Pier 7", lighting: "Sodium streetlamps" },
          inputs: [],
        })
      ).record,
    ).id;
    const styleId = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "style.create",
          params: { name: "Noir 35mm", color_palette: "Amber and teal" },
          inputs: [],
        })
      ).record,
    ).id;
    const docId = defined(
      (
        await f.csProject.run({
          ...userOrigin(),
          project: f.project,
          operation: "doc.create",
          params: { name: "EP01 Scene 1", content: "Hana waits at Pier 7." },
          inputs: [],
        })
      ).record,
    ).id;

    const first = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: IMAGE_OPERATIONS.generate,
      params: {
        prompt: "Hana on Pier 7 at night",
        characters: ["Hana"],
        locations: ["Pier 7"],
        styles: ["Noir 35mm"],
        source_docs: ["EP01 Scene 1"],
      },
      inputs: [],
    });
    const firstId = defined(first.record).id;
    await f.csProject.wait(f.project, [firstId]);

    const firstRec = defined(f.csProject.getRecord(f.project, firstId));
    expect(firstRec.inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "reference", ref: { character: charId, version: 1 } }),
        expect.objectContaining({ role: "reference", ref: { location: locId, version: 1 } }),
        expect.objectContaining({ role: "reference", ref: { style: styleId, version: 1 } }),
        expect.objectContaining({ role: "reference", ref: { document: docId, version: 1 } }),
      ]),
    );

    // Updating a referenced character supersedes v1 and marks first generation stale.
    await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: "char.update",
      params: { character: charId, changes: { appearance: "Silver raincoat" } },
      inputs: [],
    });
    expect(Object.hasOwn(f.csProject.getState(f.project).components.proj.stale, firstId)).toBe(
      true,
    );

    const retake = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: IMAGE_OPERATIONS.generate,
      params: {
        prompt: "Hana on Pier 7 in silver raincoat",
        retake_of: firstId,
        replace: true,
      },
      inputs: [],
    });
    const retakeId = defined(retake.record).id;
    await f.csProject.wait(f.project, [retakeId]);
    const retakeRec = defined(f.csProject.getRecord(f.project, retakeId));
    expect(retakeRec.based_on).toBe(firstId);
    expect(retakeRec.supersedes).toEqual([firstId]);
    expect(f.csProject.getState(f.project).components.proj.superseded[firstId]).toBe(retakeId);
  });

  it("validates edit images/PNG mask in precondition and supports pending <record>#<n> pipelining", async () => {
    const f = await mount();
    const editEntry = fakeImageEntry({ target: "edit-capable", supportsEdit: true });
    f.csCatalog.register(editEntry);

    const srcImg = f.stageImage("source.png", "image/png");
    const maskImg = f.stageImage("mask.png", "image/png");
    const jpegMask = f.stageImage("mask.jpg", "image/jpeg");
    const badText = f.stageText("notes.txt");
    for (const asset of [srcImg, maskImg, jpegMask, badText]) {
      await f.csProject.run({
        ...userOrigin(),
        project: f.project,
        operation: "asset.import",
        params: {},
        inputs: [{ role: "file", ref: { asset } }],
      });
    }

    // Valid edit with images + PNG mask passes and forwards asset IDs to provider.
    const editRun = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: IMAGE_OPERATIONS.generate,
      params: { prompt: "Add umbrella in masked region" },
      inputs: [
        { role: "images", ref: { asset: srcImg } },
        { role: "mask", ref: { asset: maskImg } },
      ],
    });
    const editId = defined(editRun.record).id;
    await f.csProject.wait(f.project, [editId]);
    expect(defined(f.csProject.getRecord(f.project, editId)).status).toBe("done");
    expect(editEntry.uploads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ asset: srcImg, role: "image" }),
        expect.objectContaining({ asset: maskImg, role: "mask" }),
      ]),
    );

    const before = f.csProject.listRecords(f.project).length;

    // Non-PNG mask rejected before recording.
    await expect(
      f.csProject.run({
        ...userOrigin(),
        project: f.project,
        operation: IMAGE_OPERATIONS.generate,
        params: { prompt: "Bad JPEG mask" },
        inputs: [
          { role: "images", ref: { asset: srcImg } },
          { role: "mask", ref: { asset: jpegMask } },
        ],
      }),
    ).rejects.toThrow(ProjectError);

    // Non-image source rejected before recording.
    await expect(
      f.csProject.run({
        ...userOrigin(),
        project: f.project,
        operation: IMAGE_OPERATIONS.generate,
        params: { prompt: "Bad text input" },
        inputs: [{ role: "images", ref: { asset: badText } }],
      }),
    ).rejects.toThrow(ProjectError);

    // Foreign-project asset rejected before recording.
    const otherProject = await chatProject(f.csProject, f.services, "Other", userOrigin(), "s2");
    const foreignImg = f.stageImage("foreign.png", "image/png", otherProject);
    await f.csProject.run({
      ...userOrigin({ session: null }),
      project: otherProject,
      operation: "asset.import",
      params: {},
      inputs: [{ role: "file", ref: { asset: foreignImg } }],
    });
    await expect(
      f.csProject.run({
        ...userOrigin(),
        project: f.project,
        operation: IMAGE_OPERATIONS.generate,
        params: { prompt: "Foreign image" },
        inputs: [{ role: "images", ref: { asset: foreignImg } }],
      }),
    ).rejects.toThrow(ProjectError);
    expect(f.csProject.listRecords(f.project)).toHaveLength(before);

    // Pending <record>#<n> output pipelining waits on producer before running edit.
    const deferred = Promise.withResolvers<void>();
    f.csCatalog.register(fakeImageEntry({ target: "slow", hold: deferred.promise }));
    const producer = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: IMAGE_OPERATIONS.generate,
      params: { prompt: "Base scene", target: { provider: "fake-image", target: "slow" } },
      inputs: [],
    });
    const producerId: RecordId = defined(producer.record).id;
    const consumer = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: IMAGE_OPERATIONS.generate,
      params: {
        prompt: "Edit base scene",
        target: { provider: "fake-image", target: "edit-capable" },
      },
      inputs: [{ role: "images", ref: { record: producerId, output: 0 } }],
    });
    const consumerId = defined(consumer.record).id;
    deferred.resolve();
    await f.csProject.wait(f.project, [producerId, consumerId]);
    expect(defined(f.csProject.getRecord(f.project, consumerId)).status).toBe("done");
  });

  it("maps RequestRejected to not_queued, run errors to run_failed, and aborts to cancelled", async () => {
    const f = await mount();
    f.csCatalog.register(
      fakeImageEntry({ target: "rej", rejected: ["prompt rejected by safety system"] }),
    );
    f.csCatalog.register(fakeImageEntry({ target: "fail", failure: "image backend crashed" }));
    const hold = Promise.withResolvers<void>();
    f.csCatalog.register(fakeImageEntry({ target: "slow", hold: hold.promise }));

    const r1 = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: IMAGE_OPERATIONS.generate,
      params: { prompt: "Blocked", target: { provider: "fake-image", target: "rej" } },
      inputs: [],
    });
    const r2 = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: IMAGE_OPERATIONS.generate,
      params: { prompt: "Crash", target: { provider: "fake-image", target: "fail" } },
      inputs: [],
    });
    const r3 = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: IMAGE_OPERATIONS.generate,
      params: { prompt: "Cancel me", target: { provider: "fake-image", target: "slow" } },
      inputs: [],
    });
    const id3 = defined(r3.record).id;
    await f.csProject.cancel(f.project, id3, userOrigin());
    hold.resolve();

    await f.csProject.wait(f.project, [defined(r1.record).id, defined(r2.record).id, id3]);
    expect(f.csProject.getRecord(f.project, defined(r1.record).id)).toMatchObject({
      status: "failed",
      error: { code: "not_queued" },
      outputs: [],
    });
    expect(f.csProject.getRecord(f.project, defined(r2.record).id)).toMatchObject({
      status: "failed",
      error: { code: "run_failed" },
      outputs: [],
    });
    expect(f.csProject.getRecord(f.project, id3)?.status).toBe("cancelled");
  });

  it("requires explicit target when multiple image targets serve and bounds OperationSpec descriptions", async () => {
    const f = await mount();
    f.csCatalog.register(fakeImageEntry({ target: "one" }));
    f.csCatalog.register(fakeImageEntry({ target: "two" }));
    await expect(
      f.csProject.run({
        ...userOrigin(),
        project: f.project,
        operation: IMAGE_OPERATIONS.generate,
        params: { prompt: "Ambiguous target" },
        inputs: [],
      }),
    ).rejects.toThrow(ProjectError);

    for (const spec of f.csProject.listOperations().filter((s) => s.component === "image")) {
      expect(spec.description.split(/\s+/).length).toBeLessThanOrEqual(110);
    }
    expect(OperationFailure).toBeDefined();
  });
});
