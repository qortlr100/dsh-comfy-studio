// The history view: the project's records newest first, with filters, a row detail, moving the
// current position and the stale/stop actions. This file owns the view's state (the open row and
// the pending move) and composes the rows from the store's list and the project's state. Nothing
// here touches the network: reads go through the store and changes through `actions`.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { ConfirmDialog, EmptyState, Select, Spinner } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import type {} from "@cs/ui-shell/center-view";
import { useEffect, useMemo, useState } from "react";
import type { ActorFilter, HistoryInjected, StatusFilter } from "./contract.ts";
import styles from "./HistoryView.module.css";
import { acceptDiscardsSteps, isDefaultFilter, moveDistance, rowsOf } from "./model.ts";
import { RowItem } from "./RowItem.tsx";
import { strings } from "./strings.ts";

export type HistoryViewProps = PropsRuntime<"cs.center.view"> & InjectFace<HistoryInjected>;

const ACTOR_OPTIONS: readonly SelectOption<ActorFilter>[] = [
  { value: "all", label: strings.filters.actorAll },
  { value: "user", label: strings.filters.actorUser },
  { value: "agent", label: strings.filters.actorAgent },
  { value: "system", label: strings.filters.actorSystem },
];

const STATUS_OPTIONS: readonly SelectOption<StatusFilter>[] = [
  { value: "all", label: strings.filters.statusAll },
  { value: "pending", label: strings.status.pending },
  { value: "running", label: strings.status.running },
  { value: "done", label: strings.status.done },
  { value: "failed", label: strings.status.failed },
  { value: "cancelled", label: strings.status.cancelled },
];

/**
 * Draw the history of the open project. The state restarts when the project changes.
 * @param props - the project view props with the view's actions and hooks.
 * @returns the view.
 */
export function HistoryView(props: HistoryViewProps) {
  return <HistoryBody key={props.projectId} {...props} />;
}

function HistoryBody({
  projectId,
  actions,
  list,
  useProject,
  useLabels,
  useHistory,
}: HistoryViewProps) {
  const feed = useProject((value) => value);
  const labels = useLabels((value) => value);
  const history = useHistory((value) => value);

  const [openId, setOpenId] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [accepting, setAccepting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => list.watch(), [list]);

  // A feed that still holds the previous project's state is not ours to draw.
  const state = feed.projectId === projectId ? feed.state : null;
  const mine = history.projectId === projectId;
  const rows = useMemo(
    () => (mine ? rowsOf(history, state, labels) : []),
    [mine, history, state, labels],
  );
  const filtered = !isDefaultFilter(history.filter);
  const distance = useMemo(
    () => (moving === null ? null : moveDistance(rows, moving, state, !filtered)),
    [moving, rows, state, filtered],
  );

  const toggle = (id: string): void => {
    setOpenId((current) => (current === id ? null : id));
  };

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
    finish(accepting).catch(() => undefined);
  };

  const confirmMove = (): void => {
    if (moving === null) return;
    setBusy(true);
    const finish = async (record: string): Promise<void> => {
      await actions.moveTo(record);
      setBusy(false);
      setMoving(null);
    };
    finish(moving).catch(() => undefined);
  };

  const loading = !mine || history.phase === "loading" || history.phase === "idle";

  let body;
  if (loading) {
    body = (
      <div className={styles.centered}>
        <Spinner label={strings.list.loading} />
      </div>
    );
  } else if (history.phase === "failed") {
    body = (
      <EmptyState
        title={strings.list.failedTitle}
        description={history.error ?? ""}
        action={
          <Button size="sm" variant="outline" data-cs-history-retry="" onClick={list.reload}>
            {strings.list.retry}
          </Button>
        }
      />
    );
  } else if (rows.length === 0) {
    body = filtered ? (
      <EmptyState
        title={strings.list.emptyFilteredTitle}
        description={strings.list.emptyFilteredDescription}
      />
    ) : (
      <EmptyState title={strings.list.emptyTitle} description={strings.list.emptyDescription} />
    );
  } else {
    body = (
      <>
        <ol className={styles.list} data-cs-history-list="">
          {rows.map((row) => (
            <RowItem
              key={row.id}
              row={row}
              open={openId === row.id}
              onToggle={toggle}
              onMove={setMoving}
              onAcceptStale={askAccept}
              actions={actions}
            />
          ))}
        </ol>
        {history.error !== null && (
          <div className={styles.error} role="alert" data-cs-history-error-line="">
            {history.error}
          </div>
        )}
        {history.hasMore && (
          <div className={styles.moreRow}>
            <Button
              size="sm"
              variant="outline"
              disabled={history.loadingMore}
              data-cs-history-more=""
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
    <div
      className={styles.root}
      data-cs-view="cs-history"
      data-cs-view-project={projectId}
      data-cs-history={projectId}
    >
      <div className={styles.bar} data-cs-history-filters="">
        <Select
          size="sm"
          value={history.filter.actor}
          options={ACTOR_OPTIONS}
          aria-label={strings.filters.actorLabel}
          data-cs-history-actor=""
          onChange={(actor) => {
            list.setFilter({ ...history.filter, actor });
          }}
        />
        <Select
          size="sm"
          value={history.filter.status}
          options={STATUS_OPTIONS}
          aria-label={strings.filters.statusLabel}
          data-cs-history-status-filter=""
          onChange={(status) => {
            list.setFilter({ ...history.filter, status });
          }}
        />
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
