// The list column: the filter row and every batch, newest first, each with its status, its
// workflow and target, its time, its output count and the first thumbnails. A batch that has not
// finished shows a spinner and a stop button. Test handles: `data-cs-gen-filter="<filter>"`,
// `data-cs-gen-list`, `data-cs-gen-item="<record>"` (with `-status`), `data-cs-gen-stop`.

import { Button, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import type { TagTone } from "@deepseek-ai/dsh-client-ui-primitives";
import { EmptyState, MediaThumb, Spinner, cx, formatRelativeTime } from "@cs/ui-kit";
import type { ProgressMap } from "@cs/ui-shell/service";
import type { Batch, BatchFilter, BatchKind, BatchStatus, GenerationActions } from "./contract.ts";
import styles from "./ListPane.module.css";
import { isUnfinished, progressLineOf, waitingOutputs } from "./model.ts";
import { ProgressText } from "./ProgressText.tsx";
import { StopButton } from "./StopButton.tsx";
import { strings } from "./strings.ts";

export interface ListPaneProps {
  /** Every batch, for the empty message. */
  total: number;
  /** The batches the filter keeps. */
  batches: readonly Batch[];
  /** What each unfinished batch last reported, by record. */
  progress: ProgressMap;
  filter: BatchFilter;
  onFilter: (filter: BatchFilter) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  actions: Pick<GenerationActions, "cancel">;
  /** The request dialogs the project can open (their operation is registered), in the order drawn. */
  openers: readonly ("speech" | "image")[];
  onOpen: (kind: "speech" | "image") => void;
}

/** The most thumbnails of one row. */
const ROW_THUMBS = 4;

const FILTERS: readonly BatchFilter[] = ["all", "active", "reviewable", "failed"];

const STATUS_TONE: Record<BatchStatus, TagTone> = {
  pending: "neutral",
  running: "info",
  done: "success",
  failed: "danger",
  stopped: "warning",
};

/**
 * @param text - a speech batch's line or an image batch's prompt.
 * @returns its first line cut to the title's length.
 */
function cutText(text: string): string {
  const points = Array.from(text.replace(/\s+/g, " ").trim());
  return points.length <= strings.titleCut
    ? points.join("")
    : `${points.slice(0, strings.titleCut).join("")}…`;
}

/**
 * @param batch - a batch.
 * @returns what names it: its label, else its workflow's name, else a cut of its text or prompt, else a plain word.
 */
export function titleOf(batch: Batch): string {
  if (batch.label !== null) return batch.label;
  if (batch.workflowName !== null) return batch.workflowName;
  const cut = batch.text === null ? "" : cutText(batch.text);
  return cut === "" ? strings.list.untitled : cut;
}

/**
 * The badge that says what a batch is.
 * @param props - the kind.
 * @returns the badge.
 */
export function KindBadge({ kind, handle }: { kind: BatchKind; handle: string }) {
  const attributes = { [handle]: kind };
  return (
    <span {...attributes}>
      <Tag tone="neutral">{strings.kind[kind]}</Tag>
    </span>
  );
}

/**
 * @param batch - a batch.
 * @returns where it ran, as `provider · target`; an empty text when the request left it to the workflow.
 */
export function targetText(batch: Batch): string {
  return batch.target === null ? "" : `${batch.target.provider} · ${batch.target.target}`;
}

/**
 * Draw the list column.
 * @param props - the batches, their progress, the filter and the callbacks.
 * @returns the column.
 */
export function ListPane({
  total,
  batches,
  progress,
  filter,
  onFilter,
  selectedId,
  onSelect,
  actions,
  openers,
  onOpen,
}: ListPaneProps) {
  return (
    <div className={styles.root}>
      {openers.length > 0 && (
        <div className={styles.openers}>
          {openers.map((kind) => (
            <Button
              key={kind}
              size="sm"
              variant="outline"
              data-cs-gen-open={kind}
              onClick={() => {
                onOpen(kind);
              }}
            >
              {strings.open[kind]}
            </Button>
          ))}
        </div>
      )}
      <div className={styles.filters} role="group" aria-label={strings.filter.label}>
        {FILTERS.map((value) => (
          <Button
            key={value}
            size="sm"
            variant={filter === value ? "primary" : "outline"}
            aria-pressed={filter === value}
            data-cs-gen-filter={value}
            onClick={() => {
              onFilter(value);
            }}
          >
            {strings.filter[value]}
          </Button>
        ))}
      </div>
      {batches.length === 0 ? (
        <div data-cs-gen-empty={total === 0 ? "none" : "filtered"}>
          <EmptyState
            variant="inline"
            title={total === 0 ? strings.states.emptyTitle : strings.states.noMatchTitle}
            description={
              total === 0 ? strings.states.emptyDescription : strings.states.noMatchDescription
            }
          />
        </div>
      ) : (
        <ul className={styles.list} aria-label={strings.list.label} data-cs-gen-list="">
          {batches.map((batch) => {
            const waiting = waitingOutputs(batch).length;
            const line = isUnfinished(batch) ? progressLineOf(progress[batch.id]) : null;
            const meta = [
              batch.label === null ? null : batch.workflowName,
              targetText(batch),
              formatRelativeTime(batch.createdAt),
            ].filter((part): part is string => part !== null && part !== "");
            return (
              <li key={batch.id} className={styles.item}>
                <div className={cx(styles.row, batch.id === selectedId && styles.selected)}>
                  <button
                    type="button"
                    className={styles.main}
                    aria-current={batch.id === selectedId ? "true" : undefined}
                    data-cs-gen-item={batch.id}
                    data-cs-gen-item-status={batch.status}
                    onClick={() => {
                      onSelect(batch.id);
                    }}
                  >
                    <span className={styles.head}>
                      {isUnfinished(batch) && <Spinner size={14} />}
                      <span className={styles.title}>{titleOf(batch)}</span>
                      <KindBadge kind={batch.kind} handle="data-cs-gen-batch-kind" />
                      <span data-cs-gen-item-tag="">
                        <Tag tone={STATUS_TONE[batch.status]}>{strings.status[batch.status]}</Tag>
                      </span>
                    </span>
                    <span className={styles.meta}>{meta.join(" · ")}</span>
                    <span className={styles.meta}>
                      {batch.kind === "workflow" && `${strings.list.runs(batch.count)} · `}
                      {strings.list.outputs(batch.outputs.length)}
                      {waiting > 0 && ` · ${strings.list.pendingCount(waiting)}`}
                    </span>
                    {line !== null && (
                      <ProgressText line={line} bar={false} handle="data-cs-gen-item-progress" />
                    )}
                    {batch.outputs.length > 0 && (
                      <span className={styles.thumbs}>
                        {batch.outputs.slice(0, ROW_THUMBS).map((output) => (
                          <span key={output.id} className={styles.thumb}>
                            <MediaThumb
                              kind={output.kind}
                              src={output.thumbUrl ?? (output.kind === "image" ? output.url : null)}
                              alt={output.name}
                              durationSec={output.durationSec}
                            />
                          </span>
                        ))}
                      </span>
                    )}
                  </button>
                  {isUnfinished(batch) && (
                    <StopButton record={batch.id} actions={actions} handle="data-cs-gen-stop" />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
