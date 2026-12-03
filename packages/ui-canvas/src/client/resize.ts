/**
 * Pure resize math for canvas nodes (8 corner/edge handles) and floating editor panel clamping.
 * Follows DreamVerse `@dv/ui-canvas/resize.ts` & `NodeEditor.tsx` rect helpers (MIT, commit ec0ac62760).
 */
import type { NodeBox } from "../shared.ts";

/** Handle identifiers along corners and edges of the selected node frame. */
export type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

/** Rectangle of the floating editor panel in pixels inside the canvas area. */
export interface EditorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Pixel dimensions of the canvas area container. */
export interface EditorArea {
  width: number;
  height: number;
}

const EDITOR_DEFAULT_WIDTH = 640;
const EDITOR_MARGIN = 24;
const EDITOR_DEFAULT_MIN_HEIGHT = 440;
const EDITOR_MIN_WIDTH = 360;
const EDITOR_MIN_HEIGHT = 280;
const EDITOR_KEEP_VISIBLE = 48;

/**
 * Compute resized node frame box from a pointer delta on one handle while respecting `minSize`.
 */
export function resizedBox(
  origin: NodeBox,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  minSize: { width: number; height: number },
): NodeBox {
  let { x, y, width, height } = origin;
  if (handle.includes("e")) {
    width = Math.max(minSize.width, Math.round(origin.width + dx));
  }
  if (handle.includes("s")) {
    height = Math.max(minSize.height, Math.round(origin.height + dy));
  }
  if (handle.includes("w")) {
    const nextWidth = Math.max(minSize.width, Math.round(origin.width - dx));
    x = Math.round(origin.x + (origin.width - nextWidth));
    width = nextWidth;
  }
  if (handle.includes("n")) {
    const nextHeight = Math.max(minSize.height, Math.round(origin.height - dy));
    y = Math.round(origin.y + (origin.height - nextHeight));
    height = nextHeight;
  }
  return { x, y, width, height };
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/** Centered default rectangle for the floating node editor inside `area`. */
export function defaultEditorRect(area: EditorArea): EditorRect {
  const width = Math.max(0, Math.min(EDITOR_DEFAULT_WIDTH, area.width - 2 * EDITOR_MARGIN));
  const height = Math.max(
    0,
    Math.min(
      area.height - 2 * EDITOR_MARGIN,
      Math.max(EDITOR_DEFAULT_MIN_HEIGHT, Math.round(area.height * 0.78)),
    ),
  );
  return {
    x: Math.round((area.width - width) / 2),
    y: Math.round((area.height - height) / 2),
    width,
    height,
  };
}

function limitSize(rect: EditorRect, area: EditorArea): EditorRect {
  return {
    ...rect,
    width: clamp(rect.width, Math.min(EDITOR_MIN_WIDTH, area.width), area.width),
    height: clamp(rect.height, Math.min(EDITOR_MIN_HEIGHT, area.height), area.height),
  };
}

/** Clamp an editor rectangle so its header remains draggable inside `area`. */
export function clampEditorRect(rect: EditorRect, area: EditorArea): EditorRect {
  const sized = limitSize(rect, area);
  const keep = Math.min(EDITOR_KEEP_VISIBLE, sized.width);
  return {
    ...sized,
    x: clamp(sized.x, keep - sized.width, area.width - keep),
    y: clamp(sized.y, 0, Math.max(0, area.height - EDITOR_KEEP_VISIBLE)),
  };
}

/** Fit a restored editor rectangle completely inside `area`. */
export function fitEditorRect(rect: EditorRect, area: EditorArea): EditorRect {
  const sized = limitSize(rect, area);
  return {
    ...sized,
    x: clamp(sized.x, 0, Math.max(0, area.width - sized.width)),
    y: clamp(sized.y, 0, Math.max(0, area.height - sized.height)),
  };
}

/** Move the floating editor by `(dx, dy)` while keeping its header inside `area`. */
export function moveEditorRect(
  start: EditorRect,
  dx: number,
  dy: number,
  area: EditorArea,
): EditorRect {
  return clampEditorRect({ ...start, x: start.x + dx, y: start.y + dy }, area);
}

/** Resize the floating editor from its bottom/right edges while staying inside `area`. */
export function resizeEditorRect(
  start: EditorRect,
  dx: number,
  dy: number,
  area: EditorArea,
): EditorRect {
  return clampEditorRect(
    {
      ...start,
      width: Math.min(start.width + dx, Math.max(EDITOR_MIN_WIDTH, area.width - start.x)),
      height: Math.min(start.height + dy, Math.max(EDITOR_MIN_HEIGHT, area.height - start.y)),
    },
    area,
  );
}
