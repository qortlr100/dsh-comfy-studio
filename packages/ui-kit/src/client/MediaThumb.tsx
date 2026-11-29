// A tile that shows an asset's preview: a thumbnail, or an icon for its kind when there is none.
// It knows nothing about our API; the caller passes URLs. Spec: docs/DESIGN.md "MediaThumb".

import {
  FileTypeIcon,
  IconMicrophoneOutlineRegular,
  IconPlayOutlineRegular,
} from "@deepseek-ai/dsh-client-ui-primitives";
import type { CSSProperties, KeyboardEvent, MouseEvent, ReactNode } from "react";
import { useState } from "react";
import { cx } from "./cx.ts";
import { formatDuration } from "./format.ts";
import styles from "./MediaThumb.module.css";

export type MediaKind = "image" | "video" | "audio" | "file";

export interface MediaThumbProps {
  kind: MediaKind;
  /** The preview image URL (a thumbnail). When absent or when it fails to load, a placeholder icon for the kind is drawn. */
  src?: string | null | undefined;
  /** Text alternative: the asset's name. */
  alt: string;
  /** Tile ratio, width / height. Default 1. */
  ratio?: number;
  /** How the image fills the tile. `cover` (default) crops, `contain` letterboxes. */
  fit?: "cover" | "contain";
  /** Seconds, for video and audio: drawn as a `m:ss` badge at the bottom-right. */
  durationSec?: number | null | undefined;
  /** A small element drawn at the top-left (e.g. a dsh `Tag` with the review state). */
  badge?: ReactNode;
  /** A small element drawn at the top-right (e.g. a checkbox). */
  corner?: ReactNode;
  /** Draws the selected outline. */
  selected?: boolean;
  /** Makes the tile a button: click, and Enter / Space when focused. */
  onClick?: (event: MouseEvent<HTMLDivElement> | KeyboardEvent<HTMLDivElement>) => void;
  className?: string | undefined;
  /** Test handles and the like, put on the root element. */
  [data: `data-${string}`]: string | undefined;
}

function PlaceholderIcon({ kind }: { kind: MediaKind }) {
  // dsh has no image or audio outline icon: the file glyphs stand in, coloured in the CSS through
  // FileTypeIcon's documented override variable.
  if (kind === "audio") return <IconMicrophoneOutlineRegular size={24} />;
  if (kind === "video") return <IconPlayOutlineRegular size={24} />;
  return <FileTypeIcon kind={kind === "image" ? "image" : "other"} size={24} />;
}

/**
 * Draw a media tile.
 * @param props - the kind, the preview URL, the name, and the optional decorations and click.
 * @returns the element.
 */
export function MediaThumb({
  kind,
  src,
  alt,
  ratio = 1,
  fit = "cover",
  durationSec,
  badge,
  corner,
  selected = false,
  onClick,
  className,
  ...rest
}: MediaThumbProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = src != null && src !== "" && failedSrc !== src;
  const playable = kind === "video" || kind === "audio";
  const duration = playable ? formatDuration(durationSec) : "";
  const clickable = onClick != null;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (onClick == null || event.defaultPrevented || event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onClick(event);
    }
  };

  const style: CSSProperties & Record<"--cs-media-thumb-ratio", string> = {
    "--cs-media-thumb-ratio": String(ratio),
  };

  return (
    <div
      {...(clickable
        ? { role: "button", tabIndex: 0, "aria-pressed": selected, "aria-label": alt }
        : {})}
      {...rest}
      style={style}
      className={cx(
        styles.root,
        clickable && styles.clickable,
        selected && styles.selected,
        className,
      )}
      onClick={onClick}
      onKeyDown={clickable ? handleKeyDown : undefined}
    >
      {showImage ? (
        <img
          className={cx(styles.image, fit === "contain" ? styles.contain : styles.cover)}
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => {
            setFailedSrc(src);
          }}
        />
      ) : (
        <div
          className={styles.placeholder}
          data-cs-media-placeholder={kind}
          {...(clickable ? { "aria-hidden": true } : { role: "img", "aria-label": alt })}
        >
          <PlaceholderIcon kind={kind} />
        </div>
      )}
      {showImage && playable && (
        <span className={styles.kindBadge} aria-hidden>
          {kind === "video" ? (
            <IconPlayOutlineRegular size={12} />
          ) : (
            <IconMicrophoneOutlineRegular size={12} />
          )}
        </span>
      )}
      {duration !== "" && (
        <span className={styles.duration} data-cs-media-duration>
          {duration}
        </span>
      )}
      {badge != null && <div className={styles.badge}>{badge}</div>}
      {corner != null && (
        <div
          className={styles.corner}
          onClick={(event) => {
            event.stopPropagation();
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
          }}
        >
          {corner}
        </div>
      )}
    </div>
  );
}
