// Top-level center view (`cs-timeline`): manages project timeline tabs, URL hash field sync,
// one-shot navigation requests (focus / Gallery insert), empty state drops, and renders `<TimelineEditor>`.

import { kindOfMime } from "@cs/asset/types";
import { soundTrackCount, type Timeline } from "@cs/timeline/types";
import type {} from "@cs/ui-shell/center-view";
import { CiteButton, ConfirmDialog, EmptyState, IconButton, Spinner } from "@cs/ui-kit";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { Button, IconCloseOutlineRegular, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent } from "react";
import type { TimelineFocusRequest, TimelineInjected } from "./contract.ts";
import { CS_ASSET_DRAG_MIME, CS_ASSET_KIND_DRAG_MIME, TIMELINE_FIELD_KEY } from "./ids.ts";
import { strings } from "./strings.ts";
import { TimelineEditor } from "./TimelineEditor.tsx";
import {
  assetsById,
  placeClips,
  placeSounds,
  readTimelineRequest,
  timelineTitle,
  timelinesOf,
} from "./timelines.ts";
import styles from "./TimelineView.module.css";

export type TimelineViewProps = PropsRuntime<"cs.center.view"> & InjectFace<TimelineInjected>;

export function TimelineView(props: TimelineViewProps) {
  return <TimelineBody key={props.projectId} {...props} />;
}

function TimelineBody({
  projectId,
  request,
  viewFields,
  setViewFields,
  actions,
  useProject,
  useProgress,
}: TimelineViewProps) {
  const feed = useProject((value) => value);
  const progress = useProgress((value) => value);
  const state = feed.projectId === projectId ? feed.state : null;
  const timelines = useMemo(() => timelinesOf(state), [state]);

  const [selectedOverrideId, setSelectedOverrideId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ readonly id: string; readonly name: string } | null>(
    null,
  );
  const [confirmDelete, setConfirmDelete] = useState<Timeline | null>(null);
  const [handledReqSeq, setHandledReqSeq] = useState<number | null>(null);
  const [pendingFocus, setPendingFocus] = useState<{
    readonly seq: number;
    readonly timelineId: string;
    readonly clipId: string | null;
    readonly soundId: string | null;
  } | null>(null);
  const [pendingInsert, setPendingInsert] = useState<{
    readonly seq: number;
    readonly assetId: string;
    readonly assetKind: "video" | "audio" | null;
  } | null>(null);

  const hashTimelineId = viewFields?.[TIMELINE_FIELD_KEY];
  const activeTimeline = useMemo(() => {
    if (selectedOverrideId !== null) {
      const matched = timelines.find((entry) => entry.id === selectedOverrideId);
      if (matched !== undefined) return matched;
    }
    if (hashTimelineId !== undefined && hashTimelineId !== "") {
      const matched = timelines.find((entry) => entry.id === hashTimelineId);
      if (matched !== undefined) return matched;
    }
    return timelines[0] ?? null;
  }, [timelines, selectedOverrideId, hashTimelineId]);

  // Clear local override once state catches up or selected timeline disappears.
  if (
    selectedOverrideId !== null &&
    (activeTimeline?.id === selectedOverrideId
      ? hashTimelineId === selectedOverrideId
      : !timelines.some((t) => t.id === selectedOverrideId))
  ) {
    setSelectedOverrideId(null);
  }

  // Parse one-shot openView requests (`focus` vs `insertAssetId`).
  const parsedRequest: TimelineFocusRequest | null =
    request !== null && request !== undefined ? readTimelineRequest(request.target) : null;

  if (
    request !== null &&
    request !== undefined &&
    state !== null &&
    handledReqSeq !== request.seq
  ) {
    setHandledReqSeq(request.seq);
    if (parsedRequest?.kind === "focus") {
      if (timelines.some((entry) => entry.id === parsedRequest.timelineId)) {
        setSelectedOverrideId(parsedRequest.timelineId);
        if (parsedRequest.clipId !== null || parsedRequest.soundId !== null) {
          setPendingFocus({
            seq: request.seq,
            timelineId: parsedRequest.timelineId,
            clipId: parsedRequest.clipId,
            soundId: parsedRequest.soundId,
          });
        }
      }
    } else if (parsedRequest?.kind === "insert") {
      setPendingInsert({
        seq: request.seq,
        assetId: parsedRequest.assetId,
        assetKind: parsedRequest.assetKind,
      });
    }
  }

  useEffect(() => {
    if (request === null || request === undefined || state === null) return;
    if (handledReqSeq === request.seq) request.take();
  }, [request, state, handledReqSeq]);

  // Sync URL hash `timeline` field cleanly with active timeline selection.
  useEffect(() => {
    if (state === null || setViewFields === undefined) return;
    const expected = activeTimeline?.id ?? null;
    const current = viewFields?.[TIMELINE_FIELD_KEY] ?? null;
    if (expected !== current) {
      setViewFields({ [TIMELINE_FIELD_KEY]: expected }, { history: "replace" });
    }
  }, [state, activeTimeline, viewFields, setViewFields]);

  // Execute one-shot insertion queued from Gallery ("타임라인에 넣기") once per request seq.
  const inFlightInsertSeqRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (pendingInsert === null || state === null) return;
    if (inFlightInsertSeqRef.current === pendingInsert.seq) return;
    inFlightInsertSeqRef.current = pendingInsert.seq;
    const insertReq = pendingInsert;
    const asset = assetsById(state).get(insertReq.assetId);
    const detectedKind =
      insertReq.assetKind ?? (asset !== undefined ? kindOfMime(asset.mime) : "file");
    if (detectedKind !== "video" && detectedKind !== "audio") {
      queueMicrotask(() => {
        if (mountedRef.current) {
          setPendingInsert((curr) => (curr?.seq === insertReq.seq ? null : curr));
        }
      });
      actions.reportWarning(strings.tracks.dropUnsupported);
      return;
    }
    const targetTimeline = activeTimeline;
    const endSec =
      targetTimeline === null
        ? 0
        : detectedKind === "video"
          ? Math.max(
              0,
              ...placeClips(state, targetTimeline)
                .clips.filter((c) => c.track === 0)
                .map((c) => c.endSec),
            )
          : Math.max(
              0,
              ...placeSounds(state, targetTimeline)
                .sounds.filter((s) => s.track === 0)
                .map((s) => s.endSec),
            );
    const tracks = targetTimeline === null ? 1 : soundTrackCount(targetTimeline);

    void actions
      .insertAssetFromGallery(
        timelines,
        targetTimeline?.id ?? null,
        insertReq.assetId,
        asset?.name ?? insertReq.assetId,
        detectedKind,
        tracks,
        endSec,
      )
      .then((resultingTimelineId) => {
        if (!mountedRef.current) return undefined;
        setPendingInsert((curr) => (curr?.seq === insertReq.seq ? null : curr));
        if (resultingTimelineId !== null) {
          setSelectedOverrideId(resultingTimelineId);
          setViewFields?.({ [TIMELINE_FIELD_KEY]: resultingTimelineId }, { history: "replace" });
        }
        return undefined;
      });
  }, [pendingInsert, state, timelines, activeTimeline, actions, setViewFields]);

  const selectTimeline = useCallback(
    (timelineId: string): void => {
      setSelectedOverrideId(timelineId);
      setViewFields?.({ [TIMELINE_FIELD_KEY]: timelineId }, { history: "push" });
    },
    [setViewFields],
  );

  const clearFocusRequest = useCallback((): void => {
    setPendingFocus(null);
  }, []);

  const handleEmptyDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (state === null) return;
    const draggedId = event.dataTransfer.getData(CS_ASSET_DRAG_MIME);
    if (draggedId !== "") {
      event.preventDefault();
      event.stopPropagation();
      const rawKind = event.dataTransfer.getData(CS_ASSET_KIND_DRAG_MIME).toLowerCase();
      const asset = assetsById(state).get(draggedId);
      const kind =
        rawKind === "video" || rawKind === "audio"
          ? rawKind
          : asset !== undefined
            ? kindOfMime(asset.mime)
            : "file";
      if (kind !== "video" && kind !== "audio") {
        actions.reportWarning(strings.tracks.dropUnsupported);
        return;
      }
      void actions
        .insertAssetFromGallery(timelines, null, draggedId, asset?.name ?? draggedId, kind, 1, 0)
        .then((id) => {
          if (id !== null) selectTimeline(id);
          return undefined;
        });
      return;
    }

    const file = event.dataTransfer.files[0];
    if (file !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      const mime = file.type.toLowerCase();
      if (!mime.startsWith("video/") && !mime.startsWith("audio/")) {
        actions.reportWarning(strings.tracks.dropUnsupported);
        return;
      }
      const kind = mime.startsWith("video/") ? "video" : "sound";
      void actions
        .uploadAndAdd(file, {
          timelineId: null,
          timelineName: strings.tabs.defaultTitle(1),
          kind,
          track: 0,
          trackName: kind === "video" ? strings.tracks.videoSingle : strings.tracks.soundN(1),
          startSec: 0,
        })
        .then((id) => {
          if (id !== null) selectTimeline(id);
          return undefined;
        });
    }
  };

  if (state === null) {
    return (
      <div className={styles.root} data-cs-timeline={projectId}>
        <div className={styles.centered}>
          {feed.phase === "failed" ? (
            <EmptyState title={strings.states.failedTitle} description={feed.error ?? undefined} />
          ) : (
            <Spinner size={20} label={strings.states.loading} />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.root} data-cs-timeline={projectId}>
      <div className={styles.headerBar}>
        <div role="tablist" aria-label={strings.tabs.aria} className={styles.tabs}>
          {timelines.map((entry, idx) => {
            const title = timelineTitle(entry, idx + 1);
            const selected = activeTimeline?.id === entry.id;
            if (renaming?.id === entry.id) {
              return (
                <div key={entry.id} className={styles.tabRename}>
                  <Input
                    autoFocus
                    aria-label={strings.tabs.renameAria}
                    value={renaming.name}
                    data-cs-timeline-tab-rename={entry.id}
                    onChange={(event) => {
                      setRenaming({ id: entry.id, name: event.currentTarget.value });
                    }}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                      if (event.key === "Enter") {
                        const trimmed = renaming.name.trim();
                        setRenaming(null);
                        if (trimmed !== "" && trimmed !== title) {
                          void actions.renameTimeline(entry.id, trimmed);
                        }
                      }
                      if (event.key === "Escape") setRenaming(null);
                    }}
                    onBlur={() => {
                      const trimmed = renaming.name.trim();
                      setRenaming(null);
                      if (trimmed !== "" && trimmed !== title) {
                        void actions.renameTimeline(entry.id, trimmed);
                      }
                    }}
                  />
                </div>
              );
            }
            return (
              <div key={entry.id} className={styles.tabGroup}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-cs-timeline-tab={entry.id}
                  className={styles.tab}
                  onClick={() => {
                    selectTimeline(entry.id);
                  }}
                  onDoubleClick={() => {
                    setRenaming({ id: entry.id, name: title });
                  }}
                >
                  {title}
                </button>
                {selected && (
                  <IconButton
                    icon={<IconCloseOutlineRegular size={12} />}
                    label={strings.tabs.delete}
                    size="sm"
                    data-cs-timeline-tab-delete={entry.id}
                    onClick={() => {
                      setConfirmDelete(entry);
                    }}
                  />
                )}
              </div>
            );
          })}
          <Button
            size="sm"
            variant="outline"
            data-cs-timeline-new=""
            onClick={() => {
              void actions.createTimeline().then((createdId) => {
                if (createdId !== null) selectTimeline(createdId);
                return undefined;
              });
            }}
          >
            + {strings.tabs.newTimeline}
          </Button>
        </div>

        {activeTimeline !== null && (
          <div className={styles.headerActions}>
            <Button
              size="sm"
              variant="outline"
              data-cs-timeline-rename-btn=""
              onClick={() => {
                setRenaming({ id: activeTimeline.id, name: timelineTitle(activeTimeline) });
              }}
            >
              {strings.tabs.rename}
            </Button>
            <CiteButton
              data-cs-timeline-cite=""
              onCite={() => {
                actions.citeTimeline(activeTimeline.id, timelineTitle(activeTimeline));
              }}
            />
          </div>
        )}
      </div>

      {activeTimeline === null ? (
        <div
          className={styles.emptyWrap}
          onDragOver={(event) => {
            if (
              event.dataTransfer.types.includes(CS_ASSET_DRAG_MIME) ||
              event.dataTransfer.types.includes("Files")
            ) {
              event.preventDefault();
            }
          }}
          onDrop={handleEmptyDrop}
        >
          <EmptyState
            title={strings.states.emptyTitle}
            description={strings.states.emptyDescription}
            action={
              <div className={styles.emptyActions}>
                <Button
                  variant="primary"
                  data-cs-timeline-empty-create=""
                  onClick={() => {
                    void actions.createTimeline().then((createdId) => {
                      if (createdId !== null) selectTimeline(createdId);
                      return undefined;
                    });
                  }}
                >
                  {strings.tabs.newTimeline}
                </Button>
                <Button
                  variant="outline"
                  data-cs-timeline-open-assets=""
                  onClick={actions.openRightAssets}
                >
                  {strings.states.openRightAssets}
                </Button>
              </div>
            }
          />
        </div>
      ) : (
        <TimelineEditor
          key={`${projectId}:${activeTimeline.id}`}
          projectId={projectId}
          timeline={activeTimeline}
          state={state}
          progress={progress}
          actions={actions}
          focusRequest={pendingFocus?.timelineId === activeTimeline.id ? pendingFocus : null}
          onClearFocusRequest={clearFocusRequest}
        />
      )}

      <ConfirmDialog
        open={confirmDelete !== null}
        danger
        title={confirmDelete === null ? "" : strings.tabs.deleteTitle(timelineTitle(confirmDelete))}
        description={strings.tabs.deleteDescription}
        confirmLabel={strings.tabs.deleteConfirm}
        onConfirm={() => {
          const target = confirmDelete;
          setConfirmDelete(null);
          if (target === null) return;
          void actions.deleteTimeline(target.id, timelineTitle(target));
        }}
        onCancel={() => {
          setConfirmDelete(null);
        }}
      />
    </div>
  );
}
