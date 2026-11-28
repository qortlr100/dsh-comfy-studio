import { describe, expect, it } from "vitest";
import { frameTimes, imageSize, parseViewParams } from "./view.ts";

describe("frameTimes", () => {
  it("takes the middle of each equal part", () => {
    expect(frameTimes(0, 12, 6)).toEqual([1, 3, 5, 7, 9, 11]);
    expect(frameTimes(10, 20, 2)).toEqual([12.5, 17.5]);
  });

  it("gives one frame in the middle of the span", () => {
    expect(frameTimes(0, 3, 1)).toEqual([1.5]);
  });

  it("rounds to milliseconds", () => {
    expect(frameTimes(0, 4, 3)).toEqual([0.667, 2, 3.333]);
  });
});

describe("imageSize", () => {
  it("reads a PNG header", () => {
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(png.buffer);
    view.setUint32(8, 13);
    view.setUint32(12, 0x49484452);
    view.setUint32(16, 320);
    view.setUint32(20, 200);
    expect(imageSize(png)).toEqual({ width: 320, height: 200 });
  });

  it("reads a JPEG frame header after another segment", () => {
    const jpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x64,
      0x00, 0xc8, 0x01, 0x01, 0x11, 0x00,
    ]);
    expect(imageSize(jpeg)).toEqual({ width: 200, height: 100 });
  });

  it("is null for anything else", () => {
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(imageSize(new Uint8Array([0xff, 0xd8, 0x00, 0x00]))).toBeNull();
  });
});

describe("parseViewParams", () => {
  it("accepts the documented shapes", () => {
    expect(parseViewParams({ times: [1, 2], detail: "full" })).toEqual({
      times: [1, 2],
      detail: "full",
    });
    expect(parseViewParams({ region: { x: 0, y: 0, w: 0.5, h: 0.5 } }).region?.w).toBe(0.5);
  });

  it("refuses values out of range with a sentence that says what to do", () => {
    expect(() => parseViewParams({ count: 13 })).toThrow(/1 to 12 frames/);
    expect(() => parseViewParams({ times: [] })).toThrow(/times/);
    expect(() => parseViewParams({ region: { x: 0, y: 0, w: 2, h: 1 } })).toThrow(/region/);
    expect(() => parseViewParams({ detail: "huge" })).toThrow(/detail/);
  });
});
