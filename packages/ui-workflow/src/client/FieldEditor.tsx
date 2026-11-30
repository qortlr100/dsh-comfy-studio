// One exposed field in the editor: its label, its default value in an input that fits the type,
// the range of a number, the choices of a select, the multiline flag of a text, and the buttons
// that move it or take it out. The id, the node and the input are shown but never changed: they
// bind the field to the graph.

import {
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconCloseOutlineRegular,
  Input,
  Switch,
} from "@deepseek-ai/dsh-client-ui-primitives";
import type { WorkflowParam } from "@cs/comfy/workflow";
import { Field, IconButton, NumberField, Select, TagInput, TextArea } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import styles from "./FieldEditor.module.css";
import { MAX_SEED, fieldProblem, withMultiline, withNumber, withOptions } from "./model.ts";
import type { NumberKey } from "./model.ts";
import { strings } from "./strings.ts";

/** The three numbers of a ranged field, in the order they are drawn. */
const RANGE_KEYS: readonly NumberKey[] = ["min", "max", "step"];
const RANGE_LABELS: Record<NumberKey, string> = {
  min: strings.fields.minLabel,
  max: strings.fields.maxLabel,
  step: strings.fields.stepLabel,
};

export interface FieldEditorProps {
  field: WorkflowParam;
  first: boolean;
  last: boolean;
  onChange: (field: WorkflowParam) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}

/**
 * @param field - a field.
 * @returns the input for the field's default value.
 */
function DefaultInput({
  field,
  onChange,
}: {
  field: WorkflowParam;
  onChange: (field: WorkflowParam) => void;
}) {
  const label = strings.fields.defaultLabel;
  const value = field.default;
  switch (field.type) {
    case "text":
      return field.multiline === true ? (
        <TextArea
          rows={3}
          autoGrow
          aria-label={label}
          value={String(value)}
          data-cs-wf-field-default=""
          onChange={(event) => {
            onChange({ ...field, default: event.currentTarget.value });
          }}
        />
      ) : (
        <Input
          type="text"
          autoComplete="off"
          aria-label={label}
          value={String(value)}
          data-cs-wf-field-default=""
          onChange={(event) => {
            onChange({ ...field, default: event.currentTarget.value });
          }}
        />
      );
    case "integer":
    case "number":
    case "seed":
      return (
        <NumberField
          aria-label={label}
          value={typeof value === "number" ? value : 0}
          integer={field.type !== "number"}
          {...(field.type === "seed" ? { min: 0, max: MAX_SEED } : {})}
          {...(field.type !== "seed" && field.min !== undefined ? { min: field.min } : {})}
          {...(field.type !== "seed" && field.max !== undefined ? { max: field.max } : {})}
          {...(field.step !== undefined ? { step: field.step } : {})}
          data-cs-wf-field-default=""
          onChange={(next) => {
            if (next !== null) onChange({ ...field, default: next });
          }}
        />
      );
    case "boolean":
      return (
        <span data-cs-wf-field-default="">
          <Switch
            checked={value === true}
            label={label}
            onChange={(next) => {
              onChange({ ...field, default: next });
            }}
          />
        </span>
      );
    case "select": {
      const current = String(value);
      const options: SelectOption[] = (field.options ?? []).map((option) => ({
        value: option,
        label: option,
      }));
      if (options.length === 0) {
        return (
          <Input
            type="text"
            autoComplete="off"
            aria-label={label}
            value={current}
            data-cs-wf-field-default=""
            onChange={(event) => {
              onChange({ ...field, default: event.currentTarget.value });
            }}
          />
        );
      }
      if (!options.some((option) => option.value === current)) {
        options.unshift({ value: current, label: current });
      }
      return (
        <Select
          fullWidth
          value={current}
          options={options}
          aria-label={label}
          data-cs-wf-field-default=""
          onChange={(next) => {
            onChange({ ...field, default: next });
          }}
        />
      );
    }
    default:
      return (
        <p className={styles.muted} data-cs-wf-field-default="">
          {strings.fields.mediaDefault(String(value))}
        </p>
      );
  }
}

/**
 * Draw one field of the editor.
 * @param props - the field and the callbacks.
 * @returns the field's block.
 */
export function FieldEditor({ field, first, last, onChange, onMove, onRemove }: FieldEditorProps) {
  const problem = fieldProblem(field);
  const ranged = field.type === "integer" || field.type === "number";
  return (
    <li className={styles.root} data-cs-wf-field={field.id} data-cs-wf-field-type={field.type}>
      <div className={styles.head}>
        <span className={styles.type}>{strings.fields.typeNames[field.type]}</span>
        <span className={styles.id}>{field.id}</span>
        <span className={styles.buttons}>
          <IconButton
            size="sm"
            icon={<IconChevronUpOutlineRegular size={16} />}
            label={strings.fields.moveUp}
            disabled={first}
            data-cs-wf-field-up=""
            onClick={() => {
              onMove(-1);
            }}
          />
          <IconButton
            size="sm"
            icon={<IconChevronDownOutlineRegular size={16} />}
            label={strings.fields.moveDown}
            disabled={last}
            data-cs-wf-field-down=""
            onClick={() => {
              onMove(1);
            }}
          />
          <IconButton
            size="sm"
            icon={<IconCloseOutlineRegular size={16} />}
            label={strings.fields.remove}
            data-cs-wf-field-remove=""
            onClick={onRemove}
          />
        </span>
      </div>
      <Field label={strings.fields.labelLabel}>
        <Input
          type="text"
          autoComplete="off"
          value={field.label}
          data-cs-wf-field-label=""
          onChange={(event) => {
            onChange({ ...field, label: event.currentTarget.value });
          }}
        />
      </Field>
      <Field label={strings.fields.defaultLabel}>
        <DefaultInput field={field} onChange={onChange} />
      </Field>
      {field.type === "text" && (
        <div className={styles.switchRow} data-cs-wf-field-multiline="">
          <span>{strings.fields.multiline}</span>
          <Switch
            checked={field.multiline === true}
            label={strings.fields.multiline}
            onChange={(next) => {
              onChange(withMultiline(field, next));
            }}
          />
        </div>
      )}
      {ranged && (
        <div className={styles.range}>
          {RANGE_KEYS.map((key) => (
            <Field key={key} label={RANGE_LABELS[key]}>
              <NumberField
                allowEmpty
                aria-label={RANGE_LABELS[key]}
                value={field[key] ?? null}
                step={key === "step" ? (field.step ?? 1) : 1}
                {...(key === "step" ? { min: 0 } : {})}
                data-cs-wf-field-range={key}
                onChange={(next) => {
                  onChange(withNumber(field, key, key === "step" && next === 0 ? null : next));
                }}
              />
            </Field>
          ))}
        </div>
      )}
      {field.type === "select" && (
        <Field
          label={strings.fields.optionsLabel}
          {...(field.options === undefined ? { hint: strings.fields.optionsGone } : {})}
        >
          <TagInput
            value={field.options ?? []}
            placeholder={strings.fields.optionsPlaceholder}
            aria-label={strings.fields.optionsLabel}
            data-cs-wf-field-options=""
            onChange={(next) => {
              onChange(withOptions(field, next));
            }}
          />
        </Field>
      )}
      {problem !== null && (
        <p className={styles.error} role="alert" data-cs-wf-field-problem="">
          {problem}
        </p>
      )}
    </li>
  );
}
