// The list column: a search box, the two ways to get a new character, and one row per character
// with its portrait, name and one-line summary.

import {
  Button,
  IconPlusOutlineRegular,
  IconSearchOutlineRegular,
  Input,
  Tag,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { Card, EmptyState, MediaThumb } from "@cs/ui-kit";
import type { CharacterRow } from "./contract.ts";
import styles from "./ListPane.module.css";
import { strings } from "./strings.ts";

export interface ListPaneProps {
  /** The rows that match the search. */
  rows: readonly CharacterRow[];
  /** How many characters the project has, whatever the search says. */
  total: number;
  query: string;
  onQuery: (query: string) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onCopy: () => void;
}

/**
 * Draw the list column.
 * @param props - the rows, the search and what the buttons do.
 * @returns the column.
 */
export function ListPane({
  rows,
  total,
  query,
  onQuery,
  selectedId,
  onSelect,
  onCreate,
  onCopy,
}: ListPaneProps) {
  return (
    <div className={styles.root} data-cs-char-list="">
      <div className={styles.head}>
        <Input
          icon={<IconSearchOutlineRegular />}
          type="search"
          value={query}
          placeholder={strings.list.searchPlaceholder}
          aria-label={strings.list.searchLabel}
          data-cs-char-search=""
          onChange={(event) => {
            onQuery(event.target.value);
          }}
        />
        <div className={styles.buttons}>
          <Button
            size="sm"
            variant="primary"
            icon={<IconPlusOutlineRegular />}
            data-cs-char-new=""
            onClick={onCreate}
          >
            {strings.list.create}
          </Button>
          <Button size="sm" variant="outline" data-cs-char-copy="" onClick={onCopy}>
            {strings.list.copy}
          </Button>
        </div>
      </div>
      <div className={styles.rows} role="list" aria-label={strings.list.label}>
        {total === 0 ? (
          <EmptyState
            variant="inline"
            title={strings.states.emptyTitle}
            description={strings.states.emptyDescription}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            variant="inline"
            title={strings.states.noMatchTitle}
            description={strings.states.noMatchDescription}
          />
        ) : (
          rows.map((row) => (
            <Card
              key={row.id}
              padding="sm"
              interactive
              selected={row.id === selectedId}
              aria-pressed={row.id === selectedId}
              data-cs-char-item={row.id}
              onClick={() => {
                onSelect(row.id);
              }}
            >
              <div className={styles.row}>
                <div className={styles.portrait}>
                  <MediaThumb
                    kind="image"
                    src={row.portrait?.thumbUrl ?? null}
                    alt={row.portrait?.name ?? row.name}
                  />
                </div>
                <div className={styles.text}>
                  <span className={styles.name} data-cs-char-item-name="">
                    {row.name}
                  </span>
                  <span className={styles.summary}>
                    {row.summary === "" ? strings.list.noSummary : row.summary}
                  </span>
                  {row.proposal && (
                    <span className={styles.mark} data-cs-char-proposal="">
                      <Tag tone="info">{strings.list.proposal}</Tag>
                    </span>
                  )}
                </div>
              </div>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}
