// The list column of one kind: a search box, the ways to get a new item (make one, copy one from
// another project, the shared library), and one row per item with its portrait, name and
// one-line summary.

import {
  Button,
  IconPlusOutlineRegular,
  IconSearchOutlineRegular,
  Input,
  Tag,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { Card, EmptyState, MediaThumb } from "@cs/ui-kit";
import type { ItemRow } from "./contract.ts";
import styles from "./ListPane.module.css";
import type { KindStrings } from "./strings.ts";
import { strings } from "./strings.ts";

export interface ListPaneProps {
  /** The words of the kind listed. */
  strings: KindStrings;
  /** The rows that match the search. */
  rows: readonly ItemRow[];
  /** How many items of the kind the project has, whatever the search says. */
  total: number;
  query: string;
  onQuery: (query: string) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onCopy: () => void;
  /** Open the shared library dialog. */
  onLibrary: () => void;
}

/**
 * Draw the list column.
 * @param props - the rows, the search and what the buttons do.
 * @returns the column.
 */
export function ListPane({
  strings: said,
  rows,
  total,
  query,
  onQuery,
  selectedId,
  onSelect,
  onCreate,
  onCopy,
  onLibrary,
}: ListPaneProps) {
  return (
    <div className={styles.root} data-cs-char-list="">
      <div className={styles.head}>
        <Input
          icon={<IconSearchOutlineRegular />}
          type="search"
          value={query}
          placeholder={strings.list.searchPlaceholder}
          aria-label={said.list.searchLabel}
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
            {said.list.create}
          </Button>
          <Button size="sm" variant="outline" data-cs-char-copy="" onClick={onCopy}>
            {strings.list.copy}
          </Button>
          <Button size="sm" variant="outline" data-cs-ref-library="" onClick={onLibrary}>
            {strings.list.library}
          </Button>
        </div>
      </div>
      <div className={styles.rows} role="list" aria-label={said.list.label}>
        {total === 0 ? (
          <EmptyState
            variant="inline"
            title={said.states.emptyTitle}
            description={said.states.emptyDescription}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            variant="inline"
            title={said.states.noMatchTitle}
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
