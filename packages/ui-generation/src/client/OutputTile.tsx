// One output of a run: its tile (a click opens it large), its review state and the two buttons
// that set it. Test handles: `data-cs-gen-output="<asset id>"`, `data-cs-gen-output-review`
// (pending, adopted, held, gone), `-adopt`, `-hold`, `-open`.

import { Button, ImageLightbox, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import type { TagTone } from "@deepseek-ai/dsh-client-ui-primitives";
import { MediaThumb } from "@cs/ui-kit";
import { useCallback, useState } from "react";
import { useBusy } from "./busy.ts";
import type { BatchOutput } from "./contract.ts";
import styles from "./OutputTile.module.css";
import { strings } from "./strings.ts";

export interface OutputTileProps {
  output: BatchOutput;
  /** Adopt or hold this one asset. */
  onReview: (review: "adopted" | "held") => Promise<unknown>;
  /** Jump to `cs-gallery` focusing this output asset. */
  onOpenGallery?: () => void;
}

const REVIEW_TONE: Record<"pending" | "adopted" | "held", TagTone> = {
  pending: "info",
  adopted: "success",
  held: "warning",
};

/**
 * @param output - an output.
 * @returns the small tag that says its review state.
 */
function reviewTag(output: BatchOutput) {
  if (output.review === null) return <Tag tone="neutral">{strings.output.gone}</Tag>;
  return <Tag tone={REVIEW_TONE[output.review]}>{strings.output[output.review]}</Tag>;
}

/**
 * Draw one output with its review controls.
 * @param props - the output and the review callback.
 * @returns the tile.
 */
export function OutputTile({ output, onReview, onOpenGallery }: OutputTileProps) {
  const [open, setOpen] = useState(false);
  const [busy, start] = useBusy();
  const close = useCallback(() => {
    setOpen(false);
  }, []);
  const playable = output.kind === "video";
  return (
    <div
      className={styles.root}
      data-cs-gen-output={output.id}
      data-cs-gen-output-review={output.review ?? "gone"}
    >
      <MediaThumb
        kind={output.kind}
        src={output.thumbUrl ?? (output.kind === "image" ? output.url : null)}
        alt={output.name}
        durationSec={output.durationSec}
        badge={reviewTag(output)}
        data-cs-gen-output-open=""
        onClick={() => {
          setOpen(true);
        }}
      />
      {output.kind === "audio" && output.url !== "" && (
        <audio
          className={styles.audio}
          controls
          preload="none"
          src={output.url}
          data-cs-gen-output-audio=""
        />
      )}
      <div className={styles.buttons}>
        {output.review !== "adopted" && output.review !== null && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            data-cs-gen-output-adopt=""
            onClick={() => {
              start(() => onReview("adopted"));
            }}
          >
            {strings.output.adopt}
          </Button>
        )}
        {output.review !== "held" && output.review !== null && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            data-cs-gen-output-hold=""
            onClick={() => {
              start(() => onReview("held"));
            }}
          >
            {strings.output.hold}
          </Button>
        )}
        {output.review !== null && onOpenGallery !== undefined && (
          <Button variant="outline" size="sm" data-cs-gen-output-gallery="" onClick={onOpenGallery}>
            {strings.output.openGallery}
          </Button>
        )}
      </div>
      {open && output.kind === "image" && (
        <ImageLightbox
          src={output.url}
          alt={output.name}
          labels={{ dialog: strings.output.lightboxDialog, close: strings.output.lightboxClose }}
          onClose={close}
        />
      )}
      {open && playable && (
        <div className={styles.player} data-cs-gen-output-player="">
          <video className={styles.media} controls preload="metadata" src={output.url} />
          <Button variant="outline" size="sm" onClick={close}>
            {strings.output.close}
          </Button>
        </div>
      )}
    </div>
  );
}
