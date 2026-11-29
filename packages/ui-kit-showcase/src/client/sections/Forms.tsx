// Showcase sections of the form parts: Field, TextArea, NumberField, Slider, TagInput.

import { Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { cx, Field, NumberField, Slider, TagInput, TextArea } from "@cs/ui-kit";
import { useState } from "react";
import styles from "../Showcase.module.css";
import forms from "./Forms.module.css";
import { SampleValue, ShowcaseSection } from "../ShowcaseSection.tsx";
import { strings } from "../strings.ts";

const text = strings.forms;

function FieldSection() {
  const [name, setName] = useState("");
  const [seed, setSeed] = useState("abc");
  return (
    <ShowcaseSection name="field" title="Field">
      <div className={cx(styles.sample, forms.narrow)} data-cs-kit-sample="field">
        <Field label={text.fieldLabel} htmlFor="cs-kit-field-name" hint={text.fieldHint} required>
          <Input
            id="cs-kit-field-name"
            value={name}
            placeholder={text.fieldPlaceholder}
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
          />
        </Field>
        <SampleValue name="field">{name}</SampleValue>
      </div>
      <div className={cx(styles.sample, forms.narrow)} data-cs-kit-sample="field-error">
        <Field
          label={text.fieldErrorLabel}
          htmlFor="cs-kit-field-seed"
          hint={text.fieldHint}
          error={text.fieldError}
        >
          <Input
            id="cs-kit-field-seed"
            value={seed}
            onChange={(event) => {
              setSeed(event.currentTarget.value);
            }}
          />
        </Field>
      </div>
      <div className={cx(styles.sample, forms.wide)} data-cs-kit-sample="field-row">
        <Field
          label={text.fieldRowLabel}
          htmlFor="cs-kit-field-row"
          hint={text.fieldRowHint}
          layout="row"
        >
          <Input id="cs-kit-field-row" defaultValue={text.fieldPlaceholder} />
        </Field>
      </div>
      <div className={cx(styles.sample, forms.narrow)} data-cs-kit-sample="field-wrap">
        <Field label={text.fieldWrapLabel} hint={text.fieldWrapHint}>
          <Input defaultValue={text.fieldPlaceholder} />
        </Field>
      </div>
      <div className={cx(styles.sample, forms.narrow)} data-cs-kit-sample="field-long">
        <Field label={text.fieldLongLabel} htmlFor="cs-kit-field-long">
          <Input id="cs-kit-field-long" />
        </Field>
      </div>
    </ShowcaseSection>
  );
}

function TextAreaSection() {
  const [plain, setPlain] = useState("");
  const [mono, setMono] = useState<string>(text.textAreaMonoValue);
  const [grow, setGrow] = useState("");
  return (
    <ShowcaseSection name="text-area" title="TextArea">
      <div className={cx(styles.sample, forms.narrow)} data-cs-kit-sample="text-area">
        <Field label={text.textAreaLabel} htmlFor="cs-kit-textarea">
          <TextArea
            id="cs-kit-textarea"
            value={plain}
            placeholder={text.textAreaPlaceholder}
            onChange={(event) => {
              setPlain(event.currentTarget.value);
            }}
          />
        </Field>
        <SampleValue name="text-area">{text.textAreaCount(plain.length)}</SampleValue>
      </div>
      <div className={cx(styles.sample, forms.narrow)} data-cs-kit-sample="text-area-mono">
        <Field label={text.textAreaMonoLabel} htmlFor="cs-kit-textarea-mono">
          <TextArea
            id="cs-kit-textarea-mono"
            mono
            invalid
            value={mono}
            onChange={(event) => {
              setMono(event.currentTarget.value);
            }}
          />
        </Field>
      </div>
      <div className={cx(styles.sample, forms.narrow)} data-cs-kit-sample="text-area-grow">
        <Field label={text.textAreaGrowLabel} htmlFor="cs-kit-textarea-grow">
          <TextArea
            id="cs-kit-textarea-grow"
            autoGrow
            rows={2}
            maxRows={6}
            value={grow}
            onChange={(event) => {
              setGrow(event.currentTarget.value);
            }}
          />
        </Field>
      </div>
      <div className={cx(styles.sample, forms.narrow)} data-cs-kit-sample="text-area-disabled">
        <Field label={text.textAreaDisabledLabel} htmlFor="cs-kit-textarea-disabled">
          <TextArea
            id="cs-kit-textarea-disabled"
            disabled
            defaultValue={text.textAreaDisabledValue}
          />
        </Field>
      </div>
    </ShowcaseSection>
  );
}

function NumberFieldSection() {
  const [basic, setBasic] = useState<number | null>(50);
  const [decimal, setDecimal] = useState<number | null>(0.1);
  const [whole, setWhole] = useState<number | null>(8);
  return (
    <ShowcaseSection name="number-field" title="NumberField">
      <div className={styles.sample} data-cs-kit-sample="number-field">
        <Field label={text.numberLabel} htmlFor="cs-kit-number">
          <NumberField
            id="cs-kit-number"
            value={basic}
            onChange={setBasic}
            min={0}
            max={100}
            allowEmpty
          />
        </Field>
        <SampleValue name="number-field">{text.numberValue(basic)}</SampleValue>
      </div>
      <div className={styles.sample} data-cs-kit-sample="number-field-decimal">
        <Field label={text.numberDecimalLabel} htmlFor="cs-kit-number-decimal">
          <NumberField
            id="cs-kit-number-decimal"
            value={decimal}
            onChange={setDecimal}
            min={0}
            max={1}
            step={0.1}
          />
        </Field>
        <SampleValue name="number-field-decimal">{text.numberValue(decimal)}</SampleValue>
      </div>
      <div className={styles.sample} data-cs-kit-sample="number-field-integer">
        <Field label={text.numberIntegerLabel} htmlFor="cs-kit-number-integer">
          <NumberField
            id="cs-kit-number-integer"
            value={whole}
            onChange={setWhole}
            min={1}
            max={64}
            integer
          />
        </Field>
        <SampleValue name="number-field-integer">{text.numberValue(whole)}</SampleValue>
      </div>
      <div className={styles.sample} data-cs-kit-sample="number-field-disabled">
        <Field label={text.numberDisabledLabel} htmlFor="cs-kit-number-disabled">
          <NumberField id="cs-kit-number-disabled" value={7} onChange={() => undefined} disabled />
        </Field>
      </div>
      <div className={styles.sample} data-cs-kit-sample="number-field-invalid">
        <Field label={text.numberInvalidLabel} htmlFor="cs-kit-number-invalid">
          <NumberField id="cs-kit-number-invalid" value={-1} onChange={() => undefined} invalid />
        </Field>
      </div>
    </ShowcaseSection>
  );
}

function SliderSection() {
  const [basic, setBasic] = useState(30);
  const [ratio, setRatio] = useState(0.5);
  return (
    <ShowcaseSection name="slider" title="Slider">
      <div className={styles.sample} data-cs-kit-sample="slider">
        <Field label={text.sliderLabel} htmlFor="cs-kit-slider">
          <Slider
            id="cs-kit-slider"
            value={basic}
            onChange={setBasic}
            min={0}
            max={100}
            step={5}
            showValue
          />
        </Field>
        <SampleValue name="slider">{String(basic)}</SampleValue>
      </div>
      <div className={styles.sample} data-cs-kit-sample="slider-percent">
        <Field label={text.sliderPercentLabel} htmlFor="cs-kit-slider-percent">
          <Slider
            id="cs-kit-slider-percent"
            value={ratio}
            onChange={setRatio}
            min={0}
            max={1}
            step={0.05}
            showValue
            format={text.sliderPercent}
          />
        </Field>
        <SampleValue name="slider-percent">{String(ratio)}</SampleValue>
      </div>
      <div className={styles.sample} data-cs-kit-sample="slider-disabled">
        <Field label={text.sliderDisabledLabel} htmlFor="cs-kit-slider-disabled">
          <Slider
            id="cs-kit-slider-disabled"
            value={60}
            onChange={() => undefined}
            min={0}
            max={100}
            showValue
            disabled
          />
        </Field>
      </div>
    </ShowcaseSection>
  );
}

function TagInputSection() {
  const [tags, setTags] = useState<string[]>([...text.tagInitial]);
  const [long, setLong] = useState<string[]>([...text.tagLongInitial]);
  return (
    <ShowcaseSection name="tag-input" title="TagInput">
      <div className={cx(styles.sample, forms.medium)} data-cs-kit-sample="tag-input">
        <Field label={text.tagLabel} htmlFor="cs-kit-tags">
          <TagInput
            id="cs-kit-tags"
            value={tags}
            onChange={setTags}
            suggestions={text.tagSuggestions}
            max={5}
          />
        </Field>
        <SampleValue name="tag-input">{tags.join(",")}</SampleValue>
      </div>
      <div className={cx(styles.sample, forms.medium)} data-cs-kit-sample="tag-input-disabled">
        <Field label={text.tagDisabledLabel} htmlFor="cs-kit-tags-disabled">
          <TagInput
            id="cs-kit-tags-disabled"
            value={text.tagDisabledInitial}
            onChange={() => undefined}
            disabled
          />
        </Field>
      </div>
      <div className={cx(styles.sample, forms.medium)} data-cs-kit-sample="tag-input-long">
        <Field label={text.tagLongLabel} htmlFor="cs-kit-tags-long">
          <TagInput
            id="cs-kit-tags-long"
            value={long}
            onChange={setLong}
            aria-label={text.tagAria}
          />
        </Field>
      </div>
    </ShowcaseSection>
  );
}

/**
 * Draw the form parts with their states.
 * @returns the sections.
 */
export function FormsSections() {
  return (
    <>
      <FieldSection />
      <TextAreaSection />
      <NumberFieldSection />
      <SliderSection />
      <TagInputSection />
    </>
  );
}
