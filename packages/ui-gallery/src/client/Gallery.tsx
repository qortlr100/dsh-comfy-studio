// The gallery view: the project's asset library. This file owns the view's state (filter,
// selection, compare) and composes the toolbar, the panes and the grid from what the shell's
// feed holds. Nothing here touches the network: changes go through `actions`.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { EmptyState, Spinner, cx } from "@cs/ui-kit";
import type {} from "@cs/ui-shell/center-view";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, DragEvent, ReactNode } from "react";
import { CompareDialog } from "./CompareDialog.tsx";
import type { GalleryFilter, GalleryInjected } from "./contract.ts";
import { DetailPane } from "./DetailPane.tsx";
import { FolderPane } from "./FolderPane.tsx";
import styles from "./Gallery.module.css";
import { Grid } from "./Grid.tsx";
import type { SelectMode } from "./Grid.tsx";
import { CS_ASSET_DRAG_MIME, FOLDER_ALL, FOLDER_ROOT } from "./ids.ts";
import {
  DEFAULT_FILTER,
  allTags,
  applyFilter,
  foldersOf,
  itemsOf,
  pendingGroups,
  referenceTargetsOf,
  reviewCounts,
  runningRecords,
  toggleSelection,
  workflowChoicesForKind,
} from "./model.ts";
import { PendingGroups } from "./PendingGroups.tsx";
import { RunningStrip } from "./RunningStrip.tsx";
import { SelectionBar } from "./SelectionBar.tsx";
import { strings } from "./strings.ts";
import { Toolbar } from "./Toolbar.tsx";

export type GalleryProps = PropsRuntime<"cs.center.view"> & InjectFace<GalleryInjected>;

/** The compare dialog takes this many assets, at least and at most. */
const COMPARE_MIN = 2;
const COMPARE_MAX = 4;

/**
 * @param event - a drag event.
 * @returns whether the drag carries external OS files (and not internal asset tiles).
 */
function carriesFiles(event: DragEvent<HTMLElement>): boolean {
  const types = Array.from(event.dataTransfer.types);
  return types.includes("Files") && !types.includes(CS_ASSET_DRAG_MIME);
}

/**
 * Allow a drop of files on the view: the browser refuses it unless the over-event is cancelled.
 * @param event - a drag-over event.
 */
function onDragOver(event: DragEvent<HTMLElement>): void {
  if (carriesFiles(event)) event.preventDefault();
}

/**
 * Draw the gallery of the open project. The state restarts when the project changes.
 * @param props - the project view props with the gallery's actions and hooks.
 * @returns the view.
 */
export function Gallery(props: GalleryProps) {
  return <GalleryBody key={props.projectId} {...props} />;
}

function GalleryBody({
  projectId,
  request,
  actions,
  useProject,
  useLabels,
  useProgress,
  useUploads,
}: GalleryProps) {
  const feed = useProject((value) => value);
  const labels = useLabels((value) => value);
  const progress = useProgress((value) => value);
  const uploading = useUploads((value) => value.active);

  const [filter, setFilter] = useState<GalleryFilter>(DEFAULT_FILTER);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);

  // A feed that still holds the previous project's state is not ours to draw.
  const state = feed.projectId === projectId ? feed.state : null;
  const items = useMemo(() => itemsOf(state), [state]);
  const folders = useMemo(() => foldersOf(state), [state]);
  const counts = useMemo(() => reviewCounts(items), [items]);
  const tags = useMemo(() => allTags(items), [items]);
  const running = useMemo(() => runningRecords(state), [state]);
  const referenceTargets = useMemo(() => referenceTargetsOf(state), [state]);
  const visible = useMemo(() => applyFilter(items, filter, folders), [items, filter, folders]);
  // The counts of the folder column follow every filter but the folder.
  const inFolderColumn = useMemo(
    () => applyFilter(items, { ...filter, folder: FOLDER_ALL }, folders),
    [items, filter, folders],
  );
  const groups = useMemo(
    () => pendingGroups(visible, state?.components.proj.records ?? []),
    [visible, state],
  );
  const grouped = filter.review === "pending";
  const shownOrder = useMemo(
    () => (grouped ? groups.flatMap((group) => group.items) : visible),
    [grouped, groups, visible],
  );

  const [handledReqSeq, setHandledReqSeq] = useState<number | null>(null);
  // Consume one-shot focus requests (`csShell.openView(GALLERY_VIEW_ID, { assetId })`) once loaded.
  const requestedAssetId =
    request !== null && request !== undefined && typeof request.target["assetId"] === "string"
      ? request.target["assetId"]
      : null;
  const handlingRequest =
    request !== null &&
    request !== undefined &&
    requestedAssetId !== null &&
    state !== null &&
    handledReqSeq !== request.seq;
  if (handlingRequest) {
    setHandledReqSeq(request.seq);
    if (items.some((item) => item.id === requestedAssetId)) {
      if (!visible.some((item) => item.id === requestedAssetId)) {
        setFilter({ ...DEFAULT_FILTER, review: "all" });
      }
      setSelectedIds([requestedAssetId]);
    }
  }
  useEffect(() => {
    if (request === null || request === undefined || state === null) return;
    if (handledReqSeq === request.seq) request.take();
  }, [request, state, handledReqSeq]);

  // Selected ids that are gone or filtered out drop out.
  const shownIds = useMemo(() => new Set(shownOrder.map((item) => item.id)), [shownOrder]);
  const selection = useMemo(
    () => selectedIds.filter((id) => shownIds.has(id)),
    [selectedIds, shownIds],
  );
  // Adjusting state while rendering (React's way to derive state from changed inputs): the
  // dropped ids leave the state at once instead of after a second render pass.
  if (!handlingRequest && selection.length !== selectedIds.length) setSelectedIds(selection);
  const selectedSet = useMemo(() => new Set(selection), [selection]);
  const selectedItems = useMemo(
    () => selection.flatMap((id) => shownOrder.filter((item) => item.id === id)),
    [selection, shownOrder],
  );

  const uploadFolder =
    filter.folder === FOLDER_ALL || filter.folder === FOLDER_ROOT ? null : filter.folder;
  const openPicker = (): void => {
    fileInput.current?.click();
  };
  const sendFiles = (files: readonly File[]): void => {
    if (files.length > 0) actions.upload(files, uploadFolder);
  };
  const onPicked = (event: ChangeEvent<HTMLInputElement>): void => {
    sendFiles(Array.from(event.target.files ?? []));
    event.target.value = "";
  };

  const onDragEnter = (event: DragEvent<HTMLElement>): void => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  };
  const onDragLeave = (event: DragEvent<HTMLElement>): void => {
    if (!carriesFiles(event)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };
  const onDrop = (event: DragEvent<HTMLElement>): void => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    sendFiles(Array.from(event.dataTransfer.files));
  };

  const onSelect = (id: string, mode: SelectMode): void => {
    setSelectedIds(
      toggleSelection(
        selection,
        id,
        mode,
        shownOrder.map((item) => item.id),
      ),
    );
  };
  const changeFilter = (change: Partial<GalleryFilter>): void => {
    setFilter((current) => ({ ...current, ...change }));
  };
  const clearFilter = (): void => {
    setFilter({ ...DEFAULT_FILTER, review: filter.review });
  };

  const root = (content: ReactNode) => (
    <div
      className={styles.root}
      data-cs-gallery={projectId}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <input
        ref={fileInput}
        className={styles.fileInput}
        type="file"
        multiple
        tabIndex={-1}
        aria-hidden
        data-cs-gallery-file-input=""
        onChange={onPicked}
      />
      {content}
      {dragging && (
        <div className={styles.drop} data-cs-gallery-drop="">
          {strings.upload.drop}
        </div>
      )}
    </div>
  );

  if (state === null) {
    return root(
      feed.phase === "failed" ? (
        <EmptyState title={strings.states.failedTitle} description={feed.error ?? undefined} />
      ) : (
        <div className={styles.centered}>
          <Spinner size={20} label={strings.states.loading} />
        </div>
      ),
    );
  }

  if (items.length === 0) {
    // The first generation of a project runs while the library is still empty: its status and
    // its stop button show here too.
    return root(
      <>
        {running.length > 0 && (
          <RunningStrip records={running} labels={labels} progress={progress} actions={actions} />
        )}
        <EmptyState
          title={strings.states.emptyTitle}
          description={strings.states.emptyDescription}
          action={
            <div className={styles.actions}>
              <Button variant="primary" data-cs-gallery-upload="" onClick={openPicker}>
                {strings.toolbar.upload}
              </Button>
              <Button variant="outline" data-cs-gallery-open-chat="" onClick={actions.showChat}>
                {strings.states.openChat}
              </Button>
            </div>
          }
        />
      </>,
    );
  }

  const [only] = selectedItems;
  const detail = selectedItems.length === 1 ? only : undefined;
  const canCompare = selection.length >= COMPARE_MIN && selection.length <= COMPARE_MAX;
  const showFolders = foldersOpen && detail === undefined;

  return root(
    <>
      <Toolbar
        filter={filter}
        onFilter={changeFilter}
        counts={counts}
        tags={tags}
        uploading={uploading}
        onUpload={openPicker}
        foldersOpen={showFolders}
        folderActive={filter.folder !== FOLDER_ALL}
        onToggleFolders={() => {
          if (!showFolders && detail !== undefined) setSelectedIds([]);
          setFoldersOpen(!showFolders);
        }}
      />
      {running.length > 0 && (
        <RunningStrip records={running} labels={labels} progress={progress} actions={actions} />
      )}
      <div
        className={cx(
          styles.body,
          detail !== undefined && styles.withDetail,
          showFolders && styles.withFolders,
        )}
      >
        <aside className={styles.folders}>
          <FolderPane
            folders={folders}
            items={inFolderColumn}
            selected={filter.folder}
            onSelect={(folder) => {
              changeFilter({ folder });
              setFoldersOpen(false);
            }}
            actions={actions}
            onClose={() => {
              setFoldersOpen(false);
            }}
          />
        </aside>
        <div className={styles.main}>
          {selection.length >= COMPARE_MIN && (
            <SelectionBar
              ids={selection}
              folders={folders}
              actions={actions}
              canCompare={canCompare}
              onCompare={() => {
                setComparing(true);
              }}
              onClear={() => {
                setSelectedIds([]);
              }}
            />
          )}
          {shownOrder.length === 0 && grouped && counts.pending === 0 ? (
            // The review queue is empty: nothing is filtered away, there is just nothing to review.
            <EmptyState
              variant="inline"
              title={strings.states.reviewedTitle}
              description={strings.states.reviewedDescription}
              data-cs-gallery-reviewed=""
            />
          ) : shownOrder.length === 0 ? (
            <EmptyState
              variant="inline"
              title={strings.states.noMatchTitle}
              description={strings.states.noMatchDescription}
              action={
                <Button
                  size="sm"
                  variant="outline"
                  data-cs-gallery-clear-filter=""
                  onClick={clearFilter}
                >
                  {strings.states.clearFilter}
                </Button>
              }
            />
          ) : grouped ? (
            <PendingGroups
              groups={groups}
              selected={selectedSet}
              onSelect={onSelect}
              labels={labels}
              actions={actions}
            />
          ) : (
            <Grid items={visible} selected={selectedSet} onSelect={onSelect} />
          )}
        </div>
        {detail !== undefined && (
          <aside className={styles.detail}>
            <DetailPane
              key={detail.id}
              item={detail}
              folders={folders}
              tagSuggestions={tags}
              madeByLabel={detail.madeBy === null ? null : (labels[detail.madeBy] ?? null)}
              workflowChoices={workflowChoicesForKind(state, detail.kind)}
              referenceTargets={referenceTargets}
              actions={actions}
              onClose={() => {
                setSelectedIds([]);
              }}
            />
          </aside>
        )}
      </div>
      {comparing && canCompare && (
        <CompareDialog
          items={selectedItems}
          onClose={() => {
            setComparing(false);
          }}
        />
      )}
    </>,
  );
}
