// The exposed-fields section: the fields as an editable list. The whole list is saved at once
// (`workflow.update` takes the whole list); "되돌리기" drops the draft. "필드 더하기" opens the
// picker of the workflow's other inputs (`CandidateDialog`); a pick joins the draft list and is
// saved with the rest. Test handles: `data-cs-wf-fields-add` (the button), `-fields-note`.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { EmptyState } from "@cs/ui-kit";
import { useState } from "react";
import { CandidateDialog } from "./CandidateDialog.tsx";
import type { Draft, WorkflowActions, WorkflowEntry } from "./contract.ts";
import { FieldEditor } from "./FieldEditor.tsx";
import styles from "./Sections.module.css";
import { addCandidate } from "./lookups.ts";
import { listProblem, moveField, removeField, replaceField } from "./model.ts";
import type { DraftEdit } from "./model.ts";
import { strings } from "./strings.ts";

export interface FieldsSectionProps {
  entry: WorkflowEntry;
  draft: Draft | null;
  /** A save is out: the save button waits, the fields stay editable. */
  busy: boolean;
  actions: Pick<WorkflowActions, "candidates">;
  onEdit: (edit: DraftEdit) => void;
  onRevert: () => void;
  onSave: () => void;
}

/**
 * Draw the exposed-fields section.
 * @param props - the workflow, its draft and the callbacks.
 * @returns the section.
 */
export function FieldsSection({
  entry,
  draft,
  busy,
  actions,
  onEdit,
  onRevert,
  onSave,
}: FieldsSectionProps) {
  const [adding, setAdding] = useState(false);
  const fields = draft?.fields ?? entry.fields;
  const dirty = draft?.fields != null;
  const problem = dirty ? listProblem(fields) : null;
  const canSave = dirty && problem === null && !busy;

  return (
    <div className={styles.section} data-cs-wf-fields="">
      <p className={styles.muted}>{strings.fields.intro}</p>
      {fields.length === 0 ? (
        <EmptyState variant="inline" title={strings.fields.empty} />
      ) : (
        <ul className={styles.list} data-cs-wf-field-list="">
          {fields.map((field, index) => (
            <FieldEditor
              key={field.id}
              field={field}
              first={index === 0}
              last={index === fields.length - 1}
              onChange={(next) => {
                onEdit({ fields: replaceField(fields, field.id, () => next) });
              }}
              onMove={(by) => {
                onEdit({ fields: moveField(fields, field.id, by) });
              }}
              onRemove={() => {
                onEdit({ fields: removeField(fields, field.id) });
              }}
            />
          ))}
        </ul>
      )}
      {problem !== null && (
        <p className={styles.error} role="alert" data-cs-wf-fields-problem="">
          {problem}
        </p>
      )}
      <div className={styles.bar}>
        <span className={styles.muted} data-cs-wf-fields-note="">
          {strings.fields.addNote}
        </span>
        <div className={styles.buttons}>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            data-cs-wf-fields-add=""
            onClick={() => {
              setAdding(true);
            }}
          >
            {strings.fields.add}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!dirty}
            data-cs-wf-fields-revert=""
            onClick={onRevert}
          >
            {strings.fields.revert}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!canSave}
            data-cs-wf-fields-save=""
            onClick={onSave}
          >
            {strings.fields.save}
          </Button>
        </div>
      </div>
      {adding && (
        <CandidateDialog
          workflow={entry.id}
          fields={fields}
          actions={actions}
          onPick={(candidate) => {
            onEdit({ fields: addCandidate(fields, candidate) });
          }}
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
    </div>
  );
}
