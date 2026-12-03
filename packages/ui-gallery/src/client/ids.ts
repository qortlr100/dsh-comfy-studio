// Identifiers the gallery's modules and its integration test agree on. No strings a user reads.

/** The entry id of the gallery in `cs.center.view`. */
export const GALLERY_VIEW_ID = "cs-gallery";

/** The center view id of the workflow screen (`@cs/ui-workflow`). */
export const WORKFLOW_VIEW_ID = "cs-workflow";

/** The center view id of the timeline editor (`@cs/ui-timeline`). */
export const TIMELINE_VIEW_ID = "cs-timeline";

/** The role select option value for entering a custom role label. */
export const REFERENCE_ROLE_NEW = "*new";

/** Role label & reference note character caps matching `@cs/character` / `@cs/location` / `@cs/style`. */
export const REFERENCE_LIMITS = {
  roleLabelChars: 40,
  noteChars: 200,
} as const;

/** The entry id of the right-panel assets tab in `sidebar.right.pane.tab`. */
export const RIGHT_ASSETS_TAB_ID = "@cs/ui-gallery/right-assets";

export {
  CS_ASSET_DRAG_MIME,
  CS_ASSET_KIND_DRAG_MIME,
  RIGHT_ASSETS_TAB_KIND,
} from "@cs/ui-shell/service";

/** The gallery's place among the project views: after Canvas (`5`) and Timeline (`10`). */
export const GALLERY_VIEW_ORDER = 15;

/** `GalleryFilter.folder`: every asset, whatever its folder. No record id starts with `*`. */
export const FOLDER_ALL = "*all";

/** `GalleryFilter.folder`: the assets that sit in no folder. */
export const FOLDER_ROOT = "*root";
