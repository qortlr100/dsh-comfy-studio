/**
 * Floating node inspector & editor panel: switches across stacked node versions, previews full
 * images/video/audio/document text, triggers one-click generator reruns ("같은 설정 재실행"),
 * opens dedicated screens, cites into chat, or requests removal from canvas.
 */
import type { ProjectAsset, WireState } from "@cs/api/wire";
import { kindOfMime } from "@cs/asset/types";
import type { AssetId, RecordId } from "@cs/project/types";
import { CiteButton, IconButton, MediaThumb, cx } from "@cs/ui-kit";
import { Button, IconCloseOutlineRegular, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import { useEffect, useMemo, useState } from "react";
import type { CanvasActions } from "./actions.ts";
import { targetForNode, type CanvasGraph, type CanvasNodeView } from "./graph.ts";
import { EDITOR_RECT_STORAGE_KEY } from "./ids.ts";
import styles from "./NodeEditor.module.css";
import { buildRerunPlan, isRerunnableOperation } from "./rerun.ts";
import {
  defaultEditorRect,
  fitEditorRect,
  moveEditorRect,
  resizeEditorRect,
  type EditorArea,
  type EditorRect,
} from "./resize.ts";
import { strings } from "./strings.ts";

export interface NodeEditorProps {
  node: CanvasNodeView;
  graph: CanvasGraph;
  state: WireState;
  area: EditorArea;
  actions: CanvasActions;
  onClose: () => void;
  onRequestRemove: (nodeIds: readonly string[]) => void;
}

function readStoredRect(area: EditorArea): EditorRect {
  try {
    const raw = window.localStorage.getItem(EDITOR_RECT_STORAGE_KEY);
    if (raw === null) return defaultEditorRect(area);
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "x" in parsed &&
      "y" in parsed &&
      "width" in parsed &&
      "height" in parsed &&
      typeof parsed.x === "number" &&
      typeof parsed.y === "number" &&
      typeof parsed.width === "number" &&
      typeof parsed.height === "number"
    ) {
      return fitEditorRect(
        { x: parsed.x, y: parsed.y, width: parsed.width, height: parsed.height },
        area,
      );
    }
  } catch {
    // Ignore storage errors and use centered default rect.
  }
  return defaultEditorRect(area);
}

function writeStoredRect(rect: EditorRect): void {
  try {
    window.localStorage.setItem(EDITOR_RECT_STORAGE_KEY, JSON.stringify(rect));
  } catch {
    // Best-effort persistence only.
  }
}

export function NodeEditor(props: NodeEditorProps) {
  return <NodeEditorBody key={props.node.id} {...props} />;
}

function NodeEditorBody({
  node,
  graph,
  state,
  area,
  actions,
  onClose,
  onRequestRemove,
}: NodeEditorProps) {
  const [rect, setRect] = useState<EditorRect>(() => readStoredRect(area));
  const [knownLatest, setKnownLatest] = useState<RecordId>(node.record.id);
  const [selectedVersion, setSelectedVersion] = useState<RecordId>(node.record.id);
  const [selectedAsset, setSelectedAsset] = useState<AssetId | null>(node.preview);
  const [prevVersionKey, setPrevVersionKey] = useState<string>(
    `${node.record.id}:${String(node.preview)}`,
  );
  const [loadedDoc, setLoadedDoc] = useState<{ blobId: string; text: string | null } | null>(null);
  const [rerunning, setRerunning] = useState(false);
  const [rerunProblem, setRerunProblem] = useState<string | null>(null);

  // Follow newly stacked versions automatically while inspecting a live node.
  if (knownLatest !== node.record.id) {
    setKnownLatest(node.record.id);
    setSelectedVersion(node.record.id);
    setRerunProblem(null);
  }

  const viewed = useMemo(
    () => graph.atVersion(node, selectedVersion),
    [graph, node, selectedVersion],
  );
  const versionKey = `${viewed.record.id}:${String(viewed.preview)}`;
  if (prevVersionKey !== versionKey) {
    setPrevVersionKey(versionKey);
    setSelectedAsset(viewed.preview);
    setRerunProblem(null);
  }

  useEffect(() => {
    const blobId = viewed.docBlobId;
    if (blobId === null) return undefined;
    let cancelled = false;
    void (async () => {
      const text = await actions.readDocText(blobId);
      if (!cancelled) {
        setLoadedDoc({ blobId, text });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [viewed.docBlobId, actions]);

  const fittedRect = useMemo(() => fitEditorRect(rect, area), [rect, area]);
  const docLoading = viewed.docBlobId !== null && loadedDoc?.blobId !== viewed.docBlobId;
  const docText =
    viewed.docBlobId !== null && loadedDoc?.blobId === viewed.docBlobId ? loadedDoc.text : null;

  const activeFile: ProjectAsset | undefined =
    selectedAsset === null ? undefined : graph.assetById.get(selectedAsset);
  const activeMime = activeFile === undefined ? null : kindOfMime(activeFile.mime);
  const target = useMemo(() => targetForNode(viewed), [viewed]);
  const rerunnable = isRerunnableOperation(viewed.record.operation);
  const rerunPlan = useMemo(
    () => (rerunnable ? buildRerunPlan(viewed.record, state) : null),
    [rerunnable, viewed.record, state],
  );

  const startDrag = (mode: "move" | "resize", startX: number, startY: number): void => {
    const origin = fittedRect;
    let latest = origin;
    const onMove = (ev: PointerEvent): void => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      latest =
        mode === "move"
          ? moveEditorRect(origin, dx, dy, area)
          : resizeEditorRect(origin, dx, dy, area);
      setRect(latest);
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      writeStoredRect(latest);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleRerun = async (): Promise<void> => {
    if (rerunPlan?.call === null || rerunPlan?.call === undefined || rerunning) return;
    setRerunning(true);
    setRerunProblem(null);
    const outcome = await actions.rerun(rerunPlan.call);
    setRerunning(false);
    if (!outcome.ok && outcome.problems.length > 0) {
      setRerunProblem(outcome.problems.join(" "));
    }
  };

  return (
    <section
      className={styles.panel}
      data-cs-canvas-editor={node.id}
      aria-label={viewed.title}
      style={{
        left: `${String(fittedRect.x)}px`,
        top: `${String(fittedRect.y)}px`,
        width: `${String(fittedRect.width)}px`,
        height: `${String(fittedRect.height)}px`,
      }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <header
        className={styles.header}
        aria-label={strings.editor.moveHeader}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          startDrag("move", event.clientX, event.clientY);
        }}
      >
        <div className={styles.titleGroup}>
          <Tag tone="neutral">{strings.kinds[viewed.kind] ?? viewed.kind}</Tag>
          <h3 className={styles.title} data-cs-editor-title="">
            {viewed.title}
          </h3>
        </div>
        <div onPointerDown={(event) => event.stopPropagation()}>
          <IconButton
            size="sm"
            variant="ghost"
            label={strings.actions.close}
            data-cs-editor-close=""
            icon={<IconCloseOutlineRegular size={16} />}
            onClick={onClose}
          />
        </div>
      </header>

      <div className={styles.body}>
        {node.versions.length > 0 && (
          <div className={styles.versions} data-cs-editor-versions="">
            <span className={styles.versionsLabel}>{strings.editor.versions}</span>
            {node.versions.map((verId, index) => {
              const active = verId === viewed.record.id;
              return (
                <button
                  key={verId}
                  type="button"
                  data-cs-editor-version={verId}
                  aria-pressed={active}
                  className={cx(styles.versionChip, active && styles.versionChipActive)}
                  onClick={() => setSelectedVersion(verId)}
                >
                  {strings.editor.versionChip(index + 1)}
                </button>
              );
            })}
          </div>
        )}

        {node.flags.stale && (
          <div className={styles.noticeWarn} data-cs-editor-stale="">
            <span>{strings.node.staleHint}</span>
            {node.acceptStaleIds.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                data-cs-canvas-accept-stale=""
                onClick={() => void actions.acceptStale(node.acceptStaleIds)}
              >
                {strings.actions.acceptStale}
              </Button>
            )}
          </div>
        )}

        {viewed.flags.failed && (
          <div className={styles.noticeError}>
            {viewed.record.error?.message
              ? strings.editor.failedDetail(viewed.record.error.message)
              : strings.node.failed}
          </div>
        )}

        <div className={styles.preview}>
          {activeFile !== undefined ? (
            activeMime === "image" ? (
              <img className={styles.previewImage} src={activeFile.url} alt={viewed.title} />
            ) : activeMime === "video" ? (
              <video className={styles.previewVideo} src={activeFile.url} controls playsInline />
            ) : activeMime === "audio" ? (
              <audio className={styles.previewAudio} src={activeFile.url} controls />
            ) : (
              <a
                className={styles.linkAnchor}
                href={activeFile.url}
                target="_blank"
                rel="noreferrer noopener"
              >
                {activeFile.name}
              </a>
            )
          ) : viewed.docBlobId !== null ? (
            docLoading ? (
              <p className={styles.hint}>{strings.editor.loadingText}</p>
            ) : (
              <pre className={styles.docText} data-cs-editor-doc-text="">
                {docText ?? viewed.summaryText ?? ""}
              </pre>
            )
          ) : viewed.linkUrl !== null ? (
            <a
              className={styles.linkAnchor}
              href={viewed.linkUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              {viewed.linkUrl}
            </a>
          ) : viewed.summaryText !== null ? (
            <p className={styles.summaryBlock}>{viewed.summaryText}</p>
          ) : (
            <p className={styles.hint}>
              {viewed.flags.rendering ? strings.node.running : strings.editor.noVersionPreview}
            </p>
          )}

          {viewed.assets.length > 1 && (
            <div className={styles.multiGrid}>
              {viewed.assets.map((assetId) => {
                const file = graph.assetById.get(assetId);
                if (file === undefined) return null;
                const kind = kindOfMime(file.mime);
                return (
                  <MediaThumb
                    key={assetId}
                    ratio={1}
                    fit="cover"
                    kind={kind}
                    src={file.thumb_url ?? (kind === "image" ? file.url : null)}
                    alt={file.name}
                    selected={selectedAsset === assetId}
                    onClick={() => setSelectedAsset(assetId)}
                  />
                );
              })}
            </div>
          )}
        </div>

        {viewed.summaryText !== null &&
          viewed.docBlobId === null &&
          viewed.linkUrl === null &&
          activeFile !== undefined && <p className={styles.summaryBlock}>{viewed.summaryText}</p>}

        {rerunPlan?.block === "cut" && (
          <p className={styles.hint}>{strings.editor.rerunBlockedCut}</p>
        )}
        {rerunPlan?.block === "media" && (
          <p className={styles.hint}>{strings.editor.rerunBlockedMedia}</p>
        )}
        {rerunProblem !== null && <div className={styles.noticeError}>{rerunProblem}</div>}
      </div>

      <footer className={styles.footer}>
        <div className={styles.actionRow}>
          {rerunnable && (
            <Button
              size="sm"
              variant="primary"
              data-cs-canvas-rerun=""
              disabled={rerunning || viewed.flags.rendering || rerunPlan?.call === null}
              onClick={() => void handleRerun()}
            >
              {rerunning ? strings.actions.rerunning : strings.actions.rerun}
            </Button>
          )}
          {viewed.flags.rendering && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void actions.cancelRun(viewed.record.id)}
            >
              {strings.actions.cancelRun}
            </Button>
          )}
          {target.screen !== null && (
            <Button
              size="sm"
              variant="outline"
              data-cs-canvas-open-screen=""
              onClick={() => {
                if (target.screen !== null) {
                  actions.openScreen(target.screen.viewId, target.screen.target);
                }
              }}
            >
              {strings.actions.openInScreen}
            </Button>
          )}
          {target.cite !== null && (
            <CiteButton
              data-cs-canvas-cite=""
              onCite={() => {
                if (target.cite !== null) actions.citeNode(target.cite);
              }}
            />
          )}
          <Button
            size="sm"
            variant="ghost"
            data-cs-canvas-remove=""
            onClick={() => onRequestRemove([node.id])}
          >
            {strings.actions.remove}
          </Button>
        </div>
      </footer>

      <div
        role="separator"
        aria-label={strings.editor.resizeCorner}
        data-cs-editor-resize=""
        className={styles.resizeCorner}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.stopPropagation();
          startDrag("resize", event.clientX, event.clientY);
        }}
      />
    </section>
  );
}
