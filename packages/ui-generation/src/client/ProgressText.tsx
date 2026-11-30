// What an unfinished batch has reported: the node it works on, the step it is at (a bar in the detail
// column, text only in the list row, whose button cannot hold a block), and which run of the batch
// this is. The test handle's attribute carries the step as `value/max` (empty without a step);
// `-label`, `-step` and `-part` mark the pieces.

import { ProgressBar } from "@cs/ui-kit";
import type { ProgressLine } from "./contract.ts";
import styles from "./ProgressText.module.css";
import { strings } from "./strings.ts";

export interface ProgressTextProps {
  line: ProgressLine;
  /** Whether the step is drawn as a bar; the list row draws it as text only. */
  bar: boolean;
  /** The test handle's attribute name. */
  handle: "data-cs-gen-item-progress" | "data-cs-gen-detail-progress";
}

/**
 * Draw what a batch reported.
 * @param props - the progress line, whether to draw a bar and the test handle's name.
 * @returns the element.
 */
export function ProgressText({ line, bar, handle }: ProgressTextProps) {
  const step = line.step === null ? "" : `${String(line.step.value)}/${String(line.step.max)}`;
  const mark = { [handle]: step };
  return (
    <span className={styles.root} {...mark}>
      {line.label !== null && (
        <span className={styles.text} data-cs-gen-progress-label="">
          {line.label}
        </span>
      )}
      {line.step !== null && bar && (
        <ProgressBar
          className={styles.bar}
          label={strings.progress.stepBar}
          value={line.step.fraction ?? undefined}
        />
      )}
      {line.step !== null && (
        <span className={styles.text} data-cs-gen-progress-step="">
          {step}
        </span>
      )}
      {line.part !== null && (
        <span className={styles.text} data-cs-gen-progress-part="">
          {strings.progress.part(line.part.index, line.part.count)}
        </span>
      )}
    </span>
  );
}
