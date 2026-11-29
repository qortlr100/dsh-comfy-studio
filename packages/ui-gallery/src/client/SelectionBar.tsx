// The bar that appears while two or more assets are selected: review, move, compare, delete.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { ConfirmDialog, Select } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import { useState } from "react";
import type { GalleryActions } from "./contract.ts";
import { folderOptions } from "./model.ts";
import type { Folders } from "./model.ts";
import styles from "./SelectionBar.module.css";
import { strings } from "./strings.ts";

export interface SelectionBarProps {
  /** The selected asset ids. */
  ids: readonly string[];
  folders: Folders;
  actions: Pick<GalleryActions, "review" | "move" | "remove">;
  /** Whether the compare dialog can take this many assets (2 to 4). */
  canCompare: boolean;
  onCompare: () => void;
  onClear: () => void;
}

/** The move picker's value for the project root; a folder id never starts with `*`. */
const ROOT_VALUE = "*root";

/**
 * Draw the selection bar.
 * @param props - the selected ids, the folders, the actions and the compare and clear handlers.
 * @returns the bar and its delete confirmation.
 */
export function SelectionBar({
  ids,
  folders,
  actions,
  canCompare,
  onCompare,
  onClear,
}: SelectionBarProps) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const moveOptions: SelectOption[] = [
    { value: ROOT_VALUE, label: strings.selection.rootFolder },
    ...folderOptions(folders),
  ];

  const confirmRemove = (): void => {
    setBusy(true);
    actions
      .remove(ids)
      .then(() => {
        setBusy(false);
        setConfirming(false);
        return true;
      })
      .catch(() => undefined);
  };

  return (
    <div className={styles.bar} data-cs-gallery-selection="">
      <span className={styles.count}>{strings.selection.count(ids.length)}</span>
      <Button
        size="sm"
        variant="outline"
        data-cs-gallery-selection-adopt=""
        onClick={() => {
          actions.review(ids, "adopted").catch(() => undefined);
        }}
      >
        {strings.selection.adopt}
      </Button>
      <Button
        size="sm"
        variant="outline"
        data-cs-gallery-selection-hold=""
        onClick={() => {
          actions.review(ids, "held").catch(() => undefined);
        }}
      >
        {strings.selection.hold}
      </Button>
      <Select
        size="sm"
        value={null}
        options={moveOptions}
        placeholder={strings.selection.movePlaceholder}
        aria-label={strings.selection.moveLabel}
        data-cs-gallery-selection-move=""
        onChange={(folder) => {
          actions.move(ids, folder === ROOT_VALUE ? null : folder).catch(() => undefined);
        }}
      />
      <Button
        size="sm"
        variant="outline"
        disabled={!canCompare}
        data-cs-gallery-selection-compare=""
        onClick={onCompare}
      >
        {strings.selection.compare}
      </Button>
      <Button
        size="sm"
        variant="outline"
        data-cs-gallery-selection-remove=""
        onClick={() => {
          setConfirming(true);
        }}
      >
        {strings.selection.remove}
      </Button>
      <span className={styles.spacer} />
      <Button size="sm" variant="ghost" data-cs-gallery-selection-clear="" onClick={onClear}>
        {strings.selection.clear}
      </Button>
      <ConfirmDialog
        open={confirming}
        title={strings.selection.removeTitle(ids.length)}
        description={strings.selection.removeDescription}
        confirmLabel={strings.selection.removeConfirm}
        danger
        busy={busy}
        onConfirm={confirmRemove}
        onCancel={() => {
          setConfirming(false);
        }}
      />
    </div>
  );
}
