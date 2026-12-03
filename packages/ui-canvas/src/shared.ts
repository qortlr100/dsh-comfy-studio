/**
 * Shared wire types, route constants, and runtime schemas shared between `@cs/ui-canvas` host
 * and browser halves. Imports zero Node modules and zero host/brand runtime packages.
 *
 * Follows DreamVerse `@dv/ui-canvas` (`canvas-layout.ts`, `canvas.ts`, `types.ts`, MIT commit
 * ec0ac62760) adapted for our single `/cs/events` SSE bridge; see `THIRD_PARTY_NOTICES.md`.
 *
 * @module @cs/ui-canvas/shared
 */
import { z as zod } from "zod";

/** Authenticated route persisting per-project pan/zoom viewport outside history. */
export const CANVAS_LAYOUT_ROUTE = "/api/cs/canvas/layout";

/** Authenticated POST route answering `canvas_read` queries sent over `/cs/events`. */
export const CANVAS_ANSWER_ROUTE = "/api/cs/canvas/agent/answer";

/** Custom SSE event name emitted over `/cs/events` by `cs_canvas_read`. */
export const CANVAS_STREAM_EVENT = "canvas_read";

/** Agent tool name registered by `@cs/ui-canvas` to read the active canvas layout and cards. */
export const CANVAS_READ_TOOL = "cs_canvas_read";

/** Base caption height above each node frame in canvas units. */
export const CAPTION_HEIGHT = 20;

/** Safe project ID validation pattern matching `/api/cs/*`. */
export const PROJECT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** Pan offset (screen px) and zoom scale of a canvas viewport. */
export interface CanvasViewport {
  x: number;
  y: number;
  zoom: number;
}

/** Stored viewport layout file content (`.comfy-studio/canvas-layout.json`). */
export interface CanvasLayout {
  viewport: CanvasViewport | null;
}

/** Position and frame dimensions of a canvas node in canvas units. */
export interface NodeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Top-left position of a canvas node in canvas units. */
export type NodeSpot = Pick<NodeBox, "x" | "y">;

/** Card snapshot returned by `cs_canvas_read` for each rendered canvas node. */
export interface CanvasCard {
  id: string;
  type: string;
  title: string;
  shown: string;
  versions: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rendering: boolean;
  stale: boolean;
}

/** Query written onto `/cs/events` as `canvas_read`. */
export interface CanvasReadQuery {
  id: string;
  session: string | null;
}

/** Answer posted back to {@link CANVAS_ANSWER_ROUTE}. */
export interface CanvasReadAnswer {
  id: string;
  project: string;
  open: boolean;
  viewport?: CanvasViewport | null;
  cards?: CanvasCard[];
}

const finiteNumber = zod.number().refine(Number.isFinite, "Expected finite number");

const viewportSchema = zod.object({
  x: finiteNumber,
  y: finiteNumber,
  zoom: finiteNumber.refine((n) => n > 0, "Expected positive zoom"),
});

const cardSchema = zod.object({
  id: zod.string().min(1),
  type: zod.string().min(1),
  title: zod.string(),
  shown: zod.string(),
  versions: zod.number().int().min(1),
  x: finiteNumber,
  y: finiteNumber,
  width: finiteNumber,
  height: finiteNumber,
  rendering: zod.boolean(),
  stale: zod.boolean(),
});

const querySchema = zod.object({
  id: zod.string().min(1),
  session: zod.string().nullable(),
});

const answerSchema = zod.object({
  id: zod.string().min(1),
  project: zod.string().regex(PROJECT_ID_RE),
  open: zod.boolean(),
  viewport: viewportSchema.nullable().optional(),
  cards: zod.array(cardSchema).optional(),
});

/**
 * Parse a persisted or submitted layout object, keeping only finite viewport coordinates with positive zoom.
 * @param value - parsed JSON.
 * @returns normalized layout, or null when `value` is not an object.
 */
export function parseLayoutValue(value: unknown): CanvasLayout | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const rawViewport: unknown = Reflect.get(value, "viewport");
  const parsed = viewportSchema.safeParse(rawViewport);
  return { viewport: parsed.success ? parsed.data : null };
}

/**
 * Parse a `canvas_read` query frame payload.
 * @param value - parsed JSON from SSE data.
 */
export function parseQuery(value: unknown): CanvasReadQuery | null {
  const parsed = querySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Parse and validate an agent-read answer body against the expected project ID.
 * @param value - parsed request JSON body.
 * @param expectedProject - pending read's project ID.
 */
export function parseAnswer(value: unknown, expectedProject: string): CanvasReadAnswer | null {
  const parsed = answerSchema.safeParse(value);
  if (!parsed.success || parsed.data.project !== expectedProject) return null;
  return parsed.data;
}
