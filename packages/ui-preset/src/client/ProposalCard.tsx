// The card of one preset proposal, drawn the same in the view's proposal list, in the chat's tool
// row and in the turn's tail (the look of @cs/ui-chat-cards' proposal card): which preset, the
// agent's note, what would change, and — while it waits and the place may decide it — 승인 /
// 거절. A decided one says which, a failed one why. Test handles: `data-cs-preset-proposal="<id>"`,
// `data-cs-preset-proposal-status`, `data-cs-preset-proposal-accept`, `-reject`, `-error`.

import { Button, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import type { TagTone } from "@deepseek-ai/dsh-client-ui-primitives";
import type { PresetProposalStatus } from "@cs/preset/types";
import { Card, CardHeader } from "@cs/ui-kit";
import { useState } from "react";
import type { PresetActions, ProposalView } from "./contract.ts";
import styles from "./ProposalCard.module.css";
import { ProposalChangeView } from "./ProposalChangeView.tsx";
import { strings } from "./strings.ts";

const STATUS_TONE: Readonly<Record<PresetProposalStatus, TagTone>> = {
  pending: "info",
  accepted: "success",
  rejected: "neutral",
  failed: "danger",
  auto: "success",
};

export interface ProposalCardProps {
  proposal: ProposalView;
  /** Whether the buttons show while the proposal waits. */
  decidable: boolean;
  actions: Pick<PresetActions, "decide">;
}

/**
 * Draw a proposal card.
 * @param props - the proposal, whether it may be decided here, and the decision action.
 * @returns the element.
 */
export function ProposalCard({ proposal, decidable, actions }: ProposalCardProps) {
  // From the click until the answer; after a decision the server took, until the read afterwards
  // turns the card into a decided one (the buttons go away then).
  const [busy, setBusy] = useState(false);
  const decide = (decision: "accept" | "reject"): void => {
    if (busy) return;
    setBusy(true);
    const send = async (): Promise<void> => {
      if (!(await actions.decide(proposal.id, decision))) setBusy(false);
    };
    void send();
  };
  const p = strings.proposals;
  const title =
    proposal.action === "create"
      ? p.createTitle(proposal.presetName)
      : p.updateTitle(proposal.presetName);
  const showButtons = decidable && proposal.status === "pending";
  return (
    <Card
      padding="sm"
      className={styles.card}
      data-cs-preset-proposal={proposal.id}
      data-cs-preset-proposal-status={proposal.status}
    >
      <CardHeader
        title={title}
        description={proposal.note === "" ? undefined : proposal.note}
        actions={<Tag tone={STATUS_TONE[proposal.status]}>{p.status[proposal.status]}</Tag>}
      />
      <ProposalChangeView change={proposal.change} action={proposal.action} />
      {proposal.error !== null && (
        <p className={styles.error} data-cs-preset-proposal-error="">
          {p.failedReason(proposal.error)}
        </p>
      )}
      {showButtons && (
        <div className={styles.footer}>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              decide("reject");
            }}
            data-cs-preset-proposal-reject=""
          >
            {p.reject}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() => {
              decide("accept");
            }}
            data-cs-preset-proposal-accept=""
          >
            {p.accept}
          </Button>
        </div>
      )}
    </Card>
  );
}
