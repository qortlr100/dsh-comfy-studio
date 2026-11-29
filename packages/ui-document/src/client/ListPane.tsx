// The list column: the search box, the three ways to add a document, and every document with its
// kind, name, length and last change.

import {
  Button,
  IconLinkOutlineRegular,
  IconSearchOutlineRegular,
  Input,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { EmptyState, Spinner, cx, formatRelativeTime } from "@cs/ui-kit";
import type { DocEntry } from "./contract.ts";
import styles from "./ListPane.module.css";
import { strings } from "./strings.ts";

export interface ListPaneProps {
  /** Every document, for the empty message. */
  total: number;
  /** The documents the search keeps. */
  docs: readonly DocEntry[];
  query: string;
  onQuery: (query: string) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Files being imported from this view. */
  importing: boolean;
  onCreate: () => void;
  onAddLink: () => void;
  onImport: () => void;
}

/**
 * @param doc - a document.
 * @returns the small mark of its kind.
 */
function kindMark(doc: DocEntry) {
  if (doc.kind === "link") {
    return <IconLinkOutlineRegular size={14} aria-label={strings.list.kindLink} />;
  }
  return doc.kind === "text" ? strings.list.kindText : strings.list.kindMarkdown;
}

/**
 * Draw the list column.
 * @param props - the documents, the search and the callbacks.
 * @returns the column.
 */
export function ListPane({
  total,
  docs,
  query,
  onQuery,
  selectedId,
  onSelect,
  importing,
  onCreate,
  onAddLink,
  onImport,
}: ListPaneProps) {
  return (
    <div className={styles.root}>
      <div className={styles.head}>
        <Input
          type="search"
          autoComplete="off"
          aria-label={strings.list.searchLabel}
          placeholder={strings.list.searchPlaceholder}
          icon={<IconSearchOutlineRegular size={16} />}
          value={query}
          data-cs-doc-search=""
          onChange={(event) => {
            onQuery(event.currentTarget.value);
          }}
        />
        <div className={styles.actions}>
          <Button variant="primary" size="sm" data-cs-doc-create="" onClick={onCreate}>
            {strings.list.create}
          </Button>
          <Button variant="outline" size="sm" data-cs-doc-add-link="" onClick={onAddLink}>
            {strings.list.addLink}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={importing}
            data-cs-doc-import=""
            onClick={onImport}
          >
            {importing ? <Spinner size={14} label={strings.list.importing} /> : null}
            {strings.list.importFile}
          </Button>
        </div>
      </div>
      {docs.length === 0 ? (
        <EmptyState
          variant="inline"
          title={total === 0 ? strings.list.emptyTitle : strings.list.noMatchTitle}
          description={
            total === 0 ? strings.list.emptyDescription : strings.list.noMatchDescription
          }
        />
      ) : (
        <ul className={styles.list} aria-label={strings.list.label} data-cs-doc-list="">
          {docs.map((doc) => (
            <li key={doc.id} className={styles.item}>
              <button
                type="button"
                className={cx(styles.row, doc.id === selectedId && styles.selected)}
                aria-current={doc.id === selectedId ? "true" : undefined}
                data-cs-doc-item={doc.id}
                data-cs-doc-kind={doc.kind}
                onClick={() => {
                  onSelect(doc.id);
                }}
              >
                <span className={styles.kind}>{kindMark(doc)}</span>
                <span className={styles.text}>
                  <span className={styles.name}>{doc.name}</span>
                  <span className={styles.meta}>
                    {doc.kind === "link" ? "" : `${strings.list.chars(doc.chars)} · `}
                    {formatRelativeTime(doc.updatedAt)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
