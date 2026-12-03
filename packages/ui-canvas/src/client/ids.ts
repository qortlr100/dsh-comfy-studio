/** Stable IDs, view orders, storage keys, and DOM attributes shared across `@cs/ui-canvas` and integration tests. */

/** Center view tab ID registered in `cs.center.view`. */
export const CANVAS_VIEW_ID = "cs-canvas";

/** Sort order among `cs.center.view` tabs: sits before gallery (`10`). */
export const CANVAS_VIEW_ORDER = 5;

/** Sibling center view IDs navigated from node actions. */
export const GALLERY_VIEW_ID = "cs-gallery";
export const WORKFLOW_VIEW_ID = "cs-workflow";
export const GENERATION_VIEW_ID = "cs-generation";
export const CHARACTER_VIEW_ID = "cs-character";
export const DOCUMENT_VIEW_ID = "cs-document";
export const TIMELINE_VIEW_ID = "cs-timeline";

/** Prefix of `localStorage` entry remembering opened versions per project. */
export const SEEN_STORAGE_PREFIX = "cs-canvas-seen:";

/** Key of `localStorage` entry remembering the floating editor panel's position & size. */
export const EDITOR_RECT_STORAGE_KEY = "cs-canvas-editor-rect";
