// The card of a call that ran (or waits, or runs): the operation's label, the record's status as
// the project state holds it now, the outputs, and the error of a failure. Test handles:
// `data-cs-card="result"`, `data-cs-card-record`, `data-cs-card-status`, `data-cs-card-live`.

import { Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import type { TagTone } from "@deepseek-ai/dsh-client-ui-primitives";
import { Card, CardHeader } from "@cs/ui-kit";
import type { RecordStatus } from "@cs/project/types";
import { AssetStrip } from "./AssetStrip.tsx";
import type { ResultCard } from "./contract.ts";
import styles from "./ResultCardView.module.css";
import { strings } from "./strings.ts";
import { useSettled } from "./useSettled.ts";

const STATUS_TONE: Readonly<Record<RecordStatus, TagTone>> = {
  done: "success",
  pending: "neutral",
  running: "info",
  failed: "danger",
  cancelled: "neutral",
};

/**
 * Draw a result card.
 * @param props - the card.
 * @returns the element.
 */
export function ResultCardView({ card }: { card: ResultCard }) {
  // A read writes no record, so it is never "missing". A call's record is missing only when
  // the state still does not hold it after the feed had time to read (an undo, another project).
  const missing = useSettled(!card.live && card.record !== "");
  return (
    <Card
      padding="sm"
      className={styles.card}
      data-cs-card="result"
      data-cs-card-record={card.record}
      data-cs-card-status={card.status}
      data-cs-card-live={String(card.live)}
    >
      <CardHeader
        title={card.label}
        actions={
          <span className={styles.tags}>
            {missing && <Tag tone="quiet">{strings.cards.notLive}</Tag>}
            <Tag tone={STATUS_TONE[card.status]}>{strings.cards.status[card.status]}</Tag>
          </span>
        }
      />
      <AssetStrip assets={card.outputs} label={strings.cards.outputs} />
      {card.error !== null && <p className={styles.error}>{card.error}</p>}
    </Card>
  );
}
