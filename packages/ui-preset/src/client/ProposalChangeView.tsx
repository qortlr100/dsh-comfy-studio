// What a preset proposal would change (or changed): each partial edit as the old text struck
// through and the new text marked, a whole new text folded when it is long, and the new name or
// description. Drawn the same in the view and in the chat cards.
// Test handles: `data-cs-preset-change`, `data-cs-preset-edit="<index>"`, `-old`, `-new`,
// `data-cs-preset-change-content`, `data-cs-preset-fold-toggle`,
// `data-cs-preset-tag-change="families|roles|kinds"` (with `-before` and `-after` inside).

import { useState } from "react";
import type { ProposalChange, TagChange } from "./contract.ts";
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

/**
 * @param field - a tag field.
 * @param values - its values.
 * @returns them as the screen names them, joined; the empty text for none.
 */
function tagText(field: TagChange["field"], values: readonly string[]): string {
  const c = strings.context;
  if (values.length === 0) return c.none;
  const labels = field === "roles" ? c.roleLabels : field === "kinds" ? c.kindLabels : null;
  return values.map((value) => labels?.[value] ?? value).join(", ");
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
      {change.tags.map((tag) => (
        <div key={tag.field} className={styles.line} data-cs-preset-tag-change={tag.field}>
          <span className={styles.label}>{strings.context.changeLabel(tag.field)}</span>
          {tag.before !== null && (
            <>
              <span className={styles.value} data-cs-preset-tag-change-before="">
                {tagText(tag.field, tag.before)}
              </span>
              <span aria-hidden="true">→</span>
            </>
          )}
          <span className={styles.value} data-cs-preset-tag-change-after="">
            {tagText(tag.field, tag.after)}
          </span>
        </div>
      ))}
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
