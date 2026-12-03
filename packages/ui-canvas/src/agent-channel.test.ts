import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import type { ProjectId, SessionId } from "@cs/project/types";
import { CanvasChannel } from "./agent-channel.ts";
import { CANVAS_ANSWER_ROUTE, CANVAS_STREAM_EVENT } from "./shared.ts";

const P1 = brandString<ProjectId>("p1");
const S1 = brandString<SessionId>("s1");

describe("CanvasChannel", () => {
  it("returns null synchronously when no SSE stream follows the project", () => {
    const channel = new CanvasChannel({ sendEvent: () => 0 });
    expect(channel.ask(P1, S1, new AbortController().signal)).toBeNull();
  });

  it("resolves open canvas answers and short-circuits when all listeners report closed", async () => {
    const sent: Array<{ event: string; id: string }> = [];
    const channel = new CanvasChannel({
      sendEvent: (_project, event, data) => {
        const id = typeof data === "object" && data !== null ? String(Reflect.get(data, "id")) : "";
        sent.push({ event, id });
        return 2;
      },
    });
    const [route] = channel.routes();
    if (route === undefined) throw new Error("Expected answer route");

    // 1. Two streams: first reports closed, second reports open -> resolves with cards!
    const promise1 = channel.ask(P1, S1, new AbortController().signal);
    if (promise1 === null) throw new Error("Expected pending promise");
    expect(sent[0]?.event).toBe(CANVAS_STREAM_EVENT);
    const id1 = sent[0]?.id ?? "";

    const r1 = await route.fetch(
      new Request(`http://localhost${CANVAS_ANSWER_ROUTE}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: id1, project: "p1", open: false }),
      }),
    );
    expect(r1.status).toBe(204);

    const r2 = await route.fetch(
      new Request(`http://localhost${CANVAS_ANSWER_ROUTE}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: id1,
          project: "p1",
          open: true,
          viewport: { x: 10, y: 20, zoom: 1 },
          cards: [
            {
              id: "n1",
              type: "document",
              title: "Script",
              shown: "rec1",
              versions: 1,
              x: 0,
              y: 0,
              width: 220,
              height: 140,
              rendering: false,
              stale: false,
            },
          ],
        }),
      }),
    );
    expect(r2.status).toBe(204);
    expect(await promise1).toMatchObject({ open: true, viewport: { x: 10, y: 20, zoom: 1 } });

    // Stale duplicate answer after resolution returns 404.
    const stale = await route.fetch(
      new Request(`http://localhost${CANVAS_ANSWER_ROUTE}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: id1, project: "p1", open: true, cards: [] }),
      }),
    );
    expect(stale.status).toBe(404);

    // 2. Both streams report open: false -> resolves { open: false } immediately!
    const promise2 = channel.ask(P1, S1, new AbortController().signal);
    if (promise2 === null) throw new Error("Expected pending promise");
    const id2 = sent[1]?.id ?? "";
    await route.fetch(
      new Request(`http://localhost${CANVAS_ANSWER_ROUTE}`, {
        method: "POST",
        body: JSON.stringify({ id: id2, project: "p1", open: false }),
      }),
    );
    await route.fetch(
      new Request(`http://localhost${CANVAS_ANSWER_ROUTE}`, {
        method: "POST",
        body: JSON.stringify({ id: id2, project: "p1", open: false }),
      }),
    );
    expect(await promise2).toEqual({ open: false });
  });

  it("aborts cleanly on timeout or cancellation", async () => {
    const channel = new CanvasChannel({ sendEvent: () => 1 });
    const controller = new AbortController();
    const promise = channel.ask(P1, S1, controller.signal);
    if (promise === null) throw new Error("Expected promise");
    controller.abort(new Error("timed_out"));
    await expect(promise).rejects.toThrow("timed_out");
  });
});
