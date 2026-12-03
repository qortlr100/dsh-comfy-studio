// The entry in `conversation.chat.turnTail`: after a closed turn, whose tool calls dsh folds
// away, the turn's proposals again (with their buttons while pending) and a strip of the assets
// the turn's calls made. Nothing for an open turn, where the tool views show the same cards.
// After the chat's last closed turn, also what the chat shows of the sessions it delegated to
// (subagent children, which no other screen draws): their pending proposals, decided here, and
// their latest reviews. The slot gives no "last turn" sign, so the tails say which turns they
// draw (turn-tails.ts) and the highest one draws these groups.
// Test handles: `data-cs-turn-tail="<turn>"`, `data-cs-turn-outputs`,
// `data-cs-delegated="proposals"`, `data-cs-delegated="reviews"`.

import type {} from "@deepseek-ai/dsh-client-ui-chat/client";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { useEffect, useMemo } from "react";
import { AssetStrip } from "./AssetStrip.tsx";
import type { ChatCardsInjected, DelegatedTail } from "./contract.ts";
import { delegatedProposalsOf, tailOf } from "./model.ts";
import { ProposalCardView } from "./ProposalCardView.tsx";
import { delegatedReviewsOf } from "./review.ts";
import { ReviewCardView } from "./ReviewCardView.tsx";
import { strings } from "./strings.ts";
import styles from "./TurnTail.module.css";

export type TurnTailProps = PropsRuntime<"conversation.chat.turnTail"> &
  InjectFace<ChatCardsInjected>;

const NO_DELEGATED: DelegatedTail = { proposals: [], reviews: [] };

/**
 * Draw what follows a closed turn.
 * @param props - the turn as the slot passes it, and the chat cards' face.
 * @returns the proposals and the outputs, and after the last turn the delegated groups; null when the turn is open
 *   or there is nothing to draw.
 */
export function TurnTail({
  turn,
  sessionId,
  actions,
  turnTails,
  useProject,
  useOperations,
  useLastTurns,
}: TurnTailProps) {
  const feed = useProject((value) => value);
  const operations = useOperations((value) => value);
  const closed = turn.status === "closed";
  const number = turn.turn;
  useEffect(
    () => (closed ? turnTails.add(sessionId, number) : undefined),
    [turnTails, closed, sessionId, number],
  );
  const last = useLastTurns((turns) => turns.get(sessionId)) === number && closed;
  const tail = useMemo(
    () => (closed ? tailOf(feed, sessionId, number, operations) : null),
    [closed, feed, sessionId, number, operations],
  );
  const delegated = useMemo(
    (): DelegatedTail =>
      last
        ? {
            proposals: delegatedProposalsOf(feed, sessionId, operations),
            reviews: delegatedReviewsOf(feed.state, sessionId, operations),
          }
        : NO_DELEGATED,
    [last, feed, sessionId, operations],
  );
  if (tail === null) return null;
  if (
    tail.proposals.length === 0 &&
    tail.outputs.length === 0 &&
    delegated.proposals.length === 0 &&
    delegated.reviews.length === 0
  ) {
    return null;
  }
  return (
    <div className={styles.root} data-cs-turn-tail={String(number)}>
      {tail.proposals.map((card) => (
        <ProposalCardView key={card.id} card={card} actions={actions} />
      ))}
      {tail.outputs.length > 0 && (
        <AssetStrip
          assets={tail.outputs}
          label={strings.cards.turnOutputs}
          onOpenAsset={actions.openAsset}
          data-cs-turn-outputs=""
        />
      )}
      {delegated.proposals.length > 0 && (
        <div className={styles.group} data-cs-delegated="proposals">
          <div className={styles.groupTitle}>{strings.cards.delegatedProposals}</div>
          {delegated.proposals.map((card) => (
            <ProposalCardView key={card.id} card={card} actions={actions} />
          ))}
        </div>
      )}
      {delegated.reviews.length > 0 && (
        <div className={styles.group} data-cs-delegated="reviews">
          <div className={styles.groupTitle}>{strings.cards.delegatedReviews}</div>
          {delegated.reviews.map((card) => (
            <ReviewCardView key={card.record} card={card} actions={actions} />
          ))}
        </div>
      )}
    </div>
  );
}
