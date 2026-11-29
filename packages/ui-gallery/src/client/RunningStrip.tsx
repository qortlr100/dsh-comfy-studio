// The strip under the toolbar that lists the records still running, each with a stop button.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { Spinner } from "@cs/ui-kit";
import type { GalleryActions, RunningRecord } from "./contract.ts";
import styles from "./RunningStrip.module.css";
import { strings } from "./strings.ts";

export interface RunningStripProps {
  records: readonly RunningRecord[];
  /** Operation name to its Korean label. */
  labels: Readonly<Record<string, string>>;
  actions: Pick<GalleryActions, "cancel">;
}

/**
 * Draw the running records.
 * @param props - the records, the operation labels and the cancel action.
 * @returns the strip.
 */
export function RunningStrip({ records, labels, actions }: RunningStripProps) {
  return (
    <div className={styles.strip}>
      {records.map((record) => {
        const operation = record.operation ?? "";
        const name = record.label ?? labels[operation] ?? operation;
        return (
          <div key={record.id} className={styles.row} data-cs-gallery-running={record.id}>
            <Spinner size={14} />
            <span className={styles.name}>{name}</span>
            <span className={styles.status}>
              {record.status === "pending" ? strings.running.waiting : strings.running.running}
            </span>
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
