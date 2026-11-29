// What a preset proposal would change (or changed): each partial edit as the old text struck
// through and the new text marked, a whole new text folded when it is long, and the new name or
// description. Drawn the same in the view and in the chat cards.
// Test handles: `data-cs-preset-change`, `data-cs-preset-edit="<index>"`, `-old`, `-new`,
// `data-cs-preset-change-content`, `data-cs-preset-fold-toggle`.

import { useState } from "react";
import type { ProposalChange } from "./contract.ts";
import { foldedText, isLong } from "./model.ts";
import styles from "./ProposalChangeView.module.css";
import { strings } from "./strings.ts";

/** A text in a monospace block, folded at first when it is long. */
export function FoldableText({ text, label }: { text: string; label?: string }) {
  const long = isLong(text);
  const [open, setOpen] = useState(false);
  const shown = long && !open ? `${foldedText(text)}…` : text;
  return (
    <div className={styles.block}>
      {label !== undefined && <span className={styles.label}>{label}</span>}
      <pre className={styles.text} data-cs-preset-change-content="">
        {shown}
      </pre>
      {long && (
        <button
          type="button"
          className={styles.toggle}
          data-cs-preset-fold-toggle=""
          aria-expanded={open}
          onClick={() => {
            setOpen((value) => !value);
          }}
        >
          {open ? strings.proposals.showLess : strings.proposals.showAll}
        </button>
      )}
    </div>
  );
}

export interface ProposalChangeViewProps {
  change: ProposalChange;
  action: "create" | "update";
}

/**
 * Draw what a proposal changes.
 * @param props - the change and whether it makes a new preset.
 * @returns the element.
 */
export function ProposalChangeView({ change, action }: ProposalChangeViewProps) {
  const p = strings.proposals;
  return (
    <div className={styles.root} data-cs-preset-change="">
      {action === "update" && change.name !== null && (
        <div className={styles.line}>
          <span className={styles.label}>{p.newName}</span>
          <span className={styles.value}>{change.name}</span>
        </div>
      )}
      {change.description !== null && (action === "update" || change.description !== "") && (
        <div className={styles.line}>
          <span className={styles.label}>{p.newDescription}</span>
          <span className={styles.value}>
            {change.description === "" ? p.clearedDescription : change.description}
          </span>
        </div>
      )}
      {change.inline === true && (
        <div className={styles.line}>
          <span className={styles.value}>{p.inlineYes}</span>
        </div>
      )}
      {change.edits?.map((edit, index) => (
        <div key={index} className={styles.edit} data-cs-preset-edit={String(index)}>
          <span className={styles.label}>{p.editLabel(index)}</span>
          <del className={styles.old} data-cs-preset-edit-old="">
            {edit.old_text}
          </del>
          <ins className={styles.new} data-cs-preset-edit-new="">
            {edit.new_text === "" ? p.removedText : edit.new_text}
          </ins>
        </div>
      ))}
      {change.content !== null && (
        <FoldableText
          text={change.content}
          label={action === "create" ? p.createContent : p.newContent}
        />
      )}
    </div>
  );
}
