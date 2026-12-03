// Types only: the props of the gallery's panes, so the frame (Gallery.tsx) and the panes can be
// written apart. The frame owns the filter and the selection; a pane draws what it is handed and
// calls back. Spec: docs/archive/PLAN_3-2.md "갤러리 화면의 구성".

import type {
  GalleryActions,
  GalleryItem,
  ReferenceTargets,
  WorkflowMediaChoice,
} from "./contract.ts";
import type { Folders } from "./model.ts";

/** The folder column: every asset, the root, and the folder tree, with folder editing. */
export interface FolderPaneProps {
  folders: Folders;
  /** The items the other filters (review, kind, tag, query) keep: what the counts count. */
  items: readonly GalleryItem[];
  /** `FOLDER_ALL`, `FOLDER_ROOT` (ids.ts) or a folder id. */
  selected: string;
  onSelect: (folder: string) => void;
  actions: Pick<GalleryActions, "createFolder" | "renameFolder" | "deleteFolder">;
  onClose?: () => void;
}

/** The detail column of one asset. */
export interface DetailPaneProps {
  item: GalleryItem;
  folders: Folders;
  /** Every tag in use in the library, for the tag input's suggestions. */
  tagSuggestions: readonly string[];
  /** The Korean label of the operation that made the asset; null for an import or no label. */
  madeByLabel: string | null;
  /** Workflows with exposed media fields matching `item.kind`. */
  workflowChoices: readonly WorkflowMediaChoice[];
  /** Characters, locations, and styles that can receive an image reference. */
  referenceTargets: ReferenceTargets;
  actions: Pick<
    GalleryActions,
    | "review"
    | "move"
    | "tag"
    | "remove"
    | "cite"
    | "useInWorkflow"
    | "insertIntoTimeline"
    | "addToReference"
  >;
  onClose: () => void;
}

/** The side-by-side view of two to four assets. */
export interface CompareDialogProps {
  items: readonly GalleryItem[];
  onClose: () => void;
}
