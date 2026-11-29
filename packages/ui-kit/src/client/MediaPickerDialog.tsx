// A dialog that picks assets from a list the caller passes: a search box and a grid of tiles.
// It knows nothing about our API. Spec: docs/DESIGN.md "MediaPickerDialog".

import {
  Button,
  IconSearchOutlineRegular,
  Input,
  Modal,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { useState } from "react";
import { cx } from "./cx.ts";
import styles from "./MediaPickerDialog.module.css";
import { MediaThumb } from "./MediaThumb.tsx";
import type { MediaKind } from "./MediaThumb.tsx";
import { strings } from "./strings.ts";

/** One asset the dialog can offer. */
export interface MediaPickerItem {
  id: string;
  name: string;
  kind: MediaKind;
  /** The preview image URL; the tile draws an icon for the kind when absent. */
  thumbUrl: string | null;
  durationSec?: number | null;
}

export interface MediaPickerDialogProps {
  open: boolean;
  title: string;
  items: readonly MediaPickerItem[];
  /** Pick several; default false: a click picks one and the confirm button takes it. */
  multiple?: boolean;
  /** The most items a multiple pick takes; once reached, the other tiles cannot be added. */
  max?: number;
  /** The confirm button's label. Default `strings.mediaPicker.confirm`. */
  confirmLabel?: string;
  /** Called with the picked ids, in the order they were picked. */
  onPick: (ids: string[]) => void;
  onClose: () => void;
}

/**
 * @param items - the offered items.
 * @param query - what the user typed.
 * @returns the items whose name contains every word of the query, ignoring case.
 */
function matching(items: readonly MediaPickerItem[], query: string): MediaPickerItem[] {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "");
  if (words.length === 0) return [...items];
  return items.filter((item) => {
    const name = item.name.toLowerCase();
    return words.every((word) => name.includes(word));
  });
}

interface BodyProps extends MediaPickerDialogProps {
  /** The most items a multiple pick takes. */
  limit: number;
}

function PickerBody({
  title,
  items,
  multiple = false,
  limit,
  confirmLabel,
  onPick,
  onClose,
}: BodyProps) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const shown = matching(items, query);
  const known = new Set(items.map((item) => item.id));
  // Picked ids that left the list drop out of the count and of the answer.
  const live = picked.filter((id) => known.has(id));

  const toggle = (id: string): void => {
    if (!multiple) {
      setPicked([id]);
      return;
    }
    setPicked((current) => {
      if (current.includes(id)) return current.filter((other) => other !== id);
      return current.length >= limit ? current : [...current, id];
    });
  };

  const footer = (
    <div className={styles.footer}>
      <span className={styles.count} data-cs-media-picker-count="">
        {strings.mediaPicker.count(live.length)}
      </span>
      <Button variant="outline" size="sm" data-cs-media-picker-cancel="" onClick={onClose}>
        {strings.confirm.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={live.length === 0}
        data-cs-media-picker-confirm=""
        onClick={() => {
          onPick(live);
        }}
      >
        {confirmLabel ?? strings.mediaPicker.confirm}
      </Button>
    </div>
  );

  return (
    <Modal open onClose={onClose} title={title} closeLabel={strings.confirm.close} footer={footer}>
      <div className={styles.body} data-cs-media-picker="">
        <Input
          icon={<IconSearchOutlineRegular />}
          type="search"
          value={query}
          placeholder={strings.mediaPicker.searchPlaceholder}
          aria-label={strings.mediaPicker.searchLabel}
          data-modal-autofocus=""
          data-cs-media-picker-search=""
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        {shown.length === 0 ? (
          <p className={styles.empty} data-cs-media-picker-empty="">
            {items.length === 0 ? strings.mediaPicker.noItems : strings.mediaPicker.noMatches}
          </p>
        ) : (
          <div className={styles.grid} aria-label={title}>
            {shown.map((item) => {
              const selected = live.includes(item.id);
              const blocked = multiple && !selected && live.length >= limit;
              return (
                <div
                  key={item.id}
                  className={cx(styles.cell, blocked && styles.blocked)}
                  data-cs-media-picker-item={item.id}
                >
                  <MediaThumb
                    kind={item.kind}
                    src={item.thumbUrl}
                    alt={item.name}
                    durationSec={item.durationSec}
                    selected={selected}
                    onClick={() => {
                      toggle(item.id);
                    }}
                  />
                  <span className={styles.name} title={item.name}>
                    {item.name}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}

/**
 * Draw the picker. It mounts afresh each time it opens, so the search and the pick start empty.
 * @param props - the offered items, the limits and the two callbacks.
 * @returns the dialog, or nothing while closed.
 */
export function MediaPickerDialog(props: MediaPickerDialogProps) {
  if (!props.open) return null;
  return <PickerBody {...props} limit={props.max ?? Number.POSITIVE_INFINITY} />;
}
