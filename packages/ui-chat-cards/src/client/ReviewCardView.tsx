// The card of a `review.submit` call: the overall verdict and the counts, the summary, and one row per target with its
// verdict, note and issues (severity, category, root stage, detail, fix). A target still open by this review gets
// 해결됨으로 표시 (`review.resolve` as the user); a resolved one or one a later review covered says so. A reference
// target the state holds opens its view. The card may come from the call's arguments (the call is in this chat) or from
// the `review` slice (a delegated child's review, drawn after the parent chat's last turn); a row whose verdict the
// card does not know shows no verdict tag. Test handles: `data-cs-card="review"`, `data-cs-review-card="<record>"`,
// `data-cs-review-verdict`, `data-cs-review-item="<target>"` (with `data-cs-review-item-verdict` and
// `data-cs-review-mark`), `data-cs-review-stage`, `data-cs-review-resolve`, `data-cs-review-open-target`.

import { Button, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import type { TagTone } from "@deepseek-ai/dsh-client-ui-primitives";
import { Card, CardHeader, cx } from "@cs/ui-kit";
import type { IssueSeverity, ReviewVerdict } from "@cs/review/types";
import { useState } from "react";
import type { ChatCardActions, ReviewCard, ReviewCardItem } from "./contract.ts";
import { countsText } from "./review.ts";
import styles from "./ReviewCardView.module.css";
import { strings } from "./strings.ts";

const VERDICT_TONE: Readonly<Record<ReviewVerdict, TagTone>> = {
  pass: "success",
  fail: "danger",
  needs_human: "warning",
};

const SEVERITY_TONE: Readonly<Record<IssueSeverity, TagTone>> = {
  critical: "danger",
  major: "warning",
  minor: "neutral",
};

const VERDICT_CLASS: Readonly<Record<ReviewVerdict, string | undefined>> = {
  pass: styles.pass,
  fail: styles.fail,
  needs_human: styles.human,
};

export interface ReviewCardViewProps {
  card: ReviewCard;
  actions: Pick<ChatCardActions, "openTarget" | "resolveReview">;
}

function ItemRow({
  item,
  actions,
}: {
  item: ReviewCardItem;
  actions: ReviewCardViewProps["actions"];
}) {
  // From the click until the answer; a resolution that went through turns the mark into 해결됨 once the state arrives.
  const [busy, setBusy] = useState(false);
  const resolve = (): void => {
    if (busy) return;
    setBusy(true);
    const send = async (): Promise<void> => {
      if (!(await actions.resolveReview(item.target))) setBusy(false);
    };
    void send();
  };
  const { jump } = item;
  return (
    <li
      className={cx(styles.item, item.verdict === null ? undefined : VERDICT_CLASS[item.verdict])}
      data-cs-review-item={item.target}
      data-cs-review-item-verdict={item.verdict ?? undefined}
      data-cs-review-mark={item.mark}
    >
      <div className={styles.itemHead}>
        {item.verdict !== null && (
          <Tag tone={VERDICT_TONE[item.verdict]}>{strings.review.verdict[item.verdict]}</Tag>
        )}
        {jump === null ? (
          <span className={styles.target}>{item.target}</span>
        ) : (
          <button
            type="button"
            className={cx(styles.target, styles.targetLink)}
            aria-label={strings.review.openTarget(item.target)}
            data-cs-review-open-target={jump.viewId}
            onClick={() => {
              actions.openTarget(jump);
            }}
          >
            {item.target}
          </button>
        )}
        <span className={styles.itemActions}>
          {item.mark === "open" && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={resolve}
              data-cs-review-resolve=""
            >
              {strings.review.resolve}
            </Button>
          )}
          {item.mark === "resolved" && <Tag tone="quiet">{strings.review.resolved}</Tag>}
          {item.mark === "superseded" && <Tag tone="quiet">{strings.review.superseded}</Tag>}
        </span>
      </div>
      {item.note !== null && <p className={styles.note}>{item.note}</p>}
      {item.issues.length > 0 && (
        <ul className={styles.issues}>
          {item.issues.map((issue, index) => (
            <li key={index} className={styles.issue} data-cs-review-issue="">
              <div className={styles.issueHead}>
                <Tag tone={SEVERITY_TONE[issue.severity]}>
                  {strings.review.severity[issue.severity]}
                </Tag>
                <span className={styles.category}>{issue.category}</span>
                <span data-cs-review-stage={issue.stage}>
                  <Tag tone="info">{strings.review.stage[issue.stage]}</Tag>
                </span>
              </div>
              <p className={styles.detail}>{issue.detail}</p>
              {issue.fix !== null && (
                <p className={styles.fix}>
                  <span className={styles.fixLabel}>{strings.review.fix}</span>
                  {issue.fix}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * Draw a review card.
 * @param props - the card and the actions it uses.
 * @returns the element.
 */
export function ReviewCardView({ card, actions }: ReviewCardViewProps) {
  return (
    <Card
      padding="sm"
      className={styles.card}
      data-cs-card="review"
      data-cs-review-card={card.record}
      data-cs-review-verdict={card.verdict}
    >
      <CardHeader
        title={card.label}
        description={countsText(card.counts)}
        actions={
          <Tag tone={VERDICT_TONE[card.verdict]}>{strings.review.verdict[card.verdict]}</Tag>
        }
      />
      {card.summary !== null && <p className={styles.summary}>{card.summary}</p>}
      <ul className={styles.items}>
        {card.items.map((item) => (
          <ItemRow key={item.target} item={item} actions={actions} />
        ))}
      </ul>
    </Card>
  );
}
