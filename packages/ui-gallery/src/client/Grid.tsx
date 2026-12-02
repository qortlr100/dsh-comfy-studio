// The tile grid: one tile per asset, a click selects it. Used by the flat view and by each
// batch block of the pending view.

import { Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import { MediaThumb } from "@cs/ui-kit";
import type { GalleryItem } from "./contract.ts";
import styles from "./Grid.module.css";
import { CS_ASSET_DRAG_MIME, CS_ASSET_KIND_DRAG_MIME } from "./ids.ts";
import { strings } from "./strings.ts";

/** How a click changes the selection: a plain click, ctrl/cmd, or shift. */
export type SelectMode = "single" | "toggle" | "range";

export interface GridProps {
  items: readonly GalleryItem[];
  /** The ids selected now. */
  selected: ReadonlySet<string>;
  onSelect: (id: string, mode: SelectMode) => void;
  /** Marks the grid for tests; the flat view uses the default. */
  marker?: boolean;
}

/**
 * @param event - a click or key event on a tile.
 * @returns how the modifier keys ask to change the selection.
 */
function modeOf(event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): SelectMode {
  if (event.ctrlKey || event.metaKey) return "toggle";
  if (event.shiftKey) return "range";
  return "single";
}

/**
 * @param review - an asset's review state.
 * @returns the small tag that says the state, or nothing for an adopted asset.
 */
function badgeOf(review: GalleryItem["review"]) {
  if (review === "pending") return <Tag tone="info">{strings.grid.badgePending}</Tag>;
  if (review === "held") return <Tag tone="warning">{strings.grid.badgeHeld}</Tag>;
  return null;
}

/**
 * Draw the tiles of some assets.
 * @param props - the assets, the selected ids and the click handler.
 * @returns the grid.
 */
export function Grid({ items, selected, onSelect, marker = true }: GridProps) {
  return (
    <div
      className={styles.grid}
      aria-label={strings.grid.gridLabel}
      {...(marker ? { "data-cs-gallery-grid": "" } : {})}
    >
      {items.map((item) => (
        <div
          key={item.id}
          className={styles.cell}
          draggable
          data-cs-asset={item.id}
          data-cs-asset-review={item.review}
          onDragStart={(event) => {
            event.dataTransfer.setData(CS_ASSET_DRAG_MIME, item.id);
            event.dataTransfer.setData(CS_ASSET_KIND_DRAG_MIME, item.kind);
            event.dataTransfer.setData("text/plain", item.name);
            event.dataTransfer.effectAllowed = "copyMove";
          }}
        >
          <MediaThumb
            kind={item.kind}
            src={item.thumbUrl ?? (item.kind === "image" ? item.url : null)}
            alt={item.name}
            durationSec={item.durationSec}
            badge={badgeOf(item.review)}
            selected={selected.has(item.id)}
            onClick={(event) => {
              onSelect(item.id, modeOf(event));
            }}
          />
          <span className={styles.name} title={item.name}>
            {item.name}
          </span>
        </div>
      ))}
    </div>
  );
}
