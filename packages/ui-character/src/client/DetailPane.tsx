// The detail column: one item's name and actions, then the portrait, the profile form and the
// reference images. Deleting asks first.

import {
  Button,
  IconChevronLeftOutlineRegular,
  IconTrashOutlineRegular,
  Tag,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { CiteButton, ConfirmDialog } from "@cs/ui-kit";
import type { MediaPickerItem } from "@cs/ui-kit";
import { useState } from "react";
import type { AssetView, RefActions, RefItem, RefSlice } from "./contract.ts";
import styles from "./Detail.module.css";
import type { KindDescriptor } from "./kinds.ts";
import { PortraitBlock } from "./PortraitBlock.tsx";
import { ProfileForm } from "./ProfileForm.tsx";
import { ReferencesBlock } from "./ReferencesBlock.tsx";
import { strings } from "./strings.ts";

export interface DetailPaneProps {
  kind: KindDescriptor;
  item: RefItem;
  slice: RefSlice;
  views: ReadonlyMap<string, AssetView>;
  choices: readonly MediaPickerItem[];
  /** An agent's proposal for this item waits for the user. */
  proposal: boolean;
  /** Whether the project state has caught up with a record a call of ours wrote. */
  knows: (record: string) => boolean;
  actions: RefActions;
  /** Back to the list; the button shows only where the view is too narrow for both columns. */
  onBack: () => void;
}

/**
 * Draw the detail column of one item. Key it by the item so its drafts and dialogs start afresh
 * for each.
 * @param props - the kind, the item, the kind's slice, the asset files and the actions.
 * @returns the column.
 */
export function DetailPane({
  kind,
  item,
  slice,
  views,
  choices,
  proposal,
  knows,
  actions,
  onBack,
}: DetailPaneProps) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const said = kind.strings;
  const portrait = item.portrait === null ? null : (views.get(item.portrait) ?? null);

  return (
    <div className={styles.root} data-cs-char-detail={item.id}>
      <div className={styles.header}>
        <Button
          size="sm"
          variant="ghost"
          icon={<IconChevronLeftOutlineRegular />}
          aria-label={said.detail.backLabel}
          data-cs-char-back=""
          onClick={onBack}
        >
          {strings.detail.back}
        </Button>
        <h2 className={styles.title} data-cs-char-detail-name="">
          {item.name}
        </h2>
        <div className={styles.headerActions}>
          {proposal && (
            <span data-cs-char-detail-proposal="">
              <Tag tone="info">{strings.list.proposal}</Tag>
            </span>
          )}
          <CiteButton
            data-cs-char-cite=""
            onCite={() => {
              actions.cite(item.id, item.name);
            }}
          />
          <Button
            size="sm"
            variant="outline"
            icon={<IconTrashOutlineRegular />}
            data-cs-char-delete=""
            onClick={() => {
              setConfirming(true);
            }}
          >
            {strings.detail.delete}
          </Button>
        </div>
      </div>
      <div className={styles.body}>
        {proposal && <p className={styles.muted}>{said.detail.proposalNote}</p>}
        {item.copied_from !== undefined && <p className={styles.muted}>{said.detail.copiedFrom}</p>}
        <PortraitBlock item={item} portrait={portrait} choices={choices} actions={actions} />
        <ProfileForm kind={kind} item={item} slice={slice} knows={knows} actions={actions} />
        <ReferencesBlock
          kind={kind}
          item={item}
          slice={slice}
          views={views}
          choices={choices}
          actions={actions}
        />
      </div>
      <ConfirmDialog
        open={confirming}
        danger
        busy={busy}
        title={said.deleteDialog.title}
        description={said.deleteDialog.description(item.name)}
        confirmLabel={strings.deleteDialog.confirm}
        onCancel={() => {
          setConfirming(false);
        }}
        onConfirm={() => {
          setBusy(true);
          // Done or failed (the failure is in the toast), the question is over.
          const run = async (): Promise<void> => {
            await actions.remove(item.id, item.name);
            setBusy(false);
            setConfirming(false);
          };
          void run();
        }}
      />
    </div>
  );
}
