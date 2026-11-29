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

/** What the project frame hands the view it shows. */
export interface CenterViewProps {
  projectId: string;
  /** The main session when it belongs to the project, else null. Views record it on their edits. */
  sessionId: string | null;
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
