// The information section: the name and the description (an editor that stays open, saved with
// one button), the default place to run on (saved at once), the facts and the delete button.

import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { ConfirmDialog, Field, Select, TextArea, formatDateTime } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import { useState } from "react";
import type { Draft, TargetChoice, TargetKey, WorkflowActions, WorkflowEntry } from "./contract.ts";
import styles from "./Sections.module.css";
import { descriptionError, infoChange, nameError, targetLabel, targetValue } from "./model.ts";
import type { DraftEdit } from "./model.ts";
import { strings } from "./strings.ts";

/** The `Select` value of "no default place". */
const NONE = "none";

export interface InfoSectionProps {
  entry: WorkflowEntry;
  draft: Draft | null;
  /** A save is out: the buttons wait, the fields stay editable. */
  busy: boolean;
  choices: readonly TargetChoice[];
  /** The catalog has not been read yet. */
  loadingCatalog: boolean;
  onEdit: (edit: DraftEdit) => void;
  onRevert: () => void;
  onSave: () => void;
  /** Choose the default place; null clears it. */
  onTarget: (target: TargetKey | null) => void;
  actions: Pick<WorkflowActions, "remove">;
  onDeleted: () => void;
}

/**
 * Draw the information section.
 * @param props - the workflow, its draft and the callbacks.
 * @returns the section.
 */
export function InfoSection({
  entry,
  draft,
  busy,
  choices,
  loadingCatalog,
  onEdit,
  onRevert,
  onSave,
  onTarget,
  actions,
  onDeleted,
}: InfoSectionProps) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const name = draft?.name ?? entry.name;
  const description = draft?.description ?? entry.description;
  const nameProblem = nameError(name);
  const descriptionProblem = descriptionError(description);
  const dirty = Object.keys(infoChange(draft, entry)).length > 0;
  const canSave = dirty && nameProblem === null && descriptionProblem === null && !busy;

  const targetOptions: SelectOption[] = [
    { value: NONE, label: strings.info.targetNone },
    ...choices.map((choice) => ({
      value: choice.value,
      label: choice.label,
      ...(choice.kind === "" ? {} : { description: choice.kind }),
    })),
  ];
  const current = entry.target === null ? NONE : targetValue(entry.target);
  if (entry.target !== null && !choices.some((choice) => choice.value === current)) {
    // The entry is gone from the catalog: still show what the workflow holds.
    targetOptions.push({ value: current, label: targetLabel(choices, entry.target) });
  }

  const confirmDelete = (): void => {
    setDeleting(true);
    const run = async (): Promise<void> => {
      const done = await actions.remove(entry);
      setDeleting(false);
      setConfirming(false);
      if (done) onDeleted();
    };
    void run();
  };

  return (
    <div className={styles.section} data-cs-wf-info="">
      <Field label={strings.info.nameLabel} error={nameProblem}>
        <Input
          type="text"
          autoComplete="off"
          value={name}
          data-cs-wf-name=""
          onChange={(event) => {
            onEdit({ name: event.currentTarget.value });
          }}
        />
      </Field>
      <Field label={strings.info.descriptionLabel} error={descriptionProblem}>
        <TextArea
          rows={3}
          autoGrow
          invalid={descriptionProblem !== null}
          value={description}
          data-cs-wf-description=""
          onChange={(event) => {
            onEdit({ description: event.currentTarget.value });
          }}
        />
      </Field>
      <div className={styles.bar}>
        <div className={styles.buttons}>
          <Button
            variant="outline"
            size="sm"
            disabled={!dirty}
            data-cs-wf-info-revert=""
            onClick={onRevert}
          >
            {strings.info.revert}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!canSave}
            data-cs-wf-info-save=""
            onClick={onSave}
          >
            {strings.info.save}
          </Button>
        </div>
      </div>

      <Field
        label={strings.info.targetLabel}
        hint={
          loadingCatalog
            ? strings.run.catalogLoading
            : choices.length === 0
              ? strings.info.noTargets
              : strings.info.targetHint
        }
      >
        <Select
          fullWidth
          value={current}
          options={targetOptions}
          disabled={busy}
          aria-label={strings.info.targetLabel}
          data-cs-wf-target=""
          onChange={(value) => {
            if (value === current) return;
            onTarget(
              value === NONE
                ? null
                : (choices.find((choice) => choice.value === value)?.key ?? null),
            );
          }}
        />
      </Field>

      <dl className={styles.facts} aria-label={strings.info.facts}>
        <dt>{strings.info.factNodes}</dt>
        <dd data-cs-wf-fact-nodes="">{entry.nodes.toLocaleString("ko-KR")}</dd>
        <dt>{strings.info.factFields}</dt>
        <dd data-cs-wf-fact-fields="">{entry.fields.length.toLocaleString("ko-KR")}</dd>
        {entry.parentName !== null && (
          <>
            <dt>{strings.info.factParent}</dt>
            <dd>{entry.parentName}</dd>
          </>
        )}
        <dt>{strings.info.factCreated}</dt>
        <dd>{formatDateTime(entry.createdAt)}</dd>
        <dt>{strings.info.factUpdated}</dt>
        <dd>{formatDateTime(entry.updatedAt)}</dd>
      </dl>

      <div className={styles.bar}>
        <Button
          variant="outline"
          size="sm"
          data-cs-wf-delete=""
          onClick={() => {
            setConfirming(true);
          }}
        >
          {strings.info.delete}
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        danger
        busy={deleting}
        title={strings.info.deleteTitle(entry.name)}
        description={strings.info.deleteDescription}
        confirmLabel={strings.info.deleteConfirm}
        onConfirm={confirmDelete}
        onCancel={() => {
          setConfirming(false);
        }}
      />
    </div>
  );
}
