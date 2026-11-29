// The pending-review view: one block per batch, each with its adopt-all and hold-all buttons.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { formatRelativeTime } from "@cs/ui-kit";
import type { GalleryActions, PendingGroup } from "./contract.ts";
import { Grid } from "./Grid.tsx";
import type { SelectMode } from "./Grid.tsx";
import styles from "./PendingGroups.module.css";
import { strings } from "./strings.ts";

export interface PendingGroupsProps {
  groups: readonly PendingGroup[];
  selected: ReadonlySet<string>;
  onSelect: (id: string, mode: SelectMode) => void;
  /** Operation name to its Korean label. */
  labels: Readonly<Record<string, string>>;
  actions: Pick<GalleryActions, "review">;
}

/**
 * @param group - a batch.
 * @param labels - operation name to its Korean label.
 * @returns what made the batch: the operation's label, else its name, else "import".
 */
function titleOf(group: PendingGroup, labels: Readonly<Record<string, string>>): string {
  if (group.operation === null) return strings.pending.importLabel;
  return labels[group.operation] ?? group.operation;
}

/**
 * Draw the batches waiting for review.
 * @param props - the batches, the selection, the operation labels and the review action.
 * @returns the blocks.
 */
export function PendingGroups({ groups, selected, onSelect, labels, actions }: PendingGroupsProps) {
  return (
    <div className={styles.groups}>
      {groups.map((group) => {
        const ids = group.items.map((item) => item.id);
        return (
          <section key={group.record} className={styles.group} data-cs-gallery-group={group.record}>
            <div className={styles.head}>
              <span className={styles.title}>{titleOf(group, labels)}</span>
              {group.label !== null && <span className={styles.label}>{group.label}</span>}
              <span className={styles.meta}>{formatRelativeTime(group.createdAt)}</span>
              <span className={styles.meta}>{strings.pending.count(group.items.length)}</span>
              <span className={styles.spacer} />
              <Button
                size="sm"
                variant="outline"
                data-cs-gallery-group-adopt=""
                onClick={() => {
                  actions.review(ids, "adopted").catch(() => undefined);
                }}
              >
                {strings.pending.adoptAll}
              </Button>
              <Button
                size="sm"
                variant="outline"
                data-cs-gallery-group-hold=""
                onClick={() => {
                  actions.review(ids, "held").catch(() => undefined);
                }}
              >
                {strings.pending.holdAll}
              </Button>
            </div>
            <Grid items={group.items} selected={selected} onSelect={onSelect} marker={false} />
          </section>
        );
      })}
    </div>
  );
}
