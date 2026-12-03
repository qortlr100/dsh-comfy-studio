// Stable identifiers and drag MIME constants for `@cs/ui-timeline`. No user-facing strings.

export {
  CS_ASSET_DRAG_MIME,
  CS_ASSET_KIND_DRAG_MIME,
  RIGHT_ASSETS_TAB_KIND,
} from "@cs/ui-shell/service";

/** The entry id of the timeline view in `cs.center.view`. */
export const TIMELINE_VIEW_ID = "cs-timeline";

/** Sort order among `cs.center.view` tabs: after Canvas (`5`), before Gallery (`15`). */
export const TIMELINE_VIEW_ORDER = 10;

/** Center view id of the asset gallery (`@cs/ui-gallery`). */
export const GALLERY_VIEW_ID = "cs-gallery";

/** URL-hash `viewFields` key tracking the selected timeline id. */
export const TIMELINE_FIELD_KEY = "timeline";

/** `localStorage` key storing the bottom track panel height in pixels. */
export const TRACK_HEIGHT_STORAGE_KEY = "cs-timeline-track-height";

/** `sessionStorage` key storing the preview playback rate for the current browser tab. */
export const PLAYBACK_RATE_STORAGE_KEY = "cs-timeline-playback-rate";
