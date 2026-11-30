// A probe section for dsh's settings screen (stage 3-5 groundwork): the body of one
// `settings.section`, drawn with dsh's settings primitives. Local state only: nothing is saved,
// and the secret field flips between "configured" and "not configured" in this component.

import { useState } from "react";
import {
  SettingsForm,
  SettingsSecretField,
  SettingsValueField,
} from "@deepseek-ai/dsh-client-ui-primitives";
import type { SettingsFormShell } from "@deepseek-ai/dsh-client-ui-primitives";
import styles from "./SettingsProbe.module.css";
import { strings } from "./strings.ts";

/** The slot's owner share, declared here because the settings package is not a dependency. */
export interface SettingsProbeProps {
  /** Close dsh's settings panel. */
  close: () => void;
}

const copy = strings.settingsProbe;

/**
 * Draw the section body.
 * @param props - the owner props of `settings.section`.
 * @returns the section.
 */
export function SettingsProbe({ close }: SettingsProbeProps) {
  const [saved, setSaved] = useState({ value: "", secret: false });
  const [text, setText] = useState(saved.value);
  const [secretText, setSecretText] = useState("");
  const dirty = text !== saved.value || secretText !== "";
  const state: SettingsFormShell = {
    available: true,
    writable: true,
    dirty,
    invalid: false,
    saving: false,
    failed: false,
  };
  const discard = () => {
    setText(saved.value);
    setSecretText("");
  };
  const save = () => {
    // A blank secret draft writes nothing: it keeps what is stored.
    setSaved({ value: text, secret: saved.secret || secretText !== "" });
    setSecretText("");
  };
  return (
    <section className={styles.section} data-cs-kit-settings="">
      <h3 className={styles.title}>{copy.title}</h3>
      <p className={styles.lead}>{copy.lead}</p>
      <SettingsForm
        labels={{
          unavailable: copy.unavailable,
          readOnly: copy.readOnly,
          saveFailed: copy.saveFailed,
          save: copy.save,
          saving: copy.saving,
        }}
        state={state}
        onSave={save}
        onDiscard={() => undefined}
      >
        <SettingsValueField
          id="cs-kit-settings-value"
          label={copy.valueLabel}
          hint={copy.valueHint}
          placeholder={copy.valuePlaceholder}
          text={text}
          overridden={false}
          invalid={false}
          overriddenLabel={copy.overridden}
          resetLabel={copy.reset}
          invalidLabel={copy.invalid}
          disabled={false}
          onEdit={setText}
          onReset={discard}
        />
        <SettingsSecretField
          id="cs-kit-settings-secret"
          label={copy.secretLabel}
          hint={copy.secretHint}
          text={secretText}
          disabled={false}
          onEdit={setSecretText}
          configured={saved.secret}
          stateLabel={saved.secret ? copy.configured : copy.notConfigured}
        />
      </SettingsForm>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.link}
          data-cs-kit-settings-discard=""
          onClick={discard}
        >
          {copy.discard}
        </button>
        <button type="button" className={styles.link} data-cs-kit-settings-close="" onClick={close}>
          {copy.close}
        </button>
      </div>
    </section>
  );
}
