// One field of the run form: the input that fits its type. A value the user sets is handed up;
// a field the user leaves alone keeps its default and is not sent.

import { Button, Input, Switch } from "@deepseek-ai/dsh-client-ui-primitives";
import type { WorkflowParam } from "@cs/comfy/workflow";
import { Field, MediaThumb, NumberField, Select, Slider, TextArea } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import type { AssetView, FormState } from "./contract.ts";
import { MAX_SEED, isMedia, shownValue } from "./model.ts";
import styles from "./RunField.module.css";
import { strings } from "./strings.ts";

export interface RunFieldProps {
  field: WorkflowParam;
  form: FormState;
  views: ReadonlyMap<string, AssetView>;
  /** The user set a value. */
  onValue: (value: string | number | boolean) => void;
  /** The seed goes back to random (no value is sent). */
  onRandom: () => void;
  /** Open the asset picker for this field. */
  onPick: () => void;
  onClearMedia: () => void;
}

/**
 * @param field - a number field.
 * @returns the step of its slider: the field's own, a whole number for an integer, else a hundredth of its range.
 */
function sliderStep(field: WorkflowParam): number {
  if (field.step !== undefined) return field.step;
  if (field.type !== "number") return 1;
  const span = (field.max ?? 1) - (field.min ?? 0);
  return span > 0 ? span / 100 : 0.01;
}

/**
 * Draw the input of one field.
 * @param props - the field, the form and the callbacks.
 * @returns the labelled input.
 */
export function RunField({
  field,
  form,
  views,
  onValue,
  onRandom,
  onPick,
  onClearMedia,
}: RunFieldProps) {
  const handle = field.id;

  if (isMedia(field.type)) {
    const id = form.media[field.id];
    const picked = id === undefined ? undefined : views.get(id);
    const usable = picked !== undefined && picked.kind === field.type;
    return (
      <Field label={field.label} hint={usable ? undefined : strings.run.mediaNone}>
        <div className={styles.media} data-cs-wf-run-field={handle}>
          {usable && (
            <div className={styles.thumb} data-cs-wf-run-media={picked.id}>
              <MediaThumb
                kind={picked.kind}
                src={picked.thumbUrl}
                alt={picked.name}
                durationSec={picked.durationSec}
                fit="contain"
              />
            </div>
          )}
          <div className={styles.mediaText}>
            {usable ? (
              <span className={styles.mediaName}>{picked.name}</span>
            ) : id === undefined ? null : (
              <span className={styles.error}>{strings.run.mediaGone}</span>
            )}
            <span className={styles.buttons}>
              <Button variant="outline" size="sm" data-cs-wf-run-pick={handle} onClick={onPick}>
                {usable ? strings.run.changeMedia : strings.run.pickMedia}
              </Button>
              {id !== undefined && (
                <Button
                  variant="outline"
                  size="sm"
                  data-cs-wf-run-clear={handle}
                  onClick={onClearMedia}
                >
                  {strings.run.clearMedia}
                </Button>
              )}
            </span>
          </div>
        </div>
      </Field>
    );
  }

  const value = shownValue(field, form);

  switch (field.type) {
    case "text":
      return (
        <Field label={field.label}>
          {field.multiline === true ? (
            <TextArea
              rows={3}
              autoGrow
              value={String(value)}
              data-cs-wf-run-field={handle}
              onChange={(event) => {
                onValue(event.currentTarget.value);
              }}
            />
          ) : (
            <Input
              type="text"
              autoComplete="off"
              value={String(value)}
              data-cs-wf-run-field={handle}
              onChange={(event) => {
                onValue(event.currentTarget.value);
              }}
            />
          )}
        </Field>
      );
    case "integer":
    case "number": {
      const number = typeof value === "number" ? value : 0;
      const ranged = field.min !== undefined && field.max !== undefined;
      return (
        <Field label={field.label}>
          <div className={styles.number} data-cs-wf-run-field={handle}>
            {ranged && (
              <Slider
                value={number}
                min={field.min ?? 0}
                max={field.max ?? 0}
                step={sliderStep(field)}
                aria-label={field.label}
                data-cs-wf-run-slider={handle}
                onChange={onValue}
              />
            )}
            <NumberField
              value={number}
              integer={field.type === "integer"}
              aria-label={field.label}
              {...(field.min === undefined ? {} : { min: field.min })}
              {...(field.max === undefined ? {} : { max: field.max })}
              {...(field.step === undefined ? {} : { step: field.step })}
              data-cs-wf-run-number={handle}
              onChange={(next) => {
                if (next !== null) onValue(next);
              }}
            />
          </div>
        </Field>
      );
    }
    case "boolean":
      return (
        <div className={styles.switchRow} data-cs-wf-run-field={handle}>
          <span>{field.label}</span>
          <Switch
            checked={value === true}
            label={field.label}
            onChange={(next) => {
              onValue(next);
            }}
          />
        </div>
      );
    case "select": {
      const current = String(value);
      const options: SelectOption[] = (field.options ?? []).map((option) => ({
        value: option,
        label: option,
      }));
      if (options.length === 0) {
        return (
          <Field label={field.label}>
            <Input
              type="text"
              autoComplete="off"
              value={current}
              data-cs-wf-run-field={handle}
              onChange={(event) => {
                onValue(event.currentTarget.value);
              }}
            />
          </Field>
        );
      }
      if (!options.some((option) => option.value === current)) {
        options.unshift({ value: current, label: current });
      }
      return (
        <Field label={field.label}>
          <Select
            fullWidth
            value={current}
            options={options}
            aria-label={field.label}
            data-cs-wf-run-field={handle}
            onChange={onValue}
          />
        </Field>
      );
    }
    default: {
      // A seed: a number, or random (no value is sent).
      const fixed = form.values[field.id];
      const random = typeof fixed !== "number";
      const number =
        typeof fixed === "number" ? fixed : typeof field.default === "number" ? field.default : 0;
      return (
        <Field label={field.label} hint={strings.run.seedHint}>
          <div className={styles.seed} data-cs-wf-run-field={handle}>
            <NumberField
              value={number}
              integer
              min={field.min ?? 0}
              max={field.max ?? MAX_SEED}
              disabled={random}
              aria-label={field.label}
              data-cs-wf-run-number={handle}
              onChange={(next) => {
                if (next !== null) onValue(next);
              }}
            />
            <span className={styles.randomToggle} data-cs-wf-run-random={handle}>
              <span>{strings.run.seedRandom}</span>
              <Switch
                checked={random}
                label={strings.run.seedRandom}
                onChange={(next) => {
                  if (next) onRandom();
                  else onValue(number);
                }}
              />
            </span>
          </div>
        </Field>
      );
    }
  }
}
