import { describe, expect, it } from "vitest";
import {
  clampEditorRect,
  defaultEditorRect,
  fitEditorRect,
  moveEditorRect,
  resizedBox,
} from "./resize.ts";

describe("resize math", () => {
  const origin = { x: 100, y: 120, width: 200, height: 140 };
  const minSize = { width: 120, height: 80 };

  it("resizes from se and nw handles while clamping minimum box dimensions", () => {
    expect(resizedBox(origin, "se", 45, -20, minSize)).toEqual({
      x: 100,
      y: 120,
      width: 245,
      height: 120,
    });

    // Shrinking from nw shifts x/y rightward/downward by clamped delta.
    expect(resizedBox(origin, "nw", 150, 90, minSize)).toEqual({
      x: 180,
      y: 180,
      width: 120,
      height: 80,
    });

    expect(resizedBox(origin, "w", -30, 0, minSize)).toEqual({
      x: 70,
      y: 120,
      width: 230,
      height: 140,
    });
  });

  it("computes, moves, clamps, and fits the floating editor rectangle inside canvas bounds", () => {
    const area = { width: 900, height: 620 };
    const initial = defaultEditorRect(area);
    expect(initial.width).toBe(640);
    expect(initial.height).toBe(484);
    expect(initial.x).toBe(130);
    expect(initial.y).toBe(68);

    const movedFarRight = moveEditorRect(initial, 1000, 1000, area);
    expect(movedFarRight.x).toBe(900 - 48);
    expect(movedFarRight.y).toBe(620 - 48);

    const refit = fitEditorRect(
      { x: -200, y: -40, width: 1200, height: 700 },
      { width: 500, height: 400 },
    );
    expect(refit).toEqual({ x: 0, y: 0, width: 500, height: 400 });

    const shrunk = clampEditorRect(
      { x: 20, y: 20, width: 100, height: 100 },
      { width: 800, height: 600 },
    );
    expect(shrunk.width).toBe(360);
    expect(shrunk.height).toBe(280);
  });
});
