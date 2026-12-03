// The gallery's detail column: one asset's preview, review state, facts, tags, folder, and the
// download and delete buttons. It draws the asset it is handed and calls the actions; what it
// shows changes when the project is read again. Test handles: `data-cs-gallery-detail="<id>"`,
// `-close`, `-adopt`, `-hold`, `-tags`, `-folder`, `-download`, `-delete`, `-preview`.

import { Button, ImageLightbox, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import type { TagTone } from "@deepseek-ai/dsh-client-ui-primitives";
import { IconCloseOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import { ASSET_LIMITS } from "@cs/asset/types";
import type { AssetReview } from "@cs/asset/types";
import {
  CiteButton,
  ConfirmDialog,
  DataList,
  IconButton,
  MediaThumb,
  Select,
  TagInput,
  formatBytes,
  formatDateTime,
  formatDimensions,
  formatDuration,
} from "@cs/ui-kit";
import type { DataListItem } from "@cs/ui-kit";
import { useCallback, useState } from "react";
import { AddToReferenceDialog } from "./AddToReferenceDialog.tsx";
import styles from "./DetailPane.module.css";
import { folderOptions } from "./model.ts";
import type { DetailPaneProps } from "./parts.ts";
import { strings } from "./strings.ts";
import { UseInWorkflowDialog } from "./UseInWorkflowDialog.tsx";

const REVIEW_TONE: Record<AssetReview, TagTone> = {
  adopted: "success",
  pending: "warning",
  held: "neutral",
};

/** The `value` of the folder option that means "no folder". */
const ROOT_VALUE = "";

/**
 * @param added - the list after the change.
 * @param before - the list before it.
 * @returns what the change added and what it removed.
 */
function diffTags(
  added: readonly string[],
  before: readonly string[],
): { add: string[]; remove: string[] } {
  return {
    add: added.filter((tag) => !before.includes(tag)),
    remove: before.filter((tag) => !added.includes(tag)),
  };
}

/** The asset's picture, player or placeholder. An image opens large on a click. */
function Preview({ item }: Pick<DetailPaneProps, "item">) {
  const [large, setLarge] = useState(false);
  const closeLarge = useCallback(() => {
    setLarge(false);
  }, []);
  if (item.kind === "image") {
    return (
      <>
        <button
          type="button"
          className={styles.previewButton}
          title={strings.detail.previewOpen}
          aria-label={strings.detail.previewOpen}
          data-cs-gallery-detail-preview=""
          onClick={() => {
            setLarge(true);
          }}
        >
          <img className={styles.image} src={item.url} alt={item.name} draggable={false} />
        </button>
        {large && (
          <ImageLightbox
            src={item.url}
            alt={item.name}
            labels={{
              dialog: strings.detail.lightboxDialog,
              close: strings.detail.lightboxClose,
            }}
            onClose={closeLarge}
          />
        )}
      </>
    );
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
 * @param props - the asset and who made it.
 * @returns the facts of the asset; a fact with no value is left out.
 */
function factsOf({ item, madeByLabel }: Pick<DetailPaneProps, "item" | "madeByLabel">) {
  const origin =
    item.origin === "import" ? strings.detail.originImport : (madeByLabel ?? item.madeBy ?? "");
  const rows: DataListItem[] = [
    { label: strings.detail.factType, value: item.mime },
    { label: strings.detail.factDimensions, value: formatDimensions(item.width, item.height) },
    { label: strings.detail.factDuration, value: formatDuration(item.durationSec) },
    { label: strings.detail.factBytes, value: formatBytes(item.sizeBytes) },
    { label: strings.detail.factAdded, value: formatDateTime(item.addedAt) },
    { label: strings.detail.factOrigin, value: origin },
  ];
  return rows.filter((row) => row.value !== "");
}

/** The body of the column for one asset; the column keys it by the asset's id. */
function DetailBody({
  item,
  folders,
  tagSuggestions,
  madeByLabel,
  workflowChoices,
  referenceTargets,
  actions,
  onClose,
}: DetailPaneProps) {
  const [confirming, setConfirming] = useState(false);
  const [sendDialog, setSendDialog] = useState<"workflow" | "reference" | null>(null);
  // What the user just typed or picked, kept while the request is out. The asset's own value
  // takes over again when the project is read again or the request fails.
  // Each is tied to the value it was made against (`base`), so it lapses by itself when the
  // asset's own value changes.
  const [pendingTags, setPendingTags] = useState<{ base: string; value: string[] } | null>(null);
  const [pendingFolder, setPendingFolder] = useState<{ base: string; value: string } | null>(null);
  const tagsBase = item.tags.join("\n");
  const folderBase = item.folder ?? ROOT_VALUE;

  const shownTags = pendingTags?.base === tagsBase ? pendingTags.value : item.tags;
  const shownFolder = pendingFolder?.base === folderBase ? pendingFolder.value : folderBase;

  const changeTags = (next: string[]): void => {
    const { add, remove } = diffTags(next, shownTags);
    if (add.length === 0 && remove.length === 0) return;
    setPendingTags({ base: tagsBase, value: next });
    const run = async (): Promise<void> => {
      const done = await actions.tag([item.id], add, remove);
      if (!done) setPendingTags(null);
    };
    void run();
  };

  const changeFolder = (value: string): void => {
    if (value === shownFolder) return;
    setPendingFolder({ base: folderBase, value });
    const run = async (): Promise<void> => {
      const done = await actions.move([item.id], value === ROOT_VALUE ? null : value);
      if (!done) setPendingFolder(null);
    };
    void run();
  };

  const confirmDelete = (): void => {
    setConfirming(false);
    void actions.remove([item.id]).then((done) => {
      if (done) onClose();
      return done;
    });
  };

  const facts = factsOf({ item, madeByLabel });
  const options = [
    { value: ROOT_VALUE, label: strings.detail.folderRoot },
    ...folderOptions(folders),
  ];
  const timelineKind = item.kind === "video" || item.kind === "audio" ? item.kind : null;

  return (
    <>
      <div className={styles.header}>
        <h3 className={styles.name}>{item.name}</h3>
        <IconButton
          icon={<IconCloseOutlineRegular size={16} />}
          label={strings.detail.close}
          size="sm"
          data-cs-gallery-detail-close=""
          onClick={onClose}
        />
      </div>
      <div className={styles.body}>
        <div className={styles.preview}>
          <Preview item={item} />
        </div>
        <div className={styles.review}>
          <Tag tone={REVIEW_TONE[item.review]}>{strings.detail.reviewLabels[item.review]}</Tag>
          <div className={styles.reviewButtons}>
            {item.review !== "adopted" && (
              <Button
                variant="outline"
                size="sm"
                data-cs-gallery-detail-adopt=""
                onClick={() => {
                  void actions.review([item.id], "adopted");
                }}
              >
                {strings.detail.adopt}
              </Button>
            )}
            {item.review !== "held" && (
              <Button
                variant="outline"
                size="sm"
                data-cs-gallery-detail-hold=""
                onClick={() => {
                  void actions.review([item.id], "held");
                }}
              >
                {strings.detail.hold}
              </Button>
            )}
          </div>
        </div>
        <div className={styles.sendActions}>
          <CiteButton
            data-cs-gallery-detail-cite=""
            onCite={() => {
              actions.cite(item.id, item.name);
            }}
          />
          {item.kind !== "file" && (
            <Button
              variant="outline"
              size="sm"
              data-cs-gallery-detail-use-workflow=""
              onClick={() => {
                setSendDialog("workflow");
              }}
            >
              {strings.detail.useInWorkflow}
            </Button>
          )}
          {timelineKind !== null && (
            <Button
              variant="outline"
              size="sm"
              data-cs-gallery-detail-insert-timeline=""
              onClick={() => {
                actions.insertIntoTimeline(item.id, timelineKind);
              }}
            >
              {strings.detail.insertIntoTimeline}
            </Button>
          )}
          {item.kind === "image" && (
            <Button
              variant="outline"
              size="sm"
              data-cs-gallery-detail-add-ref=""
              onClick={() => {
                setSendDialog("reference");
              }}
            >
              {strings.detail.addToReference}
            </Button>
          )}
        </div>
        <DataList items={facts} data-cs-gallery-detail-facts="" />
        <div className={styles.group}>
          <span className={styles.groupLabel}>{strings.detail.tags}</span>
          <TagInput
            value={shownTags}
            suggestions={tagSuggestions}
            max={ASSET_LIMITS.tagsPerAsset}
            placeholder={strings.detail.tagPlaceholder}
            aria-label={strings.detail.tags}
            data-cs-gallery-detail-tags=""
            onChange={changeTags}
          />
        </div>
        <div className={styles.group} data-cs-gallery-detail-folder="">
          <span className={styles.groupLabel}>{strings.detail.folder}</span>
          <Select
            fullWidth
            value={shownFolder}
            options={options}
            aria-label={strings.detail.folder}
            onChange={changeFolder}
          />
        </div>
      </div>
      <div className={styles.footer}>
        <a
          className={styles.download}
          href={item.url}
          download={item.name}
          data-cs-gallery-detail-download=""
        >
          {strings.detail.download}
        </a>
        <Button
          variant="outline"
          size="sm"
          data-cs-gallery-detail-delete=""
          onClick={() => {
            setConfirming(true);
          }}
        >
          {strings.detail.delete}
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        danger
        title={strings.detail.deleteTitle(item.name)}
        description={strings.detail.deleteDescription}
        confirmLabel={strings.detail.deleteConfirm}
        onConfirm={confirmDelete}
        onCancel={() => {
          setConfirming(false);
        }}
      />
      {sendDialog === "workflow" && (
        <UseInWorkflowDialog
          choices={workflowChoices}
          onSubmit={(workflowId, fieldId) => {
            actions.useInWorkflow(workflowId, fieldId, item.id);
          }}
          onClose={() => {
            setSendDialog(null);
          }}
        />
      )}
      {sendDialog === "reference" && (
        <AddToReferenceDialog
          assetId={item.id}
          targets={referenceTargets}
          onSubmit={actions.addToReference}
          onClose={() => {
            setSendDialog(null);
          }}
        />
      )}
    </>
  );
}

/**
 * Draw the detail column of one asset.
 * @param props - the asset, the folders, the tag suggestions and the asset actions.
 * @returns the column.
 */
export function DetailPane(props: DetailPaneProps) {
  return (
    <div className={styles.root} data-cs-gallery-detail={props.item.id}>
      <DetailBody key={props.item.id} {...props} />
    </div>
  );
}
