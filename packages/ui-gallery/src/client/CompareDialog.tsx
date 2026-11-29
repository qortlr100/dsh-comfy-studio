// The gallery's compare view: two to four assets side by side in equal columns, each with its
// preview, name and a line of facts. A dsh Modal, so Escape and the close button close it.
// Test handles: `data-cs-gallery-compare` on the body, `data-cs-gallery-compare-item="<id>"`.

import { Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { MediaThumb, formatBytes, formatDimensions, formatDuration } from "@cs/ui-kit";
import type { CSSProperties } from "react";
import styles from "./CompareDialog.module.css";
import type { CompareDialogProps } from "./parts.ts";
import { strings } from "./strings.ts";
import type { GalleryItem } from "./contract.ts";

/**
 * @param item - an asset.
 * @returns the dimensions, the length and the size that the asset has, joined by a dot.
 */
function factLine(item: GalleryItem): string {
  return [
    formatDimensions(item.width, item.height),
    formatDuration(item.durationSec),
    formatBytes(item.sizeBytes),
  ]
    .filter((part) => part !== "")
    .join(" · ");
}

/**
 * @param count - how many columns.
 * @returns the part-local custom property the grid reads.
 */
function columnsStyle(count: number): CSSProperties {
  const style: CSSProperties & Record<"--cs-compare-columns", number> = {
    "--cs-compare-columns": Math.max(count, 1),
  };
  return style;
}

/** The preview of one column. */
function ComparePreview({ item }: { item: GalleryItem }) {
  if (item.kind === "image") {
    return <img className={styles.image} src={item.url} alt={item.name} draggable={false} />;
  }
  if (item.kind === "video") {
    return <video className={styles.video} controls preload="metadata" src={item.url} />;
  }
  if (item.kind === "audio") {
    return <audio className={styles.audio} controls preload="none" src={item.url} />;
  }
  return <MediaThumb kind="file" alt={item.name} className={styles.placeholder} />;
}

/**
 * Draw the compare view.
 * @param props - the assets and the close callback.
 * @returns the dialog.
 */
export function CompareDialog({ items, onClose }: CompareDialogProps) {
  return (
    <Modal
      open
      onClose={onClose}
      title={strings.compare.title}
      closeLabel={strings.compare.close}
      className={styles.dialog}
    >
      <div
        className={styles.columns}
        data-cs-gallery-compare={String(items.length)}
        style={columnsStyle(items.length)}
      >
        {items.map((item) => (
          <div key={item.id} className={styles.column} data-cs-gallery-compare-item={item.id}>
            <div className={styles.preview}>
              <ComparePreview item={item} />
            </div>
            <div className={styles.name}>{item.name}</div>
            <div className={styles.facts}>{factLine(item)}</div>
          </div>
        ))}
      </div>
    </Modal>
  );
}
