// Dialog for choosing a workflow and compatible media input field to pre-fill with an asset.

import { Button, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field, Select } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import { useState } from "react";
import type { WorkflowMediaChoice } from "./contract.ts";
import styles from "./SendDialogs.module.css";
import { strings } from "./strings.ts";

export interface UseInWorkflowDialogProps {
  choices: readonly WorkflowMediaChoice[];
  onSubmit: (workflowId: string, fieldId: string) => void;
  onClose: () => void;
}

/**
 * Draw the workflow & media field picker dialog; mount only while open.
 */
export function UseInWorkflowDialog({ choices, onSubmit, onClose }: UseInWorkflowDialogProps) {
  const [workflowId, setWorkflowId] = useState<string>(choices[0]?.id ?? "");
  const chosenWorkflow = choices.find((choice) => choice.id === workflowId) ?? choices[0];
  const [fieldId, setFieldId] = useState<string>(chosenWorkflow?.fields[0]?.id ?? "");
  const effectiveField =
    chosenWorkflow?.fields.find((field) => field.id === fieldId) ?? chosenWorkflow?.fields[0];

  const workflowOptions: SelectOption[] = choices.map((choice) => ({
    value: choice.id,
    label: choice.name,
  }));
  const fieldOptions: SelectOption[] =
    chosenWorkflow?.fields.map((field) => ({ value: field.id, label: field.label })) ?? [];

  const submit = (): void => {
    if (chosenWorkflow === undefined || effectiveField === undefined) return;
    onSubmit(chosenWorkflow.id, effectiveField.id);
    onClose();
  };

  const footer = (
    <div className={styles.footer}>
      <Button variant="outline" size="sm" onClick={onClose}>
        {strings.workflowDialog.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={chosenWorkflow === undefined || effectiveField === undefined}
        data-cs-gallery-wf-submit=""
        onClick={submit}
      >
        {strings.workflowDialog.submit}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title={strings.workflowDialog.title}
      closeLabel={strings.workflowDialog.close}
      footer={footer}
    >
      <div className={styles.body} data-cs-gallery-wf-dialog="">
        {choices.length === 0 ? (
          <p className={styles.empty}>{strings.workflowDialog.empty}</p>
        ) : (
          <>
            <Field label={strings.workflowDialog.workflow}>
              <Select
                fullWidth
                value={chosenWorkflow?.id ?? null}
                options={workflowOptions}
                aria-label={strings.workflowDialog.workflow}
                data-cs-gallery-wf-select=""
                onChange={(nextWorkflowId) => {
                  setWorkflowId(nextWorkflowId);
                  const next = choices.find((choice) => choice.id === nextWorkflowId);
                  setFieldId(next?.fields[0]?.id ?? "");
                }}
              />
            </Field>
            <Field label={strings.workflowDialog.field}>
              <Select
                fullWidth
                value={effectiveField?.id ?? null}
                options={fieldOptions}
                aria-label={strings.workflowDialog.field}
                data-cs-gallery-wf-field=""
                onChange={setFieldId}
              />
            </Field>
          </>
        )}
      </div>
    </Modal>
  );
}
