// The list column: the search box, the ways to bring a workflow in (a file, another project, a
// run a server remembers), and every workflow with its node and field counts, its default place
// and, for a variant, its parent. Test handles: `data-cs-wf-import`, `-copy`, `-import-run`, `-library`.

import { Button, IconSearchOutlineRegular, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { EmptyState, Spinner, cx } from "@cs/ui-kit";
import type { TargetChoice, WorkflowEntry } from "./contract.ts";
import styles from "./ListPane.module.css";
import { targetLabel } from "./model.ts";
import { strings } from "./strings.ts";

export interface ListPaneProps {
  /** Every workflow, for the empty message. */
  total: number;
  /** The workflows the search keeps. */
  workflows: readonly WorkflowEntry[];
  /** The places of the catalog, to name a workflow's default place. */
  choices: readonly TargetChoice[];
  query: string;
  onQuery: (query: string) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Files being imported from this view. */
  importing: boolean;
  onImport: () => void;
  onImportRun: () => void;
  onImportSaved: () => void;
  onCopy: () => void;
  onLibrary: () => void;
}

/**
 * Draw the list column.
 * @param props - the workflows, the search and the callbacks.
 * @returns the column.
 */
export function ListPane({
  total,
  workflows,
  choices,
  query,
  onQuery,
  selectedId,
  onSelect,
  importing,
  onImport,
  onImportRun,
  onImportSaved,
  onCopy,
  onLibrary,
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
          data-cs-wf-search=""
          onChange={(event) => {
            onQuery(event.currentTarget.value);
          }}
        />
        <div className={styles.actions}>
          <Button
            variant="primary"
            size="sm"
            disabled={importing}
            data-cs-wf-import=""
            onClick={onImport}
          >
            {importing ? <Spinner size={14} label={strings.list.importing} /> : null}
            {strings.list.importFile}
          </Button>
          <Button variant="outline" size="sm" data-cs-wf-import-run="" onClick={onImportRun}>
            {strings.list.importRun}
          </Button>
          <Button variant="outline" size="sm" data-cs-wf-import-saved="" onClick={onImportSaved}>
            {strings.list.importSaved}
          </Button>
          <Button variant="outline" size="sm" data-cs-wf-copy="" onClick={onCopy}>
            {strings.list.copyFrom}
          </Button>
          <Button variant="outline" size="sm" data-cs-wf-library="" onClick={onLibrary}>
            {strings.list.library}
          </Button>
        </div>
      </div>
      {workflows.length === 0 ? (
        <EmptyState
          variant="inline"
          title={total === 0 ? strings.list.emptyTitle : strings.list.noMatchTitle}
          description={
            total === 0 ? strings.list.emptyDescription : strings.list.noMatchDescription
          }
        />
      ) : (
        <ul className={styles.list} aria-label={strings.list.label} data-cs-wf-list="">
          {workflows.map((entry) => (
            <li key={entry.id} className={styles.item}>
              <button
                type="button"
                className={cx(styles.row, entry.id === selectedId && styles.selected)}
                aria-current={entry.id === selectedId ? "true" : undefined}
                data-cs-wf-item={entry.id}
                onClick={() => {
                  onSelect(entry.id);
                }}
              >
                <span className={styles.name}>{entry.name}</span>
                {entry.description !== "" && (
                  <span className={styles.description}>{entry.description}</span>
                )}
                <span className={styles.meta}>
                  {strings.list.nodes(entry.nodes)} · {strings.list.fields(entry.fields.length)} ·{" "}
                  {entry.target === null
                    ? strings.list.noTarget
                    : strings.list.target(targetLabel(choices, entry.target))}
                </span>
                {entry.parentName !== null && (
                  <span className={styles.meta}>{strings.list.variantOf(entry.parentName)}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
