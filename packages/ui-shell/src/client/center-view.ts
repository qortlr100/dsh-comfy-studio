// The slot the shell declares for the views of an open project, as other packages see it: the
// slot name, the props a view receives and the slot's type. Exported as `@cs/ui-shell/center-view`.
// A screen package imports this module; the constant is bundled into its own browser bundle, so
// no package reaches into the shell at run time. Spec: docs/ARCHITECTURE.md "화면 구조".
//
// Keep this module free of imports other than the slot types: every screen package's browser
// program type-checks it.

import type {} from "@deepseek-ai/dsh-client-ui-slots";

/** The list slot the center declares for the views of an open project. */
export const CENTER_VIEW_SLOT = "cs.center.view";

/** The right-panel kind of the assets tab (`@cs/ui-gallery`): what `sidebarRight.openTab` takes. */
export const RIGHT_ASSETS_TAB_KIND = "cs-right-assets";

/** The right-panel kind of the history tab (`@cs/ui-history`): what `sidebarRight.openTab` takes. */
export const RIGHT_HISTORY_TAB_KIND = "cs-right-history";

/** Drag-and-drop MIME type carrying an asset ID from the gallery or right asset tab. */
export const CS_ASSET_DRAG_MIME = "application/x-cs-asset-id";

/** Drag-and-drop MIME type carrying an asset kind (`image` | `video` | `audio` | `file`). */
export const CS_ASSET_KIND_DRAG_MIME = "application/x-cs-asset-kind";

/** Extra URL-hash query fields owned by the active center view (e.g. timeline selection). */
export type ViewFields = Readonly<Record<string, string>>;

/** One-shot focus payload delivered to the active center view by `csShell.openView`. */
export interface CenterViewRequest {
  readonly seq: number;
  readonly target: Readonly<Record<string, unknown>>;
  /** Mark the request consumed so a re-render does not apply it twice. */
  take(this: void): void;
}

/** What the project frame hands the view it shows. */
export interface CenterViewProps {
  projectId: string;
  /** The main session when it belongs to the project, else null. Views record it on their edits. */
  sessionId: string | null;
  /** Pending one-shot target passed via `csShell.openView`, or null when none awaits this view. */
  request?: CenterViewRequest | null;
  /** URL-hash fields beyond `project`, `view` and `session`. */
  viewFields?: ViewFields;
  /** Update `viewFields` in the URL hash; null, undefined, or empty string clears a key. */
  setViewFields?: (
    patch: Readonly<Record<string, string | null | undefined>>,
    options?: { history?: "push" | "replace" },
  ) => void;
}

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    /**
     * One view of the open project, such as the gallery. Declared by the shell's
     * `main.conversation` entry; the shell draws the entries in `order` and names none of them.
     * Register with `id`, `order` and `label`.
     */
    "cs.center.view": { kind: "list"; scope: "root"; owner: CenterViewProps };
  }
}
