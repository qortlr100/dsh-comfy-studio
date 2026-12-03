// The list column: the entry of the agent's proposals (with how many wait), then one row per
// preset with its name, description, switches as tags and its pending proposals.
// Test handles: `data-cs-preset-list`, `data-cs-preset-proposals-open`,
// `data-cs-preset-pending-count`, `data-cs-preset-row="<id>"`,
// `data-cs-preset-row-tag="enabled|disabled|inline|auto_improve|pending"`, `data-cs-preset-tags`
// (the context tags of a row that has any; each is `data-cs-preset-tag="families|roles|kinds:<value>"`).

import { Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import type { TagTone } from "@deepseek-ai/dsh-client-ui-primitives";
import type { PresetFamilyChoice } from "@cs/preset/types";
import { cx } from "@cs/ui-kit";
import type { PresetRow } from "./contract.ts";
import styles from "./PresetList.module.css";
import { strings } from "./strings.ts";

/** What the detail pane shows. */
export type Selection =
  | { readonly kind: "none" }
  | { readonly kind: "proposals" }
  | { readonly kind: "new" }
  | { readonly kind: "preset"; readonly id: string };

export interface PresetListProps {
  rows: readonly PresetRow[];
  /** The families' names, for the tags. */
  familyChoices: readonly PresetFamilyChoice[];
  /** Every pending proposal, of any preset or a new one. */
  pendingTotal: number;
  selection: Selection;
  onSelect: (selection: Selection) => void;
}

/** One tag with its handle; dsh's `Tag` takes no attributes of its own. */
function RowTag({ tag, tone, text }: { tag: string; tone: TagTone; text: string }) {
  return (
    <span className={styles.tag} data-cs-preset-row-tag={tag}>
      <Tag tone={tone}>{text}</Tag>
    </span>
  );
}

/**
 * Draw the list column.
 * @param props - the rows, the pending total, the selection and its callback.
 * @returns the element.
 */
export function PresetList({
  rows,
  familyChoices,
  pendingTotal,
  selection,
  onSelect,
}: PresetListProps) {
  const l = strings.list;
  const c = strings.context;
  /** The context tags of a row, with their labels, kinds first (the order the agent's line has). */
  const tagsOf = (row: PresetRow): Array<{ key: string; label: string }> => [
    ...row.kinds.map((value) => ({ key: `kinds:${value}`, label: c.kindLabels[value] ?? value })),
    ...row.roles.map((value) => ({ key: `roles:${value}`, label: c.roleLabels[value] ?? value })),
    ...row.families.map((value) => ({
      key: `families:${value}`,
      label: familyChoices.find((choice) => choice.id === value)?.name ?? value,
    })),
  ];
  return (
    <nav className={styles.root} aria-label={l.label} data-cs-preset-list="">
      <button
        type="button"
        className={cx(
          styles.item,
          styles.proposals,
          selection.kind === "proposals" && styles.selected,
        )}
        aria-current={selection.kind === "proposals" || undefined}
        data-cs-preset-proposals-open=""
        onClick={() => {
          onSelect({ kind: "proposals" });
        }}
      >
        <span className={styles.name}>{l.proposals}</span>
        <span className={styles.description}>{l.proposalsHint(pendingTotal)}</span>
        {pendingTotal > 0 && (
          <span className={styles.count} data-cs-preset-pending-count={String(pendingTotal)}>
            <Tag tone="info">{String(pendingTotal)}</Tag>
          </span>
        )}
      </button>
      <ul className={styles.rows}>
        {rows.map((row) => {
          const selected = selection.kind === "preset" && selection.id === row.id;
          return (
            <li key={row.id}>
              <button
                type="button"
                className={cx(styles.item, selected && styles.selected)}
                aria-current={selected || undefined}
                data-cs-preset-row={row.id}
                onClick={() => {
                  onSelect({ kind: "preset", id: row.id });
                }}
              >
                <span className={styles.name}>{row.name}</span>
                {row.description !== "" && (
                  <span className={styles.description}>{row.description}</span>
                )}
                {tagsOf(row).length > 0 && (
                  <span className={styles.tags} data-cs-preset-tags="">
                    {tagsOf(row).map((tag) => (
                      <span key={tag.key} className={styles.tag} data-cs-preset-tag={tag.key}>
                        <Tag tone="neutral">{tag.label}</Tag>
                      </span>
                    ))}
                  </span>
                )}
                <span className={styles.tags}>
                  {row.enabled ? (
                    <RowTag tag="enabled" tone="success" text={l.enabled} />
                  ) : (
                    <RowTag tag="disabled" tone="neutral" text={l.disabled} />
                  )}
                  {row.inline && <RowTag tag="inline" tone="info" text={l.inline} />}
                  {row.autoImprove && (
                    <RowTag tag="auto_improve" tone="warning" text={l.autoImprove} />
                  )}
                  {row.pending > 0 && (
                    <RowTag tag="pending" tone="info" text={l.pending(row.pending)} />
                  )}
                  <span className={styles.chars}>{l.chars(row.chars)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
