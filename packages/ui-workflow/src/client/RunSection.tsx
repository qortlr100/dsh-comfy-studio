// The run section: a form built from the workflow's saved fields, the count, the batch's name and
// the place to run on. "실행" asks the server what would refuse the call, shows that under the
// button, and otherwise starts the batch (a background operation: the answer is a pending record).

import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field, MediaPickerDialog, NumberField, Select, Spinner } from "@cs/ui-kit";
import type { MediaPickerItem, SelectOption } from "@cs/ui-kit";
import { useState } from "react";
import type {
  AssetView,
  FormState,
  RunRequest,
  TargetChoice,
  WorkflowActions,
  WorkflowEntry,
} from "./contract.ts";
import {
  COUNT_MAX,
  EMPTY_FORM,
  LABEL_MAX,
  buildRun,
  effectiveTarget,
  isMedia,
  unusablePicks,
} from "./model.ts";
import { ReadinessLine } from "./ReadinessLine.tsx";
import { RunField } from "./RunField.tsx";
import styles from "./Sections.module.css";
import { strings } from "./strings.ts";

export interface RunSectionProps {
  entry: WorkflowEntry;
  /** The form, already cleaned against the workflow's saved fields. */
  form: FormState;
  onForm: (update: (form: FormState) => FormState) => void;
  choices: readonly TargetChoice[];
  /** The catalog has not been read yet: that is not the same as having no place. */
  loadingCatalog: boolean;
  views: ReadonlyMap<string, AssetView>;
  /** The assets of one kind the user can pick. */
  itemsFor: (kind: "image" | "audio" | "video") => MediaPickerItem[];
  /** A run of this workflow is out. */
  running: boolean;
  onRun: (request: RunRequest) => void;
  /** The read of the readiness line and opening a started batch. */
  actions: Pick<WorkflowActions, "readiness" | "declareFamily" | "openBatch">;
}

/**
 * Draw the run section.
 * @param props - the workflow, its form and the callbacks.
 * @returns the section.
 */
export function RunSection({
  entry,
  form,
  onForm,
  choices,
  loadingCatalog,
  views,
  itemsFor,
  running,
  onRun,
  actions,
}: RunSectionProps) {
  /** The media field whose picker is open. */
  const [picking, setPicking] = useState<string | null>(null);
  const target = effectiveTarget(entry, form, choices);
  const pickingField = entry.fields.find((field) => field.id === picking);
  const noPlace = !loadingCatalog && choices.length === 0;
  const unusable = unusablePicks(entry, form, views);
  // The server counts the batch's name in UTF-16 units.
  const labelLength = form.label.trim().length;

  const targetOptions: SelectOption[] = choices.map((choice) => ({
    value: choice.value,
    label: choice.label,
    ...(choice.problem !== null
      ? { description: strings.run.targetUnreachable(choice.problem) }
      : choice.kind === ""
        ? {}
        : { description: choice.kind }),
  }));

  const run = (): void => {
    if (target === null || running || unusable.length > 0) return;
    onRun(buildRun(entry, form, target.key, views));
  };

  return (
    <div className={styles.section} data-cs-wf-run="">
      {noPlace && (
        <p className={styles.notice} role="status" data-cs-wf-no-target="">
          {strings.run.noTargetNotice}
        </p>
      )}
      {loadingCatalog && <Spinner size={16} label={strings.run.catalogLoading} />}
      {!noPlace && !loadingCatalog && (
        <Field label={strings.run.targetLabel}>
          <Select
            fullWidth
            value={target?.value ?? null}
            options={targetOptions}
            placeholder={strings.run.targetPlaceholder}
            aria-label={strings.run.targetLabel}
            data-cs-wf-run-target=""
            onChange={(value) => {
              onForm((current) => ({ ...current, target: value }));
            }}
          />
          {target?.problem != null && (
            <p className={styles.error} data-cs-wf-run-target-problem="">
              {strings.run.targetUnreachable(target.problem)}
            </p>
          )}
        </Field>
      )}

      {!noPlace && !loadingCatalog && (
        <ReadinessLine
          workflow={entry.id}
          version={entry.updatedAt}
          target={target?.key ?? null}
          actions={actions}
        />
      )}

      {entry.fields.length === 0 ? (
        <p className={styles.muted}>{strings.run.noFields}</p>
      ) : (
        entry.fields.map((field) => (
          <RunField
            key={field.id}
            field={field}
            form={form}
            views={views}
            onValue={(value) => {
              onForm((current) => ({
                ...current,
                values: { ...current.values, [field.id]: value },
              }));
            }}
            onRandom={() => {
              onForm((current) => ({
                ...current,
                values: Object.fromEntries(
                  Object.entries(current.values).filter(([id]) => id !== field.id),
                ),
              }));
            }}
            onPick={() => {
              setPicking(field.id);
            }}
            onClearMedia={() => {
              onForm((current) => ({
                ...current,
                media: Object.fromEntries(
                  Object.entries(current.media).filter(([id]) => id !== field.id),
                ),
              }));
            }}
          />
        ))
      )}

      <Field label={strings.run.countLabel} hint={strings.run.countHint}>
        <NumberField
          value={form.count}
          integer
          min={1}
          max={COUNT_MAX}
          aria-label={strings.run.countLabel}
          data-cs-wf-run-count=""
          onChange={(next) => {
            if (next !== null) onForm((current) => ({ ...current, count: next }));
          }}
        />
      </Field>
      <Field
        label={strings.run.labelLabel}
        hint={`${strings.run.labelHint} (${String(labelLength)}/${String(LABEL_MAX)})`}
      >
        <Input
          type="text"
          autoComplete="off"
          placeholder={strings.run.labelPlaceholder}
          value={form.label}
          data-cs-wf-run-label=""
          onChange={(event) => {
            const value = event.currentTarget.value;
            onForm((current) => ({ ...current, label: value }));
          }}
        />
      </Field>

      {unusable.length > 0 && (
        <ul className={styles.problems} role="alert" data-cs-wf-run-unusable="">
          {unusable.map((field) => (
            <li key={field.id}>{strings.run.mediaUnusable(field.label)}</li>
          ))}
        </ul>
      )}
      {form.problems.length > 0 && (
        <ul className={styles.problems} role="alert" data-cs-wf-run-problems="">
          <li>{strings.run.problemsTitle}</li>
          {form.problems.map((problem) => (
            <li key={problem} data-cs-wf-run-problem="">
              {problem}
            </li>
          ))}
        </ul>
      )}
      {form.started !== null && (
        <div className={styles.startedRow}>
          <p className={styles.notice} role="status" data-cs-wf-run-started={form.started.record}>
            {strings.run.started(form.started.name)}
          </p>
          <Button
            size="sm"
            variant="outline"
            data-cs-wf-open-batch=""
            onClick={() => {
              if (form.started !== null) actions.openBatch(form.started.record);
            }}
          >
            {strings.run.openBatch}
          </Button>
        </div>
      )}

      <div className={styles.bar}>
        <Button
          variant="outline"
          size="sm"
          data-cs-wf-run-reset=""
          onClick={() => {
            onForm((current) => ({ ...EMPTY_FORM, target: current.target }));
          }}
        >
          {strings.run.reset}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={noPlace || loadingCatalog || target === null || running || unusable.length > 0}
          data-cs-wf-run-submit=""
          onClick={run}
        >
          {running ? strings.run.running : strings.run.run}
        </Button>
      </div>

      {pickingField !== undefined && isMedia(pickingField.type) && (
        <MediaPickerDialog
          open
          title={strings.run.pickTitle(strings.run.kindNames[pickingField.type])}
          items={itemsFor(pickingField.type)}
          onPick={(ids) => {
            setPicking(null);
            const [asset] = ids;
            if (asset === undefined) return;
            onForm((current) => ({
              ...current,
              media: { ...current.media, [pickingField.id]: asset },
            }));
          }}
          onClose={() => {
            setPicking(null);
          }}
        />
      )}
    </div>
  );
}
