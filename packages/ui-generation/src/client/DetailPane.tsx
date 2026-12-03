// The detail column of one batch: its header and facts, the error of a failed one, the runs with
// their output tiles and review controls, the values it ran with, and the button that runs it
// again. It draws the batch it is handed; what it shows changes when the project is read again.
// Test handles: `data-cs-gen-detail="<record>"`, `-status`, `-error`, `-run="<n>"`, `-run-error`,
// `-seeds`, `-adopt-all`, `-hold-all`, `-values`, `-media`, `-rerun`, `-rerun-note`, `-stop`,
// `-stopped`, `-progress` (the step as `value/max`), `-warnings` (the report's warning box) with
// one `-warning` per line.

import { Button, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import type { TagTone } from "@deepseek-ai/dsh-client-ui-primitives";
import {
  CiteButton,
  DataList,
  MediaThumb,
  Section,
  Spinner,
  formatDateTime,
  formatRelativeTime,
} from "@cs/ui-kit";
import type { DataListItem } from "@cs/ui-kit";
import type { RecordProgress } from "@cs/project/types";
import { useState } from "react";
import { useBusy } from "./busy.ts";
import type { Batch, BatchStatus, GenerationActions, RerunBlock } from "./contract.ts";
import styles from "./DetailPane.module.css";
import { KindBadge, targetText, titleOf } from "./ListPane.tsx";
import { isUnfinished, progressLineOf, waitingOutputs } from "./model.ts";
import { OutputTile } from "./OutputTile.tsx";
import { ProgressText } from "./ProgressText.tsx";
import { StopButton } from "./StopButton.tsx";
import { strings } from "./strings.ts";

export interface DetailPaneProps {
  batch: Batch;
  /** What the batch last reported while it is unfinished; undefined when it has reported none. */
  progress: RecordProgress | undefined;
  /** Field labels of the batch's workflow, by field id; empty when the workflow is gone. */
  fieldLabels: Readonly<Record<string, string>>;
  /** Why the batch cannot be run again now; null when it can. */
  block: RerunBlock | null;
  actions: GenerationActions;
  /** Whether a run again of this batch is out. */
  rerunning: boolean;
  /** The sentences that refused the last run again of this batch. */
  problems: readonly string[];
  /** Run the batch again. */
  onRerun: () => void;
}

const STATUS_TONE: Record<BatchStatus, TagTone> = {
  pending: "neutral",
  running: "info",
  done: "success",
  failed: "danger",
  stopped: "warning",
};

/** A text longer than this is folded behind "more". */
const FOLD_CHARS = 160;

/** A value of the batch: a long text is folded. */
function ValueText({ value }: { value: string | number | boolean }) {
  const [open, setOpen] = useState(false);
  if (typeof value === "boolean")
    return <>{value ? strings.detail.valueOn : strings.detail.valueOff}</>;
  if (typeof value === "number") return <>{String(value)}</>;
  if (value.length <= FOLD_CHARS) return <span className={styles.valueText}>{value}</span>;
  return (
    <span className={styles.valueText}>
      {open ? value : `${value.slice(0, FOLD_CHARS)}…`}{" "}
      <button
        type="button"
        className={styles.fold}
        aria-expanded={open}
        data-cs-gen-detail-fold=""
        onClick={() => {
          setOpen(!open);
        }}
      >
        {open ? strings.detail.less : strings.detail.more}
      </button>
    </span>
  );
}

/**
 * @param seeds - the seeds a run used, by field id.
 * @returns the seeds as text, `field: seed` per entry; an empty text when none.
 */
function seedText(seeds: Readonly<Record<string, number>>): string {
  const entries = Object.entries(seeds);
  if (entries.length === 0) return "";
  return entries
    .map(([field, seed]) => (entries.length === 1 ? String(seed) : `${field}: ${String(seed)}`))
    .join(", ");
}

/**
 * Draw the detail column of one batch.
 * @param props - the batch, the labels of its workflow's fields, why it cannot run again, and the actions.
 * @returns the column.
 */
export function DetailPane({
  batch,
  progress,
  fieldLabels,
  block,
  actions,
  rerunning,
  problems,
  onRerun,
}: DetailPaneProps) {
  const [reviewing, startReview] = useBusy();
  const waiting = waitingOutputs(batch);
  const unfinished = isUnfinished(batch);
  const line = unfinished ? progressLineOf(progress) : null;

  const isWorkflow = batch.kind === "workflow";
  const workflowValue =
    batch.workflowName === null || !isWorkflow ? (
      ""
    ) : (
      <button
        type="button"
        className={styles.workflowLink}
        data-cs-gen-detail-workflow={batch.workflow}
        onClick={() => {
          actions.openWorkflow(batch.workflow);
        }}
      >
        {batch.workflowName}
      </button>
    );

  const facts: DataListItem[] = [
    ...(workflowValue === "" ? [] : [{ label: strings.detail.workflow, value: workflowValue }]),
    {
      label: strings.detail.target,
      value: targetText(batch) || (isWorkflow ? strings.detail.noTarget : "-"),
    },
    {
      label: strings.detail.started,
      value: `${formatDateTime(batch.createdAt)} (${formatRelativeTime(batch.createdAt)})`,
    },
    { label: strings.detail.actor, value: strings.actor[batch.actor] },
  ];

  const values = Object.entries(batch.values).map(([id, value]) => ({
    label: fieldLabels[id] ?? id,
    value: <ValueText value={value} />,
  }));

  return (
    <div
      className={styles.root}
      data-cs-gen-detail={batch.id}
      data-cs-gen-detail-status={batch.status}
      data-cs-gen-detail-batch-kind={batch.kind}
    >
      <div className={styles.header}>
        <h3 className={styles.title}>{titleOf(batch)}</h3>
        <KindBadge kind={batch.kind} handle="data-cs-gen-detail-kind" />
        <span data-cs-gen-detail-tag="">
          <Tag tone={STATUS_TONE[batch.status]}>{strings.status[batch.status]}</Tag>
        </span>
        {unfinished && <Spinner size={16} />}
        {unfinished && (
          <StopButton record={batch.id} actions={actions} handle="data-cs-gen-detail-stop" />
        )}
        <CiteButton
          className={styles.citeAction}
          data-cs-gen-detail-cite=""
          onCite={() => {
            actions.cite(batch.id, titleOf(batch));
          }}
        />
      </div>
      <DataList items={facts} data-cs-gen-detail-facts="" />

      {batch.status === "failed" && (
        <div className={styles.error} role="alert" data-cs-gen-detail-error="">
          <strong>{strings.detail.failedTitle}</strong>
          {batch.errorMessage !== null && <span>{batch.errorMessage}</span>}
        </div>
      )}
      {batch.status === "stopped" && (
        <p className={styles.note} data-cs-gen-detail-stopped="">
          {strings.detail.stoppedNote}
        </p>
      )}
      {batch.warnings.length > 0 && (
        <div className={styles.warning} role="status" data-cs-gen-detail-warnings="">
          <strong>{strings.detail.warningsTitle}</strong>
          <ul className={styles.warningList}>
            {batch.warnings.map((text, at) => (
              <li key={`${String(at)}:${text}`} data-cs-gen-detail-warning="">
                {text}
              </li>
            ))}
          </ul>
        </div>
      )}
      {line !== null && <ProgressText line={line} bar handle="data-cs-gen-detail-progress" />}
      {unfinished && <p className={styles.note}>{strings.detail.unfinished}</p>}

      {batch.runs.length > 0 && (
        <Section title={strings.detail.runsTitle}>
          {waiting.length > 0 && (
            <div className={styles.bulk}>
              <span className={styles.bulkCount} data-cs-gen-detail-waiting="">
                {strings.detail.waiting(waiting.length)}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={reviewing}
                data-cs-gen-detail-adopt-all=""
                onClick={() => {
                  startReview(() =>
                    actions.review(
                      waiting.map((output) => output.id),
                      "adopted",
                    ),
                  );
                }}
              >
                {strings.detail.adoptAll}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={reviewing}
                data-cs-gen-detail-hold-all=""
                onClick={() => {
                  startReview(() =>
                    actions.review(
                      waiting.map((output) => output.id),
                      "held",
                    ),
                  );
                }}
              >
                {strings.detail.holdAll}
              </Button>
            </div>
          )}
          <div className={styles.runs}>
            {batch.runs.map((run) => (
              <div key={run.index} className={styles.run} data-cs-gen-detail-run={run.index}>
                {isWorkflow && (
                  <div className={styles.runHead}>
                    <span className={styles.runTitle}>{strings.detail.run(run.index)}</span>
                    {seedText(run.seeds) !== "" && (
                      <span className={styles.seeds} data-cs-gen-detail-seeds="">
                        {strings.detail.seeds} {seedText(run.seeds)}
                      </span>
                    )}
                  </div>
                )}
                {run.error !== null && (
                  <p className={styles.runError} data-cs-gen-detail-run-error="">
                    {strings.detail.runFailed}: {run.error.message}
                  </p>
                )}
                {run.outputs.length > 0 ? (
                  <div className={styles.grid}>
                    {run.outputs.map((output) => (
                      <OutputTile
                        key={output.id}
                        output={output}
                        onReview={(review) => actions.review([output.id], review)}
                        onOpenGallery={() => {
                          actions.openAsset(output.id);
                        }}
                      />
                    ))}
                  </div>
                ) : (
                  run.error === null && <p className={styles.note}>{strings.detail.runNoOutput}</p>
                )}
              </div>
            ))}
          </div>
        </Section>
      )}

      <Section title={strings.detail.valuesTitle}>
        {values.length === 0 ? (
          <p className={styles.note}>{strings.detail.valuesEmpty}</p>
        ) : (
          <DataList items={values} layout="stack" data-cs-gen-detail-values="" />
        )}
        {batch.media.length > 0 && (
          <div className={styles.media} data-cs-gen-detail-media="">
            <span className={styles.mediaTitle}>{strings.detail.mediaTitle}</span>
            <div className={styles.mediaGrid}>
              {batch.media.map((media, at) => (
                <div key={`${media.asset}-${String(at)}`} className={styles.mediaItem}>
                  {media.output !== null && (
                    <MediaThumb
                      kind={media.output.kind}
                      src={
                        media.output.thumbUrl ??
                        (media.output.kind === "image" ? media.output.url : null)
                      }
                      alt={media.output.name}
                      durationSec={media.output.durationSec}
                    />
                  )}
                  <span className={styles.mediaLabel}>
                    {media.field === null
                      ? strings.detail.mediaUnnamed
                      : (fieldLabels[media.field] ?? media.field)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </Section>

      {isWorkflow && (
        <div className={styles.footer}>
          <Button
            variant="outline"
            disabled={block !== null || rerunning}
            data-cs-gen-detail-rerun=""
            onClick={onRerun}
          >
            {rerunning ? strings.detail.rerunning : strings.detail.rerun}
          </Button>
          {block !== null && (
            <p className={styles.note} data-cs-gen-detail-rerun-note="">
              {strings.detail.rerunBlocked[block]}
            </p>
          )}
          {problems.length > 0 && (
            <div className={styles.error} role="alert" data-cs-gen-detail-rerun-problems="">
              <strong>{strings.detail.rerunProblems}</strong>
              {problems.map((problem) => (
                <span key={problem}>{problem}</span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
