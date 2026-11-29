/**
 * The render settings: defaults, every limit at, below and above its edge, odd sides for mp4, the frame range rules,
 * the png frame limit, the default output, and the worker's form of the settings.
 */
import { ProjectError } from "@cs/project";
import { describe, expect, it } from "vitest";
import { normalize, scriptProblem, toWorker } from "./settings.ts";
import { BLENDER_LIMITS, type RenderParams } from "./types.ts";

const SCRIPT = { script: "import bpy" };

/** Expect `params` to be refused with a message that contains `text`. */
function refused(params: RenderParams, text: string, hasBlend = false): void {
  let caught: unknown = null;
  try {
    normalize(params, hasBlend);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ProjectError);
  expect(caught).toMatchObject({ code: "invalid_params" });
  expect(String(caught)).toContain(text);
}

describe("normalize", () => {
  it("fills the defaults", () => {
    expect(normalize(SCRIPT, false)).toEqual({
      frame_start: 1,
      frame_end: 48,
      fps: 24,
      width: 1280,
      height: 720,
      samples: 32,
      output: "mp4",
      engine: null,
      device: null,
    });
    // With a blend and no range, the file's own range, as a video.
    expect(normalize({}, true)).toMatchObject({
      frame_start: null,
      frame_end: null,
      output: "mp4",
    });
    expect(normalize({ frame_start: 5, frame_end: 5 }, true)).toMatchObject({ output: "png" });
  });

  it("needs a script or a blend", () => {
    refused({}, "`script` or a `blend`");
    refused({ script: "   \n" }, "`script` or a `blend`");
    expect(normalize({ script: "" }, true).output).toBe("mp4");
  });

  it("takes a range given together, in order, within the limits", () => {
    refused({ ...SCRIPT, frame_start: 1 }, "together");
    refused({ ...SCRIPT, frame_end: 1 }, "together");
    refused({ ...SCRIPT, frame_start: 5, frame_end: 4 }, "before");
    refused({ ...SCRIPT, frame_start: -1, frame_end: 4 }, "'frame_start'");
    refused({ ...SCRIPT, frame_start: 1.5, frame_end: 4 }, "whole number");
    const max = BLENDER_LIMITS.maxFrame;
    expect(normalize({ ...SCRIPT, frame_start: max, frame_end: max }, false)).toMatchObject({
      frame_start: max,
      frame_end: max,
    });
    refused({ ...SCRIPT, frame_start: max + 1, frame_end: max + 1 }, "'frame_start'");
    expect(normalize({ ...SCRIPT, frame_start: 0, frame_end: 0 }, false).frame_start).toBe(0);
    const frames = BLENDER_LIMITS.frames;
    expect(normalize({ ...SCRIPT, frame_start: 1, frame_end: frames }, false).frame_end).toBe(
      frames,
    );
    refused(
      { ...SCRIPT, frame_start: 1, frame_end: frames + 1 },
      `at most ${String(frames)} frames`,
    );
  });

  it("chooses png for one frame and mp4 otherwise, and limits png frames", () => {
    expect(normalize({ ...SCRIPT, frame_start: 3, frame_end: 3 }, false).output).toBe("png");
    expect(normalize({ ...SCRIPT, frame_start: 3, frame_end: 4 }, false).output).toBe("mp4");
    expect(
      normalize({ ...SCRIPT, frame_start: 3, frame_end: 3, output: "mp4" }, false).output,
    ).toBe("mp4");
    const png = BLENDER_LIMITS.pngFrames;
    expect(
      normalize({ ...SCRIPT, frame_start: 1, frame_end: png, output: "png" }, false).output,
    ).toBe("png");
    refused(
      { ...SCRIPT, frame_start: 1, frame_end: png + 1, output: "png" },
      "one image per frame",
    );
    refused({ ...SCRIPT, output: "png" }, "one image per frame");
    refused({ output: "png" }, "frame_start", true);
  });

  it("limits fps and samples at their edges", () => {
    for (const [name, min, max] of [
      ["fps", BLENDER_LIMITS.minFps, BLENDER_LIMITS.maxFps],
      ["samples", BLENDER_LIMITS.minSamples, BLENDER_LIMITS.maxSamples],
    ] as const) {
      expect(normalize({ ...SCRIPT, [name]: min }, false)[name]).toBe(min);
      expect(normalize({ ...SCRIPT, [name]: max }, false)[name]).toBe(max);
      refused({ ...SCRIPT, [name]: min - 1 }, `'${name}'`);
      refused({ ...SCRIPT, [name]: max + 1 }, `'${name}'`);
      refused({ ...SCRIPT, [name]: min + 0.5 }, "whole number");
    }
  });

  it("limits the sides whatever the orientation", () => {
    const { longSide, shortSide, minSide } = BLENDER_LIMITS;
    expect(normalize({ ...SCRIPT, width: longSide, height: shortSide }, false)).toMatchObject({
      width: longSide,
      height: shortSide,
    });
    expect(normalize({ ...SCRIPT, width: shortSide, height: longSide }, false)).toMatchObject({
      width: shortSide,
      height: longSide,
    });
    refused({ ...SCRIPT, width: longSide + 2, height: shortSide }, "longer side");
    refused({ ...SCRIPT, width: shortSide, height: longSide + 2 }, "longer side");
    refused({ ...SCRIPT, width: shortSide + 2, height: shortSide + 2 }, "shorter side");
    expect(normalize({ ...SCRIPT, width: minSide, height: minSide }, false).width).toBe(minSide);
    refused({ ...SCRIPT, width: minSide - 1, height: 100 }, "'width'");
    refused({ ...SCRIPT, width: 100, height: minSide - 1 }, "'height'");
    refused({ ...SCRIPT, width: 640.5 }, "whole number");
  });

  it("rounds odd sides down to even for mp4 only", () => {
    expect(normalize({ ...SCRIPT, width: 1279, height: 719 }, false)).toMatchObject({
      width: 1278,
      height: 718,
    });
    expect(normalize({ ...SCRIPT, width: 17, height: 17 }, false)).toMatchObject({
      width: 16,
      height: 16,
    });
    expect(
      normalize({ ...SCRIPT, width: 1279, height: 719, frame_start: 1, frame_end: 1 }, false),
    ).toMatchObject({ width: 1279, height: 719, output: "png" });
  });

  it("checks the script's size, and with the header", () => {
    const limit = BLENDER_LIMITS.scriptBytes;
    expect(normalize({ script: "#".repeat(limit) }, false).output).toBe("mp4");
    refused({ script: "#".repeat(limit + 1) }, "UTF-8 bytes");
    // Multi-byte characters count as bytes.
    refused({ script: "한".repeat(Math.ceil(limit / 3) + 1) }, "UTF-8 bytes");
    expect(scriptProblem("#".repeat(limit))).toBeNull();
    expect(scriptProblem("#".repeat(limit + 1))).toContain("with the generated header");
  });
});

describe("toWorker", () => {
  it("maps the engine and the device, and leaves out what is null", () => {
    expect(
      toWorker(
        normalize(
          { ...SCRIPT, engine: "cycles", device: "gpu", frame_start: 2, frame_end: 9, fps: 30 },
          false,
        ),
      ),
    ).toEqual({
      fps: 30,
      width: 1280,
      height: 720,
      samples: 32,
      frameStart: 2,
      frameEnd: 9,
      output: "mp4",
      engine: "CYCLES",
      device: "GPU",
      timeoutSeconds: BLENDER_LIMITS.jobSeconds,
    });
    expect(toWorker(normalize({ engine: "eevee", device: "cpu" }, true))).toEqual({
      fps: 24,
      width: 1280,
      height: 720,
      samples: 32,
      output: "mp4",
      engine: "BLENDER_EEVEE",
      device: "CPU",
      timeoutSeconds: BLENDER_LIMITS.jobSeconds,
    });
    const plain = toWorker(normalize(SCRIPT, false));
    expect("engine" in plain).toBe(false);
    expect("device" in plain).toBe(false);
  });
});
