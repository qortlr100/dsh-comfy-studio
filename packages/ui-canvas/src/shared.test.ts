import { describe, expect, it } from "vitest";
import { parseAnswer, parseLayoutValue, parseQuery } from "./shared.ts";

describe("ui-canvas shared schemas", () => {
  it("parses valid layout viewports and rejects NaN, Infinity, or non-positive zoom", () => {
    expect(parseLayoutValue(null)).toBeNull();
    expect(parseLayoutValue([])).toBeNull();
    expect(parseLayoutValue({})).toEqual({ viewport: null });
    expect(parseLayoutValue({ viewport: { x: 10, y: -20, zoom: 1.5 } })).toEqual({
      viewport: { x: 10, y: -20, zoom: 1.5 },
    });
    expect(parseLayoutValue({ viewport: { x: 0, y: 0, zoom: 0 } })).toEqual({ viewport: null });
    expect(parseLayoutValue({ viewport: { x: Number.NaN, y: 0, zoom: 1 } })).toEqual({
      viewport: null,
    });
  });

  it("parses canvas_read query frames", () => {
    expect(parseQuery({ id: "q1", session: "s1" })).toEqual({ id: "q1", session: "s1" });
    expect(parseQuery({ id: "q1", session: null })).toEqual({ id: "q1", session: null });
    expect(parseQuery({ id: "", session: null })).toBeNull();
    expect(parseQuery("bad")).toBeNull();
  });

  it("validates answer project match and card shapes", () => {
    const valid = parseAnswer(
      {
        id: "q1",
        project: "p1",
        open: true,
        viewport: { x: 0, y: 0, zoom: 1 },
        cards: [
          {
            id: "n1",
            type: "generation",
            title: "Shot 1",
            shown: "r1",
            versions: 2,
            x: 100,
            y: 40,
            width: 224,
            height: 140,
            rendering: false,
            stale: true,
          },
        ],
      },
      "p1",
    );
    expect(valid?.cards).toHaveLength(1);
    expect(parseAnswer({ id: "q1", project: "other", open: false }, "p1")).toBeNull();
    expect(
      parseAnswer(
        {
          id: "q1",
          project: "p1",
          open: true,
          cards: [
            {
              id: "n1",
              type: "generation",
              title: "Shot",
              shown: "r1",
              versions: 0,
              x: 0,
              y: 0,
              width: 100,
              height: 100,
              rendering: false,
              stale: false,
            },
          ],
        },
        "p1",
      ),
    ).toBeNull();
  });
});
