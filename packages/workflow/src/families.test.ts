/**
 * Telling the model families of a graph's files: which files count, metadata first and the file name when it does not
 * come, the limits on the reads, and the lines of the warnings. All file names are made up.
 */
import type { ApiGraph } from "@cs/comfy/workflow";
import { familyWarnings } from "@cs/comfy/family-checks";
import { describe, expect, it, vi } from "vitest";
import { familyFileUses, modelFileFamilies, tellFamilies, warningLines } from "./families.ts";
import { sampleGraph } from "./testing/graphs.ts";

/** @returns the sample graph loading `ckpt` with a LoRA `lora`, at CFG 7. */
function graphWith(ckpt: string, lora: string): ApiGraph {
  const graph = sampleGraph();
  graph["4"] = { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: ckpt } };
  graph["20"] = {
    class_type: "LoraLoader",
    inputs: {
      lora_name: lora,
      model: ["4", 0],
      clip: ["4", 1],
      strength_model: 1,
      strength_clip: 1,
    },
  };
  const sampler = graph["3"];
  if (sampler !== undefined) sampler.inputs["cfg"] = 7;
  return graph;
}

describe("familyFileUses", () => {
  it("lists the base models and LoRAs a graph loads, in node order, and no other model files", () => {
    const graph = graphWith("cs-test-base.safetensors", "cs-test-style.safetensors");
    graph["30"] = { class_type: "VAELoader", inputs: { vae_name: "cs-test-vae.safetensors" } };
    expect(familyFileUses(graph)).toEqual([
      { nodeId: "4", input: "ckpt_name", folder: "checkpoints", file: "cs-test-base.safetensors" },
      { nodeId: "20", input: "lora_name", folder: "loras", file: "cs-test-style.safetensors" },
    ]);
  });
});

describe("tellFamilies", () => {
  it("tells families by file name when the place gives no metadata", async () => {
    const graph = graphWith("cs-test-flux1-made-up.safetensors", "cs-test-style.safetensors");
    const found = await tellFamilies([graph], null, { maxFiles: 12, waitMs: 1000 });
    expect(found.metadata).toBe("none");
    expect(found.itemsOf(graph).map((item) => [item.file, item.familyId, item.evidence])).toEqual([
      ["cs-test-flux1-made-up.safetensors", "flux1", "filename"],
      ["cs-test-style.safetensors", null, "unknown"],
    ]);
    expect(found.resolver("checkpoints", "cs-test-flux1-made-up.safetensors")?.family.id).toBe(
      "flux1",
    );
    expect(warningLines(familyWarnings(graph, found.resolver))).toContain(
      "node 3.cfg: FLUX.1 계열의 권장 CFG는 1 이하입니다 (받은 값 7)",
    );
  });

  it("prefers the metadata, keeps a LoRA's trigger words, and asks once per distinct file", async () => {
    const graph = graphWith("cs-test-base.safetensors", "cs-test-style.safetensors");
    const read = vi.fn((folder: string, file: string) =>
      Promise.resolve(
        file === "cs-test-style.safetensors"
          ? {
              ss_base_model_version: "sdxl_base_v1-0",
              ss_tag_frequency: '{"set":{"cstestword":3}}',
            }
          : null,
      ),
    );
    const found = await tellFamilies([graph, graph], read, { maxFiles: 12, waitMs: 1000 });
    expect(read).toHaveBeenCalledTimes(2);
    expect(found.metadata).toBe("all");
    const lora = found.itemsOf(graph).find((item) => item.nodeId === "20");
    expect(lora).toMatchObject({ evidence: "metadata", familyId: "sdxl" });
    expect(lora?.triggerWords).toContain("cstestword");
  });

  it("gives up on metadata that does not come in time, and on reads past the limit", async () => {
    const graph = graphWith("cs-test-sdxl-made-up.safetensors", "cs-test-flux1-lora.safetensors");
    const read = vi.fn(() => new Promise<null>(() => undefined));
    const late = await tellFamilies([graph], read, { maxFiles: 1, waitMs: 20 });
    expect(read).toHaveBeenCalledTimes(1);
    expect(late.metadata).toBe("some");
    expect(late.itemsOf(graph).map((item) => item.evidence)).toEqual(["filename", "filename"]);

    const failing = await tellFamilies([graph], () => Promise.reject(new Error("down")), {
      maxFiles: 12,
      waitMs: 1000,
    });
    expect(failing.metadata).toBe("some");
    expect(failing.itemsOf(graph)[0]?.familyId).toBe("sdxl");
  });

  it("stops waiting when the signal aborts", async () => {
    const graph = graphWith("cs-test-base.safetensors", "cs-test-style.safetensors");
    const controller = new AbortController();
    controller.abort();
    const found = await tellFamilies([graph], () => new Promise<null>(() => undefined), {
      maxFiles: 12,
      waitMs: 60_000,
      signal: controller.signal,
    });
    expect(found.metadata).toBe("some");
  });
});

describe("modelFileFamilies", () => {
  it("names the family and puts the file name on one line", async () => {
    const graph = graphWith("cs-test-flux1\nmade-up.safetensors", "cs-test-style.safetensors");
    const found = await tellFamilies([graph], null, { maxFiles: 0, waitMs: 0 });
    expect(modelFileFamilies(found.itemsOf(graph))).toEqual([
      {
        node: "4",
        input: "ckpt_name",
        file: "cs-test-flux1 made-up.safetensors",
        family: "flux1",
        family_name: "FLUX.1",
        evidence: "filename",
      },
      {
        node: "20",
        input: "lora_name",
        file: "cs-test-style.safetensors",
        family: null,
        family_name: null,
        evidence: "unknown",
      },
    ]);
  });
});
