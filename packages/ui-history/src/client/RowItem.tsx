// One row of the history list: the operation, who and when, the status and marks, the thumbnails
// of what it made, the row's actions, and the detail when the row is open.

import { Button, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import { DataList, MediaThumb, cx, formatDateTime, formatRelativeTime } from "@cs/ui-kit";
import type { DataListItem } from "@cs/ui-kit";
import type { RecordStatus } from "@cs/project/types";
import type { HistoryActions, HistoryRow } from "./contract.ts";
import { detailOf } from "./model.ts";
import styles from "./RowItem.module.css";
import { strings } from "./strings.ts";

export interface RowItemProps {
  row: HistoryRow;
  open: boolean;
  onToggle: (id: string) => void;
  /** Asks to move the current position to the row; the view confirms first. */
  onMove: (id: string) => void;
  /** Asks to keep the stale result; the view confirms first when steps lie ahead. */
  onAcceptStale: (id: string) => void;
  actions: Pick<HistoryActions, "cancel" | "openTarget" | "openAsset">;
}

type TagTone = "success" | "info" | "warning" | "danger" | "neutral";

const STATUS_TONE: Record<RecordStatus, TagTone> = {
  pending: "info",
  running: "info",
  done: "success",
  failed: "danger",
  cancelled: "neutral",
};

/**
 * Draw the detail of an open row.
 * @param props - the row.
 * @returns the detail.
 */
function Detail({ row }: { row: HistoryRow }) {
  const detail = detailOf(row.record);
  const facts: DataListItem[] = [{ label: strings.detail.id, value: <code>{row.id}</code> }];
  if (detail.error !== null) {
    facts.push({
      label: strings.detail.error,
      value: (
        <span className={styles.error} data-cs-history-error="">
          {detail.error.message}
        </span>
      ),
    });
  }
  if (detail.wallSeconds !== null) {
    facts.push({
      label: strings.detail.cost,
      value: detail.reused
        ? `${strings.detail.costSeconds(detail.wallSeconds)} · ${strings.detail.reused}`
        : strings.detail.costSeconds(detail.wallSeconds),
    });
  }
  return (
    <div className={styles.detail} data-cs-history-detail={row.id}>
      <DataList items={facts} />
      <div className={styles.group}>
        <div className={styles.groupTitle}>{strings.detail.params}</div>
        {detail.params.length === 0 ? (
          <div className={styles.none}>{strings.detail.noParams}</div>
        ) : (
          <DataList
            items={detail.params.map((pair) => ({
              label: pair.key,
              value: <span className={styles.value}>{pair.value}</span>,
            }))}
          />
        )}
      </div>
      {detail.inputs.length > 0 && (
        <div className={styles.group}>
          <div className={styles.groupTitle}>{strings.detail.inputs}</div>
          <DataList
            items={detail.inputs.map((pair) => ({
              label: pair.key,
              value: <span className={styles.value}>{pair.value}</span>,
            }))}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Draw one row.
 * @param props - the row, whether it is open, and what its buttons do.
 * @returns the row.
 */
export function RowItem({ row, open, onToggle, onMove, onAcceptStale, actions }: RowItemProps) {
  const isCurrent = row.place === "current";
  return (
    <li
      className={cx(styles.row, row.place === "after" && styles.ahead, isCurrent && styles.current)}
      data-cs-history-row={row.id}
      data-cs-history-place={row.place}
      data-cs-history-status={row.status}
      data-cs-history-stale={row.stale ? "" : undefined}
    >
      <div className={styles.main}>
        <button
          type="button"
          className={styles.head}
          aria-expanded={open}
          aria-label={open ? strings.row.collapse : strings.row.expand}
          data-cs-history-toggle=""
          onClick={() => {
            onToggle(row.id);
          }}
        >
          <span className={styles.titleLine}>
            <span className={styles.label} data-cs-history-label="">
              {row.label}
            </span>
            <Tag tone={STATUS_TONE[row.status]}>{strings.status[row.status]}</Tag>
            {isCurrent && (
              <span data-cs-history-mark="current">
                <Tag tone="solid">{strings.marks.current}</Tag>
              </span>
            )}
            {row.place === "after" && (
              <span data-cs-history-mark="ahead" title={strings.marks.aheadHint}>
                <Tag tone="outline">{strings.marks.ahead}</Tag>
              </span>
            )}
            {row.stale && (
              <span data-cs-history-mark="stale" title={strings.marks.staleHint}>
                <Tag tone="warning">{strings.marks.stale}</Tag>
              </span>
            )}
            {row.superseded && (
              <span data-cs-history-mark="superseded" title={strings.marks.supersededHint}>
                <Tag tone="neutral">{strings.marks.superseded}</Tag>
              </span>
            )}
          </span>
          <span className={styles.intent}>
            {row.intent === "" ? strings.row.noIntent : row.intent}
          </span>
          <span className={styles.meta}>
            {strings.actor[row.actor]}
            {" · "}
            <span title={formatDateTime(row.createdAt)}>{formatRelativeTime(row.createdAt)}</span>
          </span>
        </button>
        {row.thumbs.length > 0 && (
          <div className={styles.thumbs} data-cs-history-thumbs="">
            {row.thumbs.map((thumb) => (
              <div key={thumb.id} className={styles.thumb} data-cs-history-thumb={thumb.id}>
                <MediaThumb
                  kind={thumb.kind}
                  src={thumb.src}
                  alt={thumb.inLibrary ? strings.row.openThumb(thumb.name) : thumb.name}
                  durationSec={thumb.durationSec}
                  onClick={
                    thumb.inLibrary
                      ? () => {
                          actions.openAsset(thumb.id);
                        }
                      : undefined
                  }
                />
              </div>
            ))}
            {row.moreOutputs > 0 && (
              <span className={styles.more}>{strings.row.moreOutputs(row.moreOutputs)}</span>
            )}
          </div>
        )}
        <div className={styles.actions}>
          {row.jump !== null && (
            <Button
              size="sm"
              variant="outline"
              data-cs-history-open={row.jump.viewId}
              onClick={() => {
                if (row.jump !== null) actions.openTarget(row.jump);
              }}
            >
              {strings.row.openInView}
            </Button>
          )}
          {!isCurrent && (
            <Button
              size="sm"
              variant="outline"
              title={strings.row.moveHereHint}
              data-cs-history-move=""
              onClick={() => {
                onMove(row.id);
              }}
            >
              {strings.row.moveHere}
            </Button>
          )}
          {row.stale && (
            <Button
              size="sm"
              variant="outline"
              title={strings.row.acceptStaleHint}
              data-cs-history-accept-stale=""
              onClick={() => {
                onAcceptStale(row.id);
              }}
            >
              {strings.row.acceptStale}
            </Button>
          )}
          {row.unfinished && (
            <Button
              size="sm"
              variant="outline"
              data-cs-history-cancel=""
              onClick={() => {
                actions.cancel(row.id).catch(() => undefined);
              }}
            >
              {strings.row.cancel}
            </Button>
          )}
        </div>
      </div>
      {open && <Detail row={row} />}
    </li>
  );
}
