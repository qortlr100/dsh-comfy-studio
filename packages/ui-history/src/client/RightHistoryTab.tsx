// Compact right-sidebar history tab: lets the user undo/redo, inspect status/stale marks, jump
// to a step, or cancel an active run while another view fills the center. Uses distinct
// `data-cs-right-history*` markers so center history selectors never collide.

import { useEffect, useMemo, useState } from "react";
import { Button, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import type {} from "@deepseek-ai/dsh-client-ui-session/client";
import type {} from "@deepseek-ai/dsh-client-ui-sidebar-right/client";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { ConfirmDialog, EmptyState, Spinner, cx, formatRelativeTime } from "@cs/ui-kit";
import type { HistoryInjected } from "./contract.ts";
import { acceptDiscardsSteps, isDefaultFilter, moveDistance, rowsOf } from "./model.ts";
import styles from "./RightHistoryTab.module.css";
import { strings } from "./strings.ts";

export interface RightHistoryInjected extends HistoryInjected {
  moveSteps: {
    undo(this: void): void;
    redo(this: void): void;
  };
}

export type RightHistoryTabProps = PropsRuntime<"sidebar.right.pane.tab"> &
  InjectFace<RightHistoryInjected>;

/**
 * Draw the compact right-sidebar history panel for the active session's open project.
 */
export function RightHistoryTab({
  sessionId,
  actions,
  moveSteps,
  list,
  useProject,
  useLabels,
  useHistory,
}: RightHistoryTabProps) {
  const feed = useProject((value) => value);
  const labels = useLabels((value) => value);
  const history = useHistory((value) => value);

  const [moving, setMoving] = useState<string | null>(null);
  const [accepting, setAccepting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const activeSeat = feed.projectId !== null && feed.sessionId === sessionId;
  const projectId = feed.projectId;

  useEffect(() => {
    if (!activeSeat) return undefined;
    return list.watch();
  }, [activeSeat, list]);

  const state =
    activeSeat && projectId !== null && feed.projectId === projectId ? feed.state : null;
  const mine = activeSeat && projectId !== null && history.projectId === projectId;
  const rows = useMemo(
    () => (mine ? rowsOf(history, state, labels) : []),
    [mine, history, state, labels],
  );
  const filtered = !isDefaultFilter(history.filter);
  const distance = useMemo(
    () => (moving === null ? null : moveDistance(rows, moving, state, !filtered)),
    [moving, rows, state, filtered],
  );

  if (!activeSeat || projectId === null) {
    return <div className={styles.root} hidden />;
  }

  const undoable = (state?.components.proj.records.length ?? 0) >= 2;
  const redoable = state !== null && state.head !== state.tip;

  const askAccept = (id: string): void => {
    if (acceptDiscardsSteps(state)) setAccepting(id);
    else actions.acceptStale(id).catch(() => undefined);
  };

  const confirmAccept = (): void => {
    if (accepting === null) return;
    setBusy(true);
    const finish = async (record: string): Promise<void> => {
      await actions.acceptStale(record);
      setBusy(false);
      setAccepting(null);
    };
    finish(accepting).catch(() => {
      setBusy(false);
    });
  };

  const confirmMove = (): void => {
    if (moving === null) return;
    setBusy(true);
    const finish = async (record: string): Promise<void> => {
      await actions.moveTo(record);
      setBusy(false);
      setMoving(null);
    };
    finish(moving).catch(() => {
      setBusy(false);
    });
  };

  const loading = !mine || history.phase === "loading" || history.phase === "idle";

  let body;
  if (loading) {
    body = (
      <div className={styles.centered}>
        <Spinner size={20} label={strings.list.loading} />
      </div>
    );
  } else if (history.phase === "failed") {
    body = (
      <EmptyState
        variant="inline"
        title={strings.list.failedTitle}
        description={history.error ?? ""}
        action={
          <Button size="sm" variant="outline" data-cs-right-history-retry="" onClick={list.reload}>
            {strings.list.retry}
          </Button>
        }
      />
    );
  } else if (rows.length === 0) {
    body = (
      <EmptyState
        variant="inline"
        title={strings.list.emptyTitle}
        description={strings.list.emptyDescription}
      />
    );
  } else {
    body = (
      <>
        <ol className={styles.list} data-cs-right-history-list="">
          {rows.map((row) => (
            <li
              key={row.id}
              className={cx(
                styles.row,
                row.place === "after" && styles.ahead,
                row.place === "current" && styles.current,
              )}
              data-cs-right-history-row={row.id}
              data-cs-right-history-place={row.place}
            >
              <div className={styles.head}>
                <span className={styles.label}>{row.label}</span>
                <span className={styles.time}>{formatRelativeTime(row.createdAt)}</span>
              </div>
              <p className={styles.intent}>{row.intent || strings.row.noIntent}</p>
              <div className={styles.meta}>
                <span>{strings.actor[row.actor]}</span>
                <span>{strings.status[row.status]}</span>
                {row.place === "current" && <Tag tone="info">{strings.marks.current}</Tag>}
                {row.place === "after" && <Tag tone="neutral">{strings.marks.ahead}</Tag>}
                {row.stale && <Tag tone="warning">{strings.marks.stale}</Tag>}
                {row.superseded && <Tag tone="neutral">{strings.marks.superseded}</Tag>}
              </div>
              {(row.jump !== null || row.place !== "current" || row.stale || row.unfinished) && (
                <div className={styles.actions}>
                  {row.jump !== null && (
                    <Button
                      size="sm"
                      variant="outline"
                      data-cs-right-history-open={row.jump.viewId}
                      onClick={() => {
                        if (row.jump !== null) actions.openTarget(row.jump);
                      }}
                    >
                      {strings.row.openInView}
                    </Button>
                  )}
                  {row.place !== "current" && (
                    <Button
                      size="sm"
                      variant="outline"
                      data-cs-right-history-move=""
                      onClick={() => {
                        setMoving(row.id);
                      }}
                    >
                      {strings.row.moveHere}
                    </Button>
                  )}
                  {row.stale && (
                    <Button
                      size="sm"
                      variant="outline"
                      data-cs-right-history-accept-stale=""
                      onClick={() => {
                        askAccept(row.id);
                      }}
                    >
                      {strings.row.acceptStale}
                    </Button>
                  )}
                  {row.unfinished && (
                    <Button
                      size="sm"
                      variant="outline"
                      data-cs-right-history-cancel=""
                      onClick={() => {
                        actions.cancel(row.id).catch(() => undefined);
                      }}
                    >
                      {strings.row.cancel}
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ol>
        {history.error !== null && (
          <div className={styles.error} role="alert" data-cs-right-history-error="">
            {history.error}
          </div>
        )}
        {history.hasMore && (
          <div className={styles.moreRow}>
            <Button
              size="sm"
              variant="outline"
              disabled={history.loadingMore}
              data-cs-right-history-more=""
              onClick={() => {
                list.loadMore().catch(() => undefined);
              }}
            >
              {history.loadingMore ? strings.list.loadingMore : strings.list.more}
            </Button>
          </div>
        )}
      </>
    );
  }

  return (
    <div className={styles.root} data-cs-right-history={projectId}>
      <div className={styles.bar}>
        <Button
          size="sm"
          variant="outline"
          disabled={!undoable}
          data-cs-right-history-undo=""
          onClick={moveSteps.undo}
        >
          {strings.rightTab.undo}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!redoable}
          data-cs-right-history-redo=""
          onClick={moveSteps.redo}
        >
          {strings.rightTab.redo}
        </Button>
      </div>
      <div className={styles.scroll}>{body}</div>
      <ConfirmDialog
        open={moving !== null}
        title={strings.confirm.title}
        description={
          distance === null
            ? ""
            : distance.direction === "back"
              ? strings.confirm.back(distance.steps)
              : strings.confirm.forward(distance.steps)
        }
        confirmLabel={strings.confirm.confirm}
        busy={busy}
        onConfirm={confirmMove}
        onCancel={() => {
          setMoving(null);
        }}
      />
      <ConfirmDialog
        open={accepting !== null}
        title={strings.acceptConfirm.title}
        description={strings.acceptConfirm.description}
        confirmLabel={strings.acceptConfirm.confirm}
        busy={busy}
        onConfirm={confirmAccept}
        onCancel={() => {
          setAccepting(null);
        }}
      />
    </div>
  );
}
