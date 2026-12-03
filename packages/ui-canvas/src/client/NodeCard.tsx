/**
 * Individual canvas node card with caption bar, stacked version backplates, media/text preview,
 * stale/running/failed footers, 8-handle resize controls, and inline rename input.
 */
import type { ProjectAsset } from "@cs/api/wire";
import { kindOfMime } from "@cs/asset/types";
import type { AssetId, RecordId, RecordProgress } from "@cs/project/types";
import { IconButton, MediaThumb, ProgressBar, cx } from "@cs/ui-kit";
import { IconEllipsisOutlineRegular, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { useEffect, useRef, useState } from "react";
import { CAPTION_HEIGHT, type NodeBox } from "../shared.ts";
import { captionScaleAt, textScaleAt, type CanvasNodeView } from "./graph.ts";
import styles from "./NodeCard.module.css";
import type { ResizeHandle } from "./resize.ts";
import { strings } from "./strings.ts";

const HANDLES: readonly ResizeHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

const HANDLE_CLASS: Readonly<Record<ResizeHandle, string | undefined>> = {
  nw: styles.nw,
  n: styles.n,
  ne: styles.ne,
  e: styles.e,
  se: styles.se,
  s: styles.s,
  sw: styles.sw,
  w: styles.w,
};

export interface NodeCardProps {
  node: CanvasNodeView;
  box: NodeBox;
  assetById: ReadonlyMap<AssetId, ProjectAsset>;
  zoom: number;
  progress: RecordProgress | undefined;
  selected: boolean;
  highlighted: boolean;
  dimmed: boolean;
  unseen: boolean;
  renaming: boolean;
  onStartDrag: (nodeId: string, event: ReactPointerEvent<HTMLElement>) => void;
  onStartResize: (
    nodeId: string,
    handle: ResizeHandle,
    event: ReactPointerEvent<HTMLElement>,
  ) => void;
  onOpenEditor: (node: CanvasNodeView) => void;
  onOpenMenu: (node: CanvasNodeView, anchorX: number, anchorY: number) => void;
  onCommitRename: (nodeId: string, name: string) => void;
  onCancelRename: () => void;
  onAcceptStale: (recordIds: readonly RecordId[]) => void;
}

function stopPointer(event: ReactPointerEvent<HTMLElement>): void {
  event.stopPropagation();
}

function stopMouse(event: ReactMouseEvent<HTMLElement>): void {
  event.stopPropagation();
}

function nodePositionStyle(box: NodeBox, textScale: number): CSSProperties {
  const style: CSSProperties & Record<"--cs-text-scale", string> = {
    left: `${String(box.x)}px`,
    top: `${String(box.y)}px`,
    width: `${String(box.width)}px`,
    "--cs-text-scale": String(textScale),
  };
  return style;
}

function RenameInput({
  initialName,
  onCommit,
  onCancel,
}: {
  initialName: string;
  onCommit: (nextName: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initialName);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <form
      className={styles.renameForm}
      onPointerDown={stopPointer}
      onSubmit={(event) => {
        event.preventDefault();
        onCommit(draft);
      }}
    >
      <Input
        ref={inputRef}
        className={styles.renameInput}
        data-cs-node-rename-input=""
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => onCommit(draft)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          }
        }}
      />
    </form>
  );
}

export function NodeCard({
  node,
  box,
  assetById,
  zoom,
  progress,
  selected,
  highlighted,
  dimmed,
  unseen,
  renaming,
  onStartDrag,
  onStartResize,
  onOpenEditor,
  onOpenMenu,
  onCommitRename,
  onCancelRename,
  onAcceptStale,
}: NodeCardProps) {
  const captionScale = captionScaleAt(zoom);
  const textScale = textScaleAt(zoom);
  const captionHeight = Math.round(CAPTION_HEIGHT * captionScale);
  const previewFile = node.preview === null ? undefined : assetById.get(node.preview);
  const previewKind = previewFile === undefined ? "file" : kindOfMime(previewFile.mime);
  const previewSrc =
    previewFile === undefined
      ? null
      : (previewFile.thumb_url ?? (previewKind === "image" ? previewFile.url : null));

  const kindLabel = strings.kinds[node.kind] ?? node.kind;
  const progressValue =
    progress?.step != null && progress.step.max > 0
      ? progress.step.value / progress.step.max
      : undefined;

  return (
    <div
      className={cx(
        styles.node,
        selected && styles.selected,
        highlighted && styles.highlighted,
        dimmed && styles.dimmed,
        node.flags.stale && styles.stale,
        node.flags.failed && styles.failed,
      )}
      style={nodePositionStyle(box, textScale)}
      data-cs-canvas-node={node.id}
      data-cs-node-kind={node.kind}
      data-cs-node-versions={String(node.versions.length)}
      data-cs-node-stale={node.flags.stale ? "true" : undefined}
      data-cs-node-unseen={unseen ? "true" : undefined}
      data-cs-node-selected={selected ? "true" : undefined}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpenMenu(node, event.clientX, event.clientY);
      }}
    >
      <div
        className={styles.caption}
        style={{
          height: `${String(captionHeight)}px`,
          transform: captionScale > 1 ? `scale(${String(captionScale)})` : undefined,
        }}
        onPointerDown={(event) => {
          if (renaming) return;
          onStartDrag(node.id, event);
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          onOpenEditor(node);
        }}
      >
        <span className={styles.kindTag}>{kindLabel}</span>
        {renaming ? (
          <RenameInput
            key={node.id}
            initialName={node.node.name ?? node.title}
            onCommit={(nextName) => onCommitRename(node.id, nextName)}
            onCancel={onCancelRename}
          />
        ) : (
          <span className={styles.title} title={node.title} data-cs-node-title="">
            {node.title}
          </span>
        )}
        {node.versions.length > 1 && (
          <span className={styles.versionTag} data-cs-node-version-badge="">
            {strings.node.version(node.versions.length)}
          </span>
        )}
        {unseen && <span className={styles.unseenDot} aria-label={strings.node.unseen} />}
        <span className={styles.menuButton} onPointerDown={stopPointer}>
          <IconButton
            size="sm"
            variant="ghost"
            label={strings.node.openContextMenu}
            data-cs-node-menu-trigger=""
            icon={<IconEllipsisOutlineRegular size={14} />}
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenMenu(node, rect.right, rect.bottom);
            }}
          />
        </span>
      </div>

      <div
        className={styles.frameWrap}
        style={{ width: `${String(box.width)}px`, height: `${String(box.height)}px` }}
      >
        {node.versions.length > 2 && <div className={styles.stackBack2} aria-hidden="true" />}
        {node.versions.length > 1 && <div className={styles.stackBack1} aria-hidden="true" />}

        <div
          className={styles.card}
          data-cs-node-frame=""
          onPointerDown={(event) => onStartDrag(node.id, event)}
          onDoubleClick={(event) => {
            event.stopPropagation();
            onOpenEditor(node);
          }}
        >
          <div className={styles.body}>
            {previewFile !== undefined && node.kind !== "timeline" ? (
              <div className={styles.mediaBox}>
                <MediaThumb
                  className={styles.thumb}
                  ratio={box.width / Math.max(1, box.height)}
                  fit="cover"
                  kind={previewKind}
                  src={previewSrc}
                  alt={node.title}
                  durationSec={previewFile.duration_sec}
                />
              </div>
            ) : (
              <div className={styles.textBody}>
                {node.meta !== null && <div className={styles.metaLine}>{node.meta}</div>}
                {node.summaryText !== null ? (
                  <p className={styles.snippet}>{node.summaryText}</p>
                ) : node.kind === "timeline" && node.timelineClips.length > 0 ? (
                  <div className={styles.timelineStrip}>
                    {node.timelineClips.slice(0, 6).map((clip) => {
                      const clipFile = clip.asset === null ? undefined : assetById.get(clip.asset);
                      const clipKind = clipFile === undefined ? "file" : kindOfMime(clipFile.mime);
                      const clipSrc =
                        clipFile === undefined
                          ? null
                          : (clipFile.thumb_url ?? (clipKind === "image" ? clipFile.url : null));
                      return (
                        <div key={clip.id} className={styles.timelineClipThumb}>
                          <MediaThumb
                            ratio={3 / 2}
                            fit="cover"
                            kind={clipKind}
                            src={clipSrc}
                            alt={clip.id}
                          />
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className={styles.metaLine}>
                    {node.flags.rendering
                      ? strings.node.running
                      : node.flags.failed
                        ? strings.node.failed
                        : strings.node.emptyPreview}
                  </div>
                )}
              </div>
            )}

            {(node.flags.rendering || node.flags.failed || node.flags.stale) && (
              <div
                className={styles.footerBar}
                onPointerDown={stopPointer}
                onDoubleClick={stopMouse}
              >
                {node.flags.rendering ? (
                  <div className={styles.progressWrap}>
                    <div className={styles.progressLabel}>
                      <span>
                        {node.record.status === "pending"
                          ? strings.node.queued
                          : strings.node.running}
                      </span>
                      {progress?.step != null && progress.step.max > 0 && (
                        <span>
                          {progress.step.value}/{progress.step.max}
                        </span>
                      )}
                    </div>
                    <ProgressBar label={strings.node.running} value={progressValue} />
                  </div>
                ) : node.flags.failed ? (
                  <span className={styles.failedBadge} title={node.record.error?.message}>
                    {node.record.error?.message
                      ? strings.node.failedReason(strings.node.failed, node.record.error.message)
                      : strings.node.failed}
                  </span>
                ) : node.flags.stale ? (
                  <>
                    <span className={styles.staleBadge} title={strings.node.staleHint}>
                      {strings.node.stale}
                    </span>
                    {node.acceptStaleIds.length > 0 && (
                      <button
                        type="button"
                        className={styles.acceptStaleBtn}
                        data-cs-node-accept-stale=""
                        onClick={(event) => {
                          event.stopPropagation();
                          onAcceptStale(node.acceptStaleIds);
                        }}
                      >
                        {strings.actions.acceptStale}
                      </button>
                    )}
                  </>
                ) : null}
              </div>
            )}
          </div>
        </div>

        {selected &&
          HANDLES.map((handle) => (
            <div
              key={handle}
              role="separator"
              aria-label={strings.node.resizeHandle(handle)}
              data-cs-resize-handle={handle}
              className={cx(styles.handle, HANDLE_CLASS[handle])}
              onPointerDown={(event) => {
                event.stopPropagation();
                onStartResize(node.id, handle, event);
              }}
            />
          ))}
      </div>
    </div>
  );
}
