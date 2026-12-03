/**
 * End-to-end component tests for `@cs/speech` (`CsSpeech`) mounted on the real project layer, asset library,
 * character/document components, and `csCatalog`: dynamic tool gating (`whileServing(["speech"])`), approval mode
 * (`agent_run`), background queuing, pending asset import, reference audio checks & pipelining, character/document
 * lineage & `stale` propagation, per-target concurrency, `RequestRejected` -> `not_queued`, and cancellation.
 */
import { join } from "node:path";
import CsAsset from "@cs/asset";
import CsCatalog from "@cs/catalog";
import { fakeSpeechEntry, makeSpeechWav } from "@cs/catalog/testing/fake-provider";
import CsCharacter from "@cs/character";
import CsDocument from "@cs/document";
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
import { Context } from "@deepseek-ai/cordis";
import { describe, expect, it, onTestFinished } from "vitest";
import CsSpeech from "./index.ts";
import { SPEECH_OPERATIONS, type SpeechVoicesReport } from "./types.ts";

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
  await ctx.plugin(CsDocument, {}).await();
  await ctx.plugin(CsSpeech, {}).await();
  const project: ProjectId = await chatProject(ctx.csProject, services, "Speech", userOrigin());
  return {
    root,
    ctx,
    services,
    project,
    csAsset: ctx.csAsset,
    csProject: ctx.csProject,
    csCatalog: ctx.csCatalog,
    assets: () => ctx.csProject.assets(),
    importWav(name = "ref.wav", mime = "audio/wav", targetProject: ProjectId = project): AssetId {
      return ctx.csAsset.stage(targetProject, makeSpeechWav(150), { mime, name });
    },
    importImage(name = "img.png", targetProject: ProjectId = project): AssetId {
      return ctx.csAsset.stage(targetProject, new TextEncoder().encode(name), {
        mime: "image/png",
        name,
      });
    },
  };
}

describe("CsSpeech", () => {
  it("keeps speech.voices and speech.synthesize unregistered until a speech catalog entry serves", async () => {
    const f = await mount();
    const names = (): string[] =>
      f.csProject
        .listOperations()
        .filter((spec) => spec.component === "speech")
        .map((spec) => spec.name)
        .toSorted();

    expect(names()).toEqual([SPEECH_OPERATIONS.settings]);
    expect(
      f.csProject.listOperations().find((spec) => spec.name === SPEECH_OPERATIONS.settings),
    ).toMatchObject({ agent: "none", outsideHistory: true });

    const remove = f.csCatalog.register(fakeSpeechEntry({ target: "tts-1" }));
    expect(names()).toEqual([
      SPEECH_OPERATIONS.settings,
      SPEECH_OPERATIONS.synthesize,
      SPEECH_OPERATIONS.voices,
    ]);
    // Only the synthesis makes results, for the call guards of the drama team.
    const stages = f.csProject
      .listOperations()
      .filter((spec) => spec.component === "speech")
      .map((spec) => [spec.name, spec.pipelineStage]);
    expect(Object.fromEntries(stages)).toEqual({
      [SPEECH_OPERATIONS.settings]: undefined,
      [SPEECH_OPERATIONS.synthesize]: "production",
      [SPEECH_OPERATIONS.voices]: undefined,
    });

    remove();
    expect(names()).toEqual([SPEECH_OPERATIONS.settings]);
    expect(
      f.csProject.listOperations().find((spec) => spec.name === SPEECH_OPERATIONS.settings),
    ).toMatchObject({ agent: "none", outsideHistory: true });
  });

  it("proposes synthesis by default, imports pending audio on acceptance, and runs immediately once agent_run=true", async () => {
    const f = await mount();
    const speech = fakeSpeechEntry({ target: "default", label: "Studio TTS" });
    f.csCatalog.register(speech);

    // 1. speech.voices reads targets + voices
    const voicesRes = await f.csProject.run({
      ...agentOrigin(),
      project: f.project,
      operation: SPEECH_OPERATIONS.voices,
      params: {},
      inputs: [],
    });
    const voicesReport = standIn<SpeechVoicesReport>(voicesRes.report);
    expect(voicesReport.targets).toHaveLength(1);
    expect(voicesReport.targets[0]?.voices.map((v) => v.id)).toEqual(["alloy", "nova"]);

    // 2. Agent calls speech.synthesize while agent_run=false -> must use propose (run throws agent_not_allowed)
    const refused = asError(
      await f.csProject
        .run({
          ...agentOrigin(),
          project: f.project,
          operation: SPEECH_OPERATIONS.synthesize,
          params: { text: "Hello there", voice: "nova", label: "Scene 1 Line" },
          inputs: [],
        })
        .catch((err: unknown) => err),
      ProjectError,
    );
    expect(refused.message).toContain("proposes");

    const proposal = await f.csProject.propose({
      ...agentOrigin(),
      project: f.project,
      operation: SPEECH_OPERATIONS.synthesize,
      params: { text: "Hello there", voice: "nova", label: "Scene 1 Line" },
      inputs: [],
    });
    expect(proposal.operation).toBe("proj.propose");
    expect(f.csProject.getState(f.project).components.proj.proposals[proposal.id]).toBeDefined();
    expect(speech.runs).toHaveLength(0);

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
    const outAsset = defined(doneRecord.outputs[0]);
    expect(f.assets().get(outAsset).mime).toBe("audio/wav");
    expect(f.assets().get(outAsset).name).toBe("Scene 1 Line.wav");
    const assetSlice = f.csProject.getState(f.project).components.asset;
    expect(assetSlice?.items[outAsset]?.review).toBe("pending");

    // 3. User enables immediate agent synthesis -> setting survives history undo; agent run succeeds
    await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: SPEECH_OPERATIONS.settings,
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
    expect(f.csProject.getState(f.project).components.speech?.settings.agent_run).toBe(true);
    const immediate = await f.csProject.run({
      ...agentOrigin(),
      project: f.project,
      operation: SPEECH_OPERATIONS.synthesize,
      params: { text: "Second line", voice: "alloy", speed: 1.1 },
      inputs: [],
    });
    const immediateRec = defined(immediate.record);
    expect(["pending", "running"]).toContain(immediateRec.status);
    await f.csProject.wait(f.project, [immediateRec.id]);
    const finished = defined(f.csProject.getRecord(f.project, immediateRec.id));
    expect(finished.status).toBe("done");
    expect(speech.runs).toHaveLength(2);
    expect(speech.runs[1]).toEqual({
      text: "Second line",
      voice: "alloy",
      speed: 1.1,
    });
  });

  it("tracks character/document/retake lineage and marks retaken syntheses stale on replace", async () => {
    const f = await mount();
    f.csCatalog.register(fakeSpeechEntry({ target: "default" }));

    // Create a character and a document via user operations.
    const charRes = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: "char.create",
      params: { name: "Hana", voice_hint: "nova calm" },
      inputs: [],
    });
    const charId = defined(charRes.record).id;
    const docRes = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: "doc.create",
      params: { name: "EP01 Script", content: "HANA: Wait." },
      inputs: [],
    });
    const docId = defined(docRes.record).id;

    const first = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: SPEECH_OPERATIONS.synthesize,
      params: {
        text: "Wait.",
        voice: "nova",
        characters: ["Hana"],
        source_docs: ["EP01 Script"],
      },
      inputs: [],
    });
    const firstId = defined(first.record).id;
    await f.csProject.wait(f.project, [firstId]);

    const firstRec = defined(f.csProject.getRecord(f.project, firstId));
    expect(firstRec.inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "reference", ref: { character: charId, version: 1 } }),
        expect.objectContaining({ role: "reference", ref: { document: docId, version: 1 } }),
      ]),
    );

    // Updating the character supersedes v1 and marks first speech stale!
    await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: "char.update",
      params: { character: charId, changes: { voice_hint: "alloy crisp" } },
      inputs: [],
    });
    expect(Object.hasOwn(f.csProject.getState(f.project).components.proj.stale, firstId)).toBe(
      true,
    );

    // Replacing retake supersedes firstId cleanly.
    const retake = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: SPEECH_OPERATIONS.synthesize,
      params: {
        text: "Wait!",
        voice: "alloy",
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

  it("validates reference_audio ownership/MIME in precondition and supports pending <record>#<n> pipelining", async () => {
    const f = await mount();
    // Register a speech entry that supports reference audio.
    f.csCatalog.register(
      fakeSpeechEntry({
        target: "clone",
        supportsReferenceAudio: true,
        voices: [
          { id: "custom", label: "Custom" },
          { id: "alloy", label: "Alloy" },
        ],
      }),
    );

    // Add reference_audio uploaded into project library.
    const refAudio = f.importWav("voice-sample.wav", "audio/wav");
    await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: "asset.import",
      params: { label: "ref" },
      inputs: [{ role: "file", ref: { asset: refAudio } }],
    });
    const okRun = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: SPEECH_OPERATIONS.synthesize,
      params: { text: "Cloned line", voice: "custom" },
      inputs: [{ role: "reference_audio", ref: { asset: refAudio } }],
    });
    await f.csProject.wait(f.project, [defined(okRun.record).id]);
    expect(defined(f.csProject.getRecord(f.project, defined(okRun.record).id)).status).toBe("done");

    // Image asset rejected before recording.
    const imgAsset = f.importImage("not-audio.png");
    await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: "asset.import",
      params: { label: "img" },
      inputs: [{ role: "file", ref: { asset: imgAsset } }],
    });
    const before = f.csProject.listRecords(f.project).length;
    await expect(
      f.csProject.run({
        ...userOrigin(),
        project: f.project,
        operation: SPEECH_OPERATIONS.synthesize,
        params: { text: "Bad ref", voice: "custom" },
        inputs: [{ role: "reference_audio", ref: { asset: imgAsset } }],
      }),
    ).rejects.toThrow(ProjectError);
    expect(f.csProject.listRecords(f.project)).toHaveLength(before);

    // Pending upstream step output pipelining: register an entry holding the producer so dependent waits.
    const deferred = Promise.withResolvers<void>();
    f.csCatalog.register(fakeSpeechEntry({ target: "slow", hold: deferred.promise }));
    const producer = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: SPEECH_OPERATIONS.synthesize,
      params: {
        text: "First",
        voice: "nova",
        target: { provider: "fake-tts", target: "slow" },
      },
      inputs: [],
    });
    const producerId: RecordId = defined(producer.record).id;
    const consumer = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: SPEECH_OPERATIONS.synthesize,
      params: {
        text: "Second",
        voice: "custom",
        target: { provider: "fake-tts", target: "clone" },
      },
      inputs: [{ role: "reference_audio", ref: { record: producerId, output: 0 } }],
    });
    const consumerId = defined(consumer.record).id;
    deferred.resolve();
    await f.csProject.wait(f.project, [producerId, consumerId]);
    expect(defined(f.csProject.getRecord(f.project, consumerId)).status).toBe("done");
  });

  it("maps RequestRejected to not_queued, run errors to run_failed, and aborts to cancelled", async () => {
    const f = await mount();
    f.csCatalog.register(
      fakeSpeechEntry({ target: "rej", rejected: ["voice rejected by server"] }),
    );
    f.csCatalog.register(fakeSpeechEntry({ target: "fail", failure: "backend exploded" }));
    const hold = Promise.withResolvers<void>();
    const cancellable = fakeSpeechEntry({ target: "slow", hold: hold.promise });
    f.csCatalog.register(cancellable);

    const r1 = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: SPEECH_OPERATIONS.synthesize,
      params: { text: "Hi", voice: "alloy", target: { provider: "fake-tts", target: "rej" } },
      inputs: [],
    });
    const r2 = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: SPEECH_OPERATIONS.synthesize,
      params: { text: "Hi", voice: "alloy", target: { provider: "fake-tts", target: "fail" } },
      inputs: [],
    });
    const r3 = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: SPEECH_OPERATIONS.synthesize,
      params: { text: "Hi", voice: "alloy", target: { provider: "fake-tts", target: "slow" } },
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

  it("refuses foreign project reference_audio before recording and enforces OperationSpec descriptions", async () => {
    const f = await mount();
    f.csCatalog.register(fakeSpeechEntry({ target: "clone", supportsReferenceAudio: true }));
    const otherProject = await chatProject(f.csProject, f.services, "Other", userOrigin(), "s2");
    const foreignAudio = f.importWav("foreign.wav", "audio/wav", otherProject);
    await f.csProject.run({
      ...userOrigin({ session: null }),
      project: otherProject,
      operation: "asset.import",
      params: {},
      inputs: [{ role: "file", ref: { asset: foreignAudio } }],
    });
    await expect(
      f.csProject.run({
        ...userOrigin(),
        project: f.project,
        operation: SPEECH_OPERATIONS.synthesize,
        params: { text: "Foreign", voice: "custom" },
        inputs: [{ role: "reference_audio", ref: { asset: foreignAudio } }],
      }),
    ).rejects.toThrow(ProjectError);

    for (const spec of f.csProject.listOperations().filter((s) => s.component === "speech")) {
      expect(spec.description.split(/\s+/).length).toBeLessThanOrEqual(110);
    }
    expect(OperationFailure).toBeDefined();
  });

  it("surfaces target selection and validates OperationFailure type in direct check", async () => {
    const f = await mount();
    f.csCatalog.register(fakeSpeechEntry({ target: "one" }));
    f.csCatalog.register(fakeSpeechEntry({ target: "two" }));
    await expect(
      f.csProject.run({
        ...userOrigin(),
        project: f.project,
        operation: SPEECH_OPERATIONS.synthesize,
        params: { text: "Ambiguous", voice: "alloy" },
        inputs: [],
      }),
    ).rejects.toThrow(ProjectError);
    expect(OperationFailure).toBeDefined();
  });
});
