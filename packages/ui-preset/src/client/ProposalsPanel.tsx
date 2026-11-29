// The detail pane's proposal list: the agent's proposals that wait for the user (with 승인 /
// 거절), then a short history of the decided ones. Test handles: `data-cs-preset-proposals`,
// `data-cs-preset-proposals-pending`, `data-cs-preset-proposals-history`.

import { Section } from "@cs/ui-kit";
import type { PresetActions, ProposalView } from "./contract.ts";
import { ProposalCard } from "./ProposalCard.tsx";
import styles from "./ProposalsPanel.module.css";
import { strings } from "./strings.ts";

export interface ProposalsPanelProps {
  pending: readonly ProposalView[];
  decided: readonly ProposalView[];
  actions: Pick<PresetActions, "decide">;
}

/**
 * Draw the proposal list.
 * @param props - the pending and the decided proposals, and the decision action.
 * @returns the element.
 */
export function ProposalsPanel({ pending, decided, actions }: ProposalsPanelProps) {
  const p = strings.proposals;
  return (
    <div className={styles.root} data-cs-preset-proposals="">
      <div className={styles.head}>
        <h2 className={styles.title}>{p.title}</h2>
        <p className={styles.description}>{p.description}</p>
      </div>
      <Section title={p.pendingTitle} data-cs-preset-proposals-pending="">
        {pending.length === 0 ? (
          <p className={styles.empty}>{p.pendingEmpty}</p>
        ) : (
          <div className={styles.cards}>
            {pending.map((proposal) => (
              <ProposalCard key={proposal.id} proposal={proposal} decidable actions={actions} />
            ))}
          </div>
        )}
      </Section>
      <Section title={p.historyTitle} data-cs-preset-proposals-history="">
        {decided.length === 0 ? (
          <p className={styles.empty}>{p.historyEmpty}</p>
        ) : (
          <div className={styles.cards}>
            {decided.map((proposal) => (
              <ProposalCard
                key={proposal.id}
                proposal={proposal}
                decidable={false}
                actions={actions}
              />
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
