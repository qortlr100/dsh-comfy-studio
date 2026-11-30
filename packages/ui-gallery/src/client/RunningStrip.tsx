// The strip under the toolbar that lists the records still running, each with a stop button.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { ProgressBar, Spinner } from "@cs/ui-kit";
import type { ProgressMap } from "@cs/ui-shell/service";
import type { GalleryActions, RunningRecord } from "./contract.ts";
import { progressLineOf } from "./model.ts";
import styles from "./RunningStrip.module.css";
import { strings } from "./strings.ts";

export interface RunningStripProps {
  records: readonly RunningRecord[];
  /** Operation name to its Korean label. */
  labels: Readonly<Record<string, string>>;
  /** What each running record last reported, by record. */
  progress: ProgressMap;
  actions: Pick<GalleryActions, "cancel">;
}

/**
 * Draw the running records.
 * @param props - the records, the operation labels, their progress and the cancel action.
 * @returns the strip.
 */
export function RunningStrip({ records, labels, progress, actions }: RunningStripProps) {
  return (
    <div className={styles.strip}>
      {records.map((record) => {
        const operation = record.operation ?? "";
        const name = record.label ?? labels[operation] ?? operation;
        const line = progressLineOf(progress[record.id]);
        return (
          <div key={record.id} className={styles.row} data-cs-gallery-running={record.id}>
            <Spinner size={14} />
            <span className={styles.name}>{name}</span>
            {line === null ? (
              <span className={styles.status}>
                {record.status === "pending" ? strings.running.waiting : strings.running.running}
              </span>
            ) : (
              <span
                className={styles.progress}
                data-cs-gallery-running-progress={
                  line.step === null ? "" : `${String(line.step.value)}/${String(line.step.max)}`
                }
              >
                {line.label !== null && (
                  <span className={styles.status} data-cs-gallery-running-label="">
                    {line.label}
                  </span>
                )}
                {line.step !== null && (
                  <>
                    <ProgressBar
                      className={styles.bar}
                      label={strings.running.stepBar}
                      value={line.step.fraction ?? undefined}
                    />
                    <span className={styles.status} data-cs-gallery-running-step="">
                      {`${String(line.step.value)}/${String(line.step.max)}`}
                    </span>
                  </>
                )}
                {line.part !== null && (
                  <span className={styles.status} data-cs-gallery-running-part="">
                    {strings.running.part(line.part.index, line.part.count)}
                  </span>
                )}
              </span>
            )}
            <Button
              size="sm"
              variant="outline"
              data-cs-gallery-cancel=""
              onClick={() => {
                actions.cancel(record.id).catch(() => undefined);
              }}
            >
              {strings.running.cancel}
            </Button>
          </div>
        );
      })}
    </div>
  );
}
