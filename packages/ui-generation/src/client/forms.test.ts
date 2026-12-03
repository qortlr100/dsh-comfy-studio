import type { WireCatalogEntry } from "@cs/api/wire";
import type { ImageFacts, SpeechFacts } from "@cs/catalog/types";
import { describe, expect, it } from "vitest";
import {
  EMPTY_IMAGE_FORM,
  EMPTY_SPEECH_FORM,
  imageCall,
  imageChoices,
  imageReady,
  maxImageCount,
  maxReferenceImages,
  placeOf,
  pointCount,
  speechChoices,
  speechParams,
  speechReady,
} from "./forms.ts";

const speechFacts: SpeechFacts = {
  label: "Voice",
  model: "m",
  voices: [{ id: "alloy", label: "Alloy" }],
  formats: ["wav", "mp3"],
  defaultFormat: "wav",
  speedRange: [0.5, 2],
  supportsReferenceAudio: false,
};

const imageFacts: ImageFacts = {
  label: "Paint",
  defaultModel: "m",
  models: [{ id: "m", label: "M" }],
  sizes: ["auto"],
  qualities: ["auto"],
  backgrounds: ["auto"],
  formats: ["png"],
  defaultFormat: "png",
  maxCount: 8,
  supportsEdit: true,
  maxInputImages: 4,
};

function entry(
  primitive: string,
  target: string,
  facts: WireCatalogEntry["facts"],
): WireCatalogEntry {
  return { primitive, provider: "p", target, description: "", abilities: [], facts, problem: null };
}

describe("choices", () => {
  it("keeps only the entries of the primitive, and takes the only place without a pick", () => {
    const catalog = [
      entry("graph", "g", null),
      entry("speech", "a", speechFacts),
      entry("image", "b", imageFacts),
    ];
    const speech = speechChoices(catalog);
    expect(speech.map((choice) => choice.label)).toEqual(["Voice"]);
    expect(placeOf(speech, null)?.key).toEqual({ provider: "p", target: "a" });
    expect(imageChoices(catalog)).toHaveLength(1);
    expect(speechChoices(null)).toEqual([]);
  });

  it("asks for a pick when there are several, and falls back to the key for an entry with no facts", () => {
    const catalog = [entry("speech", "a", speechFacts), entry("speech", "b", null)];
    const choices = speechChoices(catalog);
    expect(placeOf(choices, null)).toBeNull();
    expect(placeOf(choices, choices[1]?.value ?? null)?.label).toBe("p/b");
    expect(choices[1]?.facts).toBeNull();
  });
});

describe("speech form", () => {
  const [place] = speechChoices([entry("speech", "a", speechFacts)]);
  if (place === undefined) throw new Error("no place");

  it("needs a line and a voice, and counts code points", () => {
    expect(speechReady(EMPTY_SPEECH_FORM, place)).toBe(false);
    expect(speechReady({ ...EMPTY_SPEECH_FORM, text: "hi", voice: "alloy" }, place)).toBe(true);
    expect(speechReady({ ...EMPTY_SPEECH_FORM, text: "hi", voice: " " }, place)).toBe(false);
    expect(pointCount("😀a")).toBe(2);
  });

  it("builds the params: the target, the optional values only when given", () => {
    const base = { ...EMPTY_SPEECH_FORM, text: "hi", voice: " alloy " };
    expect(speechParams(base, place)).toEqual({
      text: "hi",
      voice: "alloy",
      target: { provider: "p", target: "a" },
    });
    expect(
      speechParams({ ...base, speed: 1.5, format: "mp3", label: " L ", characters: ["c1"] }, place),
    ).toEqual({
      text: "hi",
      voice: "alloy",
      target: { provider: "p", target: "a" },
      speed: 1.5,
      format: "mp3",
      label: "L",
      characters: ["c1"],
    });
  });

  it("leaves the speed out for a place that cannot set it", () => {
    const [fixed] = speechChoices([entry("speech", "a", { ...speechFacts, speedRange: null })]);
    if (fixed === undefined) throw new Error("no place");
    expect(
      speechParams({ ...EMPTY_SPEECH_FORM, text: "hi", voice: "v", speed: 2 }, fixed),
    ).not.toHaveProperty("speed");
  });
});

describe("image form", () => {
  const [place] = imageChoices([entry("image", "b", imageFacts)]);
  if (place === undefined) throw new Error("no place");

  it("needs a prompt", () => {
    expect(imageReady(EMPTY_IMAGE_FORM, place)).toBe(false);
    expect(imageReady({ ...EMPTY_IMAGE_FORM, prompt: "a fox" }, place)).toBe(true);
  });

  it("caps the count and the reference images by the place and the limits", () => {
    expect(maxImageCount(imageFacts)).toBe(4);
    expect(maxImageCount(null)).toBe(1);
    expect(maxReferenceImages(imageFacts)).toBe(4);
    expect(maxReferenceImages({ ...imageFacts, supportsEdit: false })).toBe(0);
    expect(maxReferenceImages(null)).toBe(0);
  });

  it("builds params and inputs; a mask rides only with a reference image", () => {
    expect(imageCall({ ...EMPTY_IMAGE_FORM, prompt: "a fox", mask: "m1" }, place)).toEqual({
      params: { prompt: "a fox", target: { provider: "p", target: "b" } },
      inputs: [],
    });
    const call = imageCall(
      {
        ...EMPTY_IMAGE_FORM,
        prompt: "a fox",
        model: "m",
        size: "auto",
        format: "png",
        count: 9,
        images: ["a1", "a2"],
        mask: "m1",
        styles: ["s1"],
      },
      place,
    );
    expect(call.params).toMatchObject({
      model: "m",
      size: "auto",
      output_format: "png",
      count: 4,
      styles: ["s1"],
    });
    expect(call.inputs).toEqual([
      { role: "images", ref: "a1" },
      { role: "images", ref: "a2" },
      { role: "mask", ref: "m1" },
    ]);
  });

  it("sends no reference images to a place that does not edit", () => {
    const [plain] = imageChoices([entry("image", "b", { ...imageFacts, supportsEdit: false })]);
    if (plain === undefined) throw new Error("no place");
    expect(imageCall({ ...EMPTY_IMAGE_FORM, prompt: "x", images: ["a1"] }, plain).inputs).toEqual(
      [],
    );
  });
});
