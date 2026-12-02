// A row of small asset tiles in a card. An image opens dsh's lightbox; any other kind is a link
// to its file. Test handle: `data-cs-card-asset="<id>"` on each tile.

import { ImageLightbox } from "@deepseek-ai/dsh-client-ui-primitives";
import { MediaThumb } from "@cs/ui-kit";
import { useState } from "react";
import type { CardAsset } from "./contract.ts";
import styles from "./AssetStrip.module.css";
import { strings } from "./strings.ts";

export interface AssetStripProps {
  assets: readonly CardAsset[];
  /** The accessible name of the row. */
  label: string;
  /** Open a library asset in the gallery view; absent falls back to inline preview/link. */
  onOpenAsset?: (assetId: string) => void;
  /** Test handles and the like, put on the root element. */
  [data: `data-${string}`]: string | undefined;
}

/**
 * Draw a row of asset tiles.
 * @param props - the assets and the row's name.
 * @returns the row, or null when there is no asset.
 */
export function AssetStrip({ assets, label, onOpenAsset, ...rest }: AssetStripProps) {
  const [large, setLarge] = useState<CardAsset | null>(null);
  if (assets.length === 0) return null;
  return (
    <div {...rest} className={styles.root} role="group" aria-label={label}>
      {assets.map((asset) =>
        asset.inLibrary && onOpenAsset !== undefined ? (
          <MediaThumb
            key={asset.id}
            className={styles.tile}
            kind={asset.kind}
            src={asset.thumbUrl ?? (asset.kind === "image" ? asset.url : null)}
            alt={strings.cards.openInGallery(asset.name)}
            onClick={() => {
              onOpenAsset(asset.id);
            }}
            data-cs-card-asset={asset.id}
          />
        ) : asset.kind === "image" ? (
          <MediaThumb
            key={asset.id}
            className={styles.tile}
            kind="image"
            src={asset.thumbUrl ?? asset.url}
            alt={strings.cards.openAsset(asset.name)}
            onClick={() => {
              setLarge(asset);
            }}
            data-cs-card-asset={asset.id}
          />
        ) : (
          <a
            key={asset.id}
            className={styles.link}
            href={asset.url}
            target="_blank"
            rel="noreferrer"
            aria-label={strings.cards.openFile(asset.name)}
            data-cs-card-asset={asset.id}
          >
            <MediaThumb className={styles.tile} kind={asset.kind} src={asset.thumbUrl} alt="" />
          </a>
        ),
      )}
      {large !== null && (
        <ImageLightbox
          src={large.url}
          alt={large.name}
          labels={{ dialog: strings.cards.lightboxDialog, close: strings.cards.lightboxClose }}
          onClose={() => {
            setLarge(null);
          }}
        />
      )}
    </div>
  );
}
