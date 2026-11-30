// The dialog that makes a template from a run a ComfyUI server remembers: the place (no choice when
// there is one), the runs it lists (an imported one is marked with its template's name and stays
// pickable), an optional name, and "가져오기", which runs `workflow.import_run` as the user.
// A place that keeps no run history, or one that could not be read, says so in words; so does a
// host that has no such route. Test handles: `data-cs-wf-import-run-dialog` (the body),
// `-import-run-target` (the place select, shown when there are several), `-import-run-no-target`,
// `-import-run-loading`, `-import-run-message` (an explanation, with `data-cs-wf-import-run-kind="unsupported|failed|unavailable"`),
// `-import-run-empty`, `-import-run-list`, `-import-run-item="<run>"` (with `aria-pressed` and
// `data-cs-wf-import-run-imported="<name>"` when the run was imported), `-import-run-name`,
// `-import-run-submit`, `-import-run-cancel`.

import { Button, Input, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { EmptyState, Field, Select, Spinner, formatDateTime, formatRelativeTime } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import { useEffect, useMemo, useState } from "react";
import type { LookupResult, TargetChoice, WorkflowActions, WorkflowEntry } from "./contract.ts";
import styles from "./ImportRunDialog.module.css";
import {
  classesLine,
  createLatest,
  hasRun,
  importNameError,
  importRunParams,
  runRows,
} from "./lookups.ts";
import { strings } from "./strings.ts";
import type { ServerRunsAnswer } from "@cs/workflow/lookup-wire";

export interface ImportRunDialogProps {
  /** The places of the catalog. */
  choices: readonly TargetChoice[];
  /** The catalog has not been read yet. */
  loadingCatalog: boolean;
  /** The project's workflows, to name the template an imported run became. */
  workflows: readonly WorkflowEntry[];
  actions: Pick<WorkflowActions, "serverRuns" | "importRun">;
  /** Called with the new workflow's id once it is made. */
  onImported: (id: string) => void;
  onClose: () => void;
}

/** What the run list shows for one place. */
interface Settled {
  /** The place's `TargetChoice.value` the read was for. */
  readonly place: string;
  readonly result: LookupResult<ServerRunsAnswer>;
}

/**
 * The explanation shown instead of a list.
 * @param props - what kind of explanation it is, its sentence and the server's own words (may be empty).
 * @returns the explanation.
 */
function Explanation({
  kind,
  text,
  detail,
}: {
  kind: "unsupported" | "failed" | "unavailable";
  text: string;
  detail: string;
}) {
  return (
    <div role="status" data-cs-wf-import-run-message="" data-cs-wf-import-run-kind={kind}>
      <p className={styles.hint}>{text}</p>
      {detail !== "" && <p className={styles.detail}>{detail}</p>}
    </div>
  );
}

/**
 * Draw the dialog. Mount it while it is open: it reads the runs of the place when it has one.
 * @param props - the places, the workflows and the callbacks.
 * @returns the dialog.
 */
export function ImportRunDialog({
  choices,
  loadingCatalog,
  workflows,
  actions,
  onImported,
  onClose,
}: ImportRunDialogProps) {
  const [chosen, setChosen] = useState<string | null>(null);
  // With one place there is nothing to choose.
  const place = choices.length === 1 ? (choices[0]?.value ?? null) : chosen;
  const choice = choices.find((entry) => entry.value === place) ?? null;
  const [settled, setSettled] = useState<Settled | null>(null);
  const [run, setRun] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [latest] = useState(createLatest);
  // Primitives, so that a catalog that is read again does not read the runs again.
  const provider = choice?.key.provider ?? null;
  const target = choice?.key.target ?? null;

  useEffect(() => {
    if (place === null || provider === null || target === null) return undefined;
    const ticket = latest.begin();
    const read = async (): Promise<void> => {
      const result = await actions.serverRuns({ provider, target });
      // A later read (another place) owns the list now.
      if (latest.current(ticket)) setSettled({ place, result });
    };
    void read();
    return () => {
      latest.begin();
    };
  }, [actions, place, provider, target, latest]);

  const current = settled !== null && settled.place === place ? settled.result : null;
  const answer = current !== null && current.ok ? current.value : null;
  const runs = answer !== null && answer.supported && answer.ok ? answer.runs : null;
  const rows = useMemo(() => (runs === null ? [] : runRows(runs, workflows)), [runs, workflows]);
  const picked = runs !== null && hasRun(runs, run) ? run : null;
  const nameProblem = importNameError(name);
  const ready = choice !== null && picked !== null && nameProblem === null && !busy;

  const submit = (): void => {
    if (!ready) return;
    setBusy(true);
    const go = async (): Promise<void> => {
      const id = await actions.importRun(importRunParams(choice.key, picked, name));
      setBusy(false);
      if (id === null) return;
      onImported(id);
      onClose();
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

  const footer = (
    <div className={styles.footer}>
      <Button variant="outline" size="sm" data-cs-wf-import-run-cancel="" onClick={onClose}>
        {strings.importRun.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={!ready}
        data-cs-wf-import-run-submit=""
        onClick={submit}
      >
        {busy ? <Spinner size={14} label={strings.importRun.working} /> : null}
        {strings.importRun.submit}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title={strings.importRun.title}
      closeLabel={strings.importRun.close}
      footer={footer}
    >
      {/* Locked while the request is out: the dialog closes when it answers. */}
      <fieldset className={styles.body} disabled={busy} data-cs-wf-import-run-dialog="">
        {loadingCatalog ? (
          <Spinner size={16} label={strings.run.catalogLoading} />
        ) : choices.length === 0 ? (
          <p className={styles.hint} data-cs-wf-import-run-no-target="">
            {strings.importRun.noTarget}
          </p>
        ) : (
          choices.length > 1 && (
            <Field label={strings.importRun.target}>
              <Select
                fullWidth
                value={place}
                options={options}
                placeholder={strings.importRun.targetPlaceholder}
                aria-label={strings.importRun.target}
                data-cs-wf-import-run-target=""
                onChange={(value) => {
                  setChosen(value);
                  setRun(null);
                }}
              />
            </Field>
          )
        )}

        {choice !== null && current === null && (
          <div data-cs-wf-import-run-loading="">
            <Spinner size={16} label={strings.importRun.loading} />
          </div>
        )}
        {current !== null && !current.ok && (
          <Explanation
            kind={current.message === null ? "unavailable" : "failed"}
            text={
              current.message === null
                ? strings.importRun.unavailable
                : strings.importRun.unreadable
            }
            detail={current.message ?? ""}
          />
        )}
        {answer !== null && !answer.supported && (
          <Explanation
            kind="unsupported"
            text={strings.importRun.unsupported}
            detail={answer.message}
          />
        )}
        {answer !== null && answer.supported && !answer.ok && (
          <Explanation kind="failed" text={strings.importRun.unreadable} detail={answer.message} />
        )}
        {runs !== null && runs.length === 0 && (
          <div data-cs-wf-import-run-empty="">
            <EmptyState variant="inline" title={strings.importRun.empty} />
          </div>
        )}
        {runs !== null && runs.length > 0 && (
          <div className={styles.runs}>
            <span className={styles.label}>{strings.importRun.runs}</span>
            <ul
              className={styles.list}
              aria-label={strings.importRun.runsLabel}
              data-cs-wf-import-run-list=""
            >
              {rows.map(({ run: item, importedName }) => (
                <li key={item.run} className={styles.item}>
                  <button
                    type="button"
                    className={styles.row}
                    aria-pressed={item.run === picked}
                    data-cs-wf-import-run-item={item.run}
                    data-cs-wf-import-run-imported={
                      item.imported === null ? undefined : (importedName ?? "")
                    }
                    onClick={() => {
                      setRun(item.run);
                    }}
                  >
                    <span className={styles.when}>
                      {item.queued_at === null
                        ? strings.importRun.unknownTime
                        : `${formatDateTime(item.queued_at)} (${formatRelativeTime(item.queued_at)})`}
                    </span>
                    <span className={styles.meta}>
                      {strings.importRun.nodes(item.nodes)}
                      {item.classes.length > 0 ? ` · ${classesLine(item)}` : ""}
                    </span>
                    {item.imported !== null && (
                      <span className={styles.mark}>
                        {importedName === null
                          ? strings.importRun.importedGone
                          : strings.importRun.imported(importedName)}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {runs !== null && runs.length > 0 && picked === null && (
          <p className={styles.hint}>{strings.importRun.pickFirst}</p>
        )}

        <Field
          label={strings.importRun.name}
          hint={strings.importRun.nameHint}
          {...(nameProblem === null ? {} : { error: nameProblem })}
        >
          <Input
            type="text"
            autoComplete="off"
            placeholder={strings.importRun.namePlaceholder}
            value={name}
            data-cs-wf-import-run-name=""
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
          />
        </Field>
      </fieldset>
    </Modal>
  );
}
