// The card of a call the agent proposed: what it would do and why, and — while it is pending and
// belongs to the session the card is drawn in — 승인 / 거절. After the decision it says which,
// with the call the accepted proposal ran. Test handles: `data-cs-card="proposal"`,
// `data-cs-proposal="<id>"`, `data-cs-proposal-status`, `data-cs-proposal-accept`,
// `data-cs-proposal-reject`.

import { Button, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import type { TagTone } from "@deepseek-ai/dsh-client-ui-primitives";
import { Card, CardHeader } from "@cs/ui-kit";
import { useState } from "react";
import { AssetStrip } from "./AssetStrip.tsx";
import type { ChatCardActions, ProposalCard } from "./contract.ts";
import styles from "./ProposalCardView.module.css";
import { ResultCardView } from "./ResultCardView.tsx";
import { strings } from "./strings.ts";
import { useSettled } from "./useSettled.ts";

const STATUS_TAG: Readonly<Record<ProposalCard["status"], { tone: TagTone; text: string }>> = {
  pending: { tone: "info", text: strings.cards.proposal },
  accepted: { tone: "success", text: strings.cards.accepted },
  rejected: { tone: "neutral", text: strings.cards.rejected },
  unknown: { tone: "quiet", text: strings.cards.proposal },
};

export interface ProposalCardViewProps {
  card: ProposalCard;
  actions: ChatCardActions;
}

/**
 * Draw a proposal card.
 * @param props - the card and the decision action.
 * @returns the element.
 */
export function ProposalCardView({ card, actions }: ProposalCardViewProps) {
  // From the click until the answer; after a decision the server took, until the state read
  // afterwards turns the card into a decided one (the buttons go away then).
  const [busy, setBusy] = useState(false);
  const decide = (decision: "accept" | "reject"): void => {
    if (busy) return;
    setBusy(true);
    const send = async (): Promise<void> => {
      if (!(await actions.decide(card.id, decision))) setBusy(false);
    };
    void send();
  };
  const tag = STATUS_TAG[card.status];
  // The card arrives a moment before the feed has read the state that holds the proposal.
  const missing = useSettled(card.status === "unknown");
  // An accepted proposal whose record the state does not hold says only 승인됨.
  const result =
    card.status === "accepted" &&
    card.result !== null &&
    (card.result.live || card.result.outputs.length > 0)
      ? card.result
      : null;
  return (
    <Card
      padding="sm"
      className={styles.card}
      data-cs-card="proposal"
      data-cs-proposal={card.id}
      data-cs-proposal-status={card.status}
    >
      <CardHeader
        title={card.label}
        description={card.reason === "" ? undefined : card.reason}
        actions={
          <span className={styles.headerActions}>
            {card.jump !== null && (
              <Button
                variant="ghost"
                size="sm"
                data-cs-card-open={card.jump.viewId}
                onClick={() => {
                  if (card.jump !== null) actions.openTarget(card.jump);
                }}
              >
                {strings.cards.openInView}
              </Button>
            )}
            <Tag tone={tag.tone}>{tag.text}</Tag>
          </span>
        }
      />
      <AssetStrip
        assets={card.inputs}
        label={strings.cards.inputs}
        onOpenAsset={actions.openAsset}
      />
      {card.lines.length > 0 && (
        <ul className={styles.lines}>
          {card.lines.map((line, index) => (
            <li key={index} className={styles.line}>
              {line.label !== "" && <span className={styles.lineLabel}>{line.label}</span>}
              <span className={styles.lineValue}>{line.value}</span>
            </li>
          ))}
        </ul>
      )}
      {missing && <p className={styles.muted}>{strings.cards.proposalUnknown}</p>}
      {result !== null && <ResultCardView card={result} actions={actions} nested />}
      {card.decidable && (
        <div className={styles.footer}>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              decide("reject");
            }}
            data-cs-proposal-reject=""
          >
            {strings.cards.reject}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() => {
              decide("accept");
            }}
            data-cs-proposal-accept=""
          >
            {strings.cards.accept}
          </Button>
        </div>
      )}
    </Card>
  );
}
