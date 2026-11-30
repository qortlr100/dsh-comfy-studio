// The dialog that makes a template from a workflow a ComfyUI server has saved (its own library):
// the place (no choice when there is one), a search over the saved paths, the list (name, then
// folder · changed time · size), a name field prefilled with the file's name, and "가져오기", which
// runs `workflow.import_saved` as the user. A refusal stays in the dialog with the operation's
// sentence; a conversion that left notes ends in a confirmation that lists them. The frame, the
// states and the styles are those of the run import (ImportRunDialog.tsx). Test handles:
// `data-cs-wf-import-saved-dialog` (the body), `-import-saved-target` (the place select, shown when
// there are several), `-import-saved-no-target`, `-import-saved-loading`, `-import-saved-message`
// (with `data-cs-wf-import-saved-kind="unsupported|failed|unavailable"`), `-import-saved-retry`,
// `-import-saved-empty`, `-import-saved-search`, `-import-saved-no-match`, `-import-saved-capped`,
// `-import-saved-list`, `-import-saved-item="<path>"` (with `aria-pressed`), `-import-saved-name`,
// `-import-saved-error` (the refusal), `-import-saved-notes` (the confirmation, one `li` per note),
// `-import-saved-submit`, `-import-saved-confirm`, `-import-saved-cancel`.

import {
  Button,
  IconSearchOutlineRegular,
  Input,
  Modal,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { EmptyState, Field, Select, Spinner, formatDateTime, formatRelativeTime } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { LookupResult, TargetChoice, WorkflowActions } from "./contract.ts";
import styles from "./ImportRunDialog.module.css";
import {
  createLatest,
  defaultSavedName,
  filterSaved,
  hasSaved,
  importNameError,
  importSavedParams,
  savedFolder,
  savedName,
  savedSize,
} from "./lookups.ts";
import { strings } from "./strings.ts";
import type { SavedWorkflowItem, ServerSavedAnswer } from "@cs/workflow/lookup-wire";

export interface ImportSavedDialogProps {
  /** The places of the catalog. */
  choices: readonly TargetChoice[];
  /** The catalog has not been read yet. */
  loadingCatalog: boolean;
  actions: Pick<WorkflowActions, "serverSaved" | "importSaved">;
  /** Called with the new workflow's id once it is made. */
  onImported: (id: string) => void;
  onClose: () => void;
}

/** What the list shows for one place. */
interface Settled {
  /** The place's `TargetChoice.value` the read was for. */
  readonly place: string;
  readonly result: LookupResult<ServerSavedAnswer>;
}

/**
 * The explanation shown instead of a list.
 * @param props - what kind of explanation it is, its sentence, the server's own words (may be empty) and a retry.
 * @returns the explanation.
 */
function Explanation({
  kind,
  text,
  detail,
  onRetry,
}: {
  kind: "unsupported" | "failed" | "unavailable";
  text: string;
  detail: string;
  onRetry: (() => void) | null;
}) {
  return (
    <div role="status" data-cs-wf-import-saved-message="" data-cs-wf-import-saved-kind={kind}>
      <p className={styles.hint}>{text}</p>
      {detail !== "" && <p className={styles.detail}>{detail}</p>}
      {onRetry !== null && (
        <Button variant="outline" size="sm" data-cs-wf-import-saved-retry="" onClick={onRetry}>
          {strings.importSaved.retry}
        </Button>
      )}
    </div>
  );
}

/**
 * @param item - a saved workflow.
 * @returns its second line: folder, changed time, size; what is not known is left out.
 */
function metaLine(item: SavedWorkflowItem): string {
  const folder = savedFolder(item.path);
  const parts = [
    folder === "" ? strings.importSaved.topFolder : folder,
    item.modified_at === null
      ? strings.importSaved.unknownTime
      : `${formatDateTime(item.modified_at)} (${formatRelativeTime(item.modified_at)})`,
    savedSize(item.bytes),
  ];
  return parts.filter((part) => part !== "").join(" · ");
}

/**
 * Draw the dialog. Mount it while it is open: it reads the saved workflows of the place when it has one.
 * @param props - the places and the callbacks.
 * @returns the dialog.
 */
export function ImportSavedDialog({
  choices,
  loadingCatalog,
  actions,
  onImported,
  onClose,
}: ImportSavedDialogProps) {
  const [chosen, setChosen] = useState<string | null>(null);
  // With one place there is nothing to choose.
  const place = choices.length === 1 ? (choices[0]?.value ?? null) : chosen;
  const choice = choices.find((entry) => entry.value === place) ?? null;
  const [settled, setSettled] = useState<Settled | null>(null);
  const [query, setQuery] = useState("");
  const [path, setPath] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  /** The notes of a done import: the dialog turns into their confirmation. */
  const [notes, setNotes] = useState<readonly string[] | null>(null);
  const [latest] = useState(createLatest);
  // Primitives, so that a catalog that is read again does not read the list again.
  const provider = choice?.key.provider ?? null;
  const target = choice?.key.target ?? null;

  const load = useCallback((): void => {
    if (place === null || provider === null || target === null) return;
    const ticket = latest.begin();
    const read = async (): Promise<void> => {
      const result = await actions.serverSaved({ provider, target });
      // A later read (another place, or a retry) owns the list now.
      if (latest.current(ticket)) setSettled({ place, result });
    };
    void read();
  }, [actions, place, provider, target, latest]);

  useEffect(() => {
    load();
    return () => {
      latest.begin();
    };
  }, [load, latest]);

  const current = settled !== null && settled.place === place ? settled.result : null;
  const answer = current !== null && current.ok ? current.value : null;
  const listed = answer !== null && answer.supported && answer.ok ? answer : null;
  const items = useMemo(() => listed?.workflows ?? [], [listed]);
  const shown = useMemo(() => filterSaved(items, query), [items, query]);
  // A pick the search hides is no pick: what is imported is always in sight.
  const picked = hasSaved(shown, path) ? path : null;
  const nameProblem = importNameError(name);
  const ready = choice !== null && picked !== null && nameProblem === null && !busy;

  const retry = (): void => {
    setSettled(null);
    load();
  };

  const submit = (): void => {
    if (!ready) return;
    setBusy(true);
    setRefusal(null);
    const go = async (): Promise<void> => {
      const outcome = await actions.importSaved(importSavedParams(choice.key, picked, name));
      setBusy(false);
      if (outcome.kind === "failed") {
        setRefusal(outcome.message);
        return;
      }
      onImported(outcome.id);
      if (outcome.notes.length === 0) onClose();
      else setNotes(outcome.notes);
    };
    void go();
  };

  const options: SelectOption[] = choices.map((entry) => ({
    value: entry.value,
    label: entry.label,
    ...(entry.problem !== null
      ? { description: strings.run.targetUnreachable(entry.problem) }
      : entry.kind === ""
        ? {}
        : { description: entry.kind }),
  }));

  const footer =
    notes === null ? (
      <div className={styles.footer}>
        <Button variant="outline" size="sm" data-cs-wf-import-saved-cancel="" onClick={onClose}>
          {strings.importSaved.cancel}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={!ready}
          data-cs-wf-import-saved-submit=""
          onClick={submit}
        >
          {busy ? <Spinner size={14} label={strings.importSaved.working} /> : null}
          {strings.importSaved.submit}
        </Button>
      </div>
    ) : (
      <div className={styles.footer}>
        <Button variant="primary" size="sm" data-cs-wf-import-saved-confirm="" onClick={onClose}>
          {strings.importSaved.confirm}
        </Button>
      </div>
    );

  return (
    <Modal
      open
      onClose={onClose}
      title={strings.importSaved.title}
      closeLabel={strings.importSaved.close}
      footer={footer}
    >
      {/* Locked while the request is out. */}
      <fieldset className={styles.body} disabled={busy} data-cs-wf-import-saved-dialog="">
        {notes !== null ? (
          <>
            <p className={styles.hint}>{strings.importSaved.doneLead}</p>
            <div>
              <span className={styles.label}>{strings.importSaved.notesLead}</span>
              <ul className={styles.notes} data-cs-wf-import-saved-notes="">
                {notes.map((note, index) => (
                  <li key={`${String(index)}:${note}`}>{note}</li>
                ))}
              </ul>
            </div>
          </>
        ) : (
          <>
            <p className={styles.hint}>{strings.importSaved.lead}</p>
            {loadingCatalog ? (
              <Spinner size={16} label={strings.run.catalogLoading} />
            ) : choices.length === 0 ? (
              <p className={styles.hint} data-cs-wf-import-saved-no-target="">
                {strings.importSaved.noTarget}
              </p>
            ) : (
              choices.length > 1 && (
                <Field label={strings.importSaved.target}>
                  <Select
                    fullWidth
                    value={place}
                    options={options}
                    placeholder={strings.importSaved.targetPlaceholder}
                    aria-label={strings.importSaved.target}
                    data-cs-wf-import-saved-target=""
                    onChange={(value) => {
                      setChosen(value);
                      setPath(null);
                      setName("");
                      setRefusal(null);
                    }}
                  />
                </Field>
              )
            )}

            {choice !== null && current === null && (
              <div data-cs-wf-import-saved-loading="">
                <Spinner size={16} label={strings.importSaved.loading} />
              </div>
            )}
            {current !== null && !current.ok && (
              <Explanation
                kind={current.message === null ? "unavailable" : "failed"}
                text={
                  current.message === null
                    ? strings.importSaved.unavailable
                    : strings.importSaved.unreadable
                }
                detail={current.message ?? ""}
                onRetry={current.message === null ? null : retry}
              />
            )}
            {answer !== null && !answer.supported && (
              <Explanation
                kind="unsupported"
                text={strings.importSaved.unsupported}
                detail={answer.message}
                onRetry={null}
              />
            )}
            {answer !== null && answer.supported && !answer.ok && (
              <Explanation
                kind="failed"
                text={strings.importSaved.unreadable}
                detail={answer.message}
                onRetry={retry}
              />
            )}
            {listed !== null && items.length === 0 && (
              <div data-cs-wf-import-saved-empty="">
                <EmptyState variant="inline" title={strings.importSaved.empty} />
              </div>
            )}
            {listed !== null && items.length > 0 && (
              <div className={styles.runs}>
                <span className={styles.label}>{strings.importSaved.list}</span>
                <Input
                  type="search"
                  autoComplete="off"
                  aria-label={strings.importSaved.searchLabel}
                  placeholder={strings.importSaved.searchPlaceholder}
                  icon={<IconSearchOutlineRegular size={16} />}
                  value={query}
                  data-cs-wf-import-saved-search=""
                  onChange={(event) => {
                    setQuery(event.currentTarget.value);
                  }}
                />
                {shown.length === 0 ? (
                  <p className={styles.hint} data-cs-wf-import-saved-no-match="">
                    {strings.importSaved.noMatch}
                  </p>
                ) : (
                  <ul
                    className={styles.list}
                    aria-label={strings.importSaved.listLabel}
                    data-cs-wf-import-saved-list=""
                  >
                    {shown.map((item) => (
                      <li key={item.path} className={styles.item}>
                        <button
                          type="button"
                          className={styles.row}
                          aria-pressed={item.path === picked}
                          data-cs-wf-import-saved-item={item.path}
                          onClick={() => {
                            setPath(item.path);
                            setName(defaultSavedName(item.path));
                            setRefusal(null);
                          }}
                        >
                          <span className={styles.when}>{savedName(item.path)}</span>
                          <span className={styles.meta}>{metaLine(item)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {listed.total > items.length && (
                  <p className={styles.hint} data-cs-wf-import-saved-capped="">
                    {strings.importSaved.capped(items.length)}
                  </p>
                )}
              </div>
            )}
            {items.length > 0 && picked === null && (
              <p className={styles.hint}>{strings.importSaved.pickFirst}</p>
            )}

            {picked !== null && (
              <Field
                label={strings.importSaved.name}
                hint={strings.importSaved.nameHint}
                {...(nameProblem === null ? {} : { error: nameProblem })}
              >
                <Input
                  type="text"
                  autoComplete="off"
                  placeholder={strings.importSaved.namePlaceholder}
                  value={name}
                  data-cs-wf-import-saved-name=""
                  onChange={(event) => {
                    setName(event.currentTarget.value);
                  }}
                />
              </Field>
            )}
            {refusal !== null && (
              <div role="alert" data-cs-wf-import-saved-error="">
                <p className={styles.problem}>
                  {strings.importSaved.failedLead}: {refusal}
                </p>
              </div>
            )}
          </>
        )}
      </fieldset>
    </Modal>
  );
}
