// The dialog that asks for a speech synthesis (`speech.synthesize`): the place (when there are
// several), the line, the voice (a pick from the place's list, or a text when it lists none), the
// speed, the format, a name and the characters to cite. "시작" checks with the server first and
// shows what it refuses inside the dialog; only an accepted request is run. The draft lives while
// the dialog is open. Test handles: `data-cs-gen-speech-dialog` (the body), `-target` (the select,
// shown with several places), `-no-target`, `-target-problem`, `-text`, `-text-count`, `-voice`
// (a select, or the input when the place lists no voice), `-speed`, `-format`, `-label`,
// `-problems`, `-submit`, `-cancel`; the characters are `data-cs-gen-pick="speech-characters"`.

import { Button, Input, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field, NumberField, Select, Spinner, TextArea, cx } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import { SPEECH_LIMITS } from "@cs/speech/types";
import { useState } from "react";
import { ChipPick } from "./ChipPick.tsx";
import type { GenerationActions, StartOutcome } from "./contract.ts";
import styles from "./Dialog.module.css";
import { EMPTY_SPEECH_FORM, placeOf, pointCount, speechParams, speechReady } from "./forms.ts";
import type { Named, PlaceChoice, SpeechForm } from "./forms.ts";
import { strings } from "./strings.ts";
import type { SpeechFacts } from "@cs/catalog/types";

export interface SpeechDialogProps {
  /** The `speech` places of the catalog. */
  choices: readonly PlaceChoice<SpeechFacts>[];
  loadingCatalog: boolean;
  /** The project's characters; null when there is no such slice or none made. */
  characters: readonly Named[] | null;
  actions: Pick<GenerationActions, "start">;
  /** Called with the pending record's id once the run is started. */
  onStarted: (record: string) => void;
  onClose: () => void;
}

/**
 * Draw the dialog. Mount it while it is open.
 * @param props - the places, the characters and the callbacks.
 * @returns the dialog.
 */
export function SpeechDialog({
  choices,
  loadingCatalog,
  characters,
  actions,
  onStarted,
  onClose,
}: SpeechDialogProps) {
  const [form, setForm] = useState<SpeechForm>(EMPTY_SPEECH_FORM);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<readonly string[]>([]);
  const place = placeOf(choices, form.place);
  const facts = place?.facts ?? null;
  const textLength = pointCount(form.text);
  const ready = speechReady(form, place) && !busy;

  const change = (patch: Partial<SpeechForm>): void => {
    setForm((current) => ({ ...current, ...patch }));
  };

  const submit = (): void => {
    if (!ready || place === null) return;
    setBusy(true);
    setProblems([]);
    const go = async (): Promise<void> => {
      const result: StartOutcome = await actions.start({
        kind: "speech",
        params: speechParams(form, place),
        inputs: [],
      });
      setBusy(false);
      if (result.ok) {
        onStarted(result.record);
        onClose();
      } else {
        setProblems(result.problems);
      }
    };
    void go();
  };

  const placeOptions: SelectOption[] = choices.map((choice) => ({
    value: choice.value,
    label: choice.label,
    ...(choice.problem === null
      ? {}
      : { description: strings.dialog.targetUnreachable(choice.problem) }),
  }));
  const voiceOptions: SelectOption[] = (facts?.voices ?? []).map((voice) => ({
    value: voice.id,
    label: voice.label,
  }));
  const formatOptions: SelectOption[] = [
    { value: "", label: strings.dialog.optional },
    ...(facts?.formats ?? []).map((format) => ({ value: format, label: format })),
  ];
  const range = facts?.speedRange ?? null;

  const footer = (
    <div className={styles.footer}>
      <Button variant="outline" size="sm" data-cs-gen-speech-cancel="" onClick={onClose}>
        {strings.dialog.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={!ready}
        data-cs-gen-speech-submit=""
        onClick={submit}
      >
        {busy ? <Spinner size={14} label={strings.dialog.submitting} /> : null}
        {strings.dialog.submit}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title={strings.speech.title}
      closeLabel={strings.dialog.close}
      footer={footer}
    >
      <fieldset className={styles.body} disabled={busy} data-cs-gen-speech-dialog="">
        {loadingCatalog ? (
          <Spinner size={16} label={strings.dialog.loadingCatalog} />
        ) : choices.length === 0 ? (
          <p className={styles.hint} data-cs-gen-speech-no-target="">
            {strings.speech.noTarget}
          </p>
        ) : (
          <>
            {choices.length > 1 && (
              <Field label={strings.dialog.target}>
                <Select
                  fullWidth
                  value={place?.value ?? null}
                  options={placeOptions}
                  placeholder={strings.dialog.targetPlaceholder}
                  aria-label={strings.dialog.target}
                  data-cs-gen-speech-target=""
                  onChange={(value) => {
                    // The voices, formats and speeds belong to the place.
                    change({ place: value, voice: "", speed: null, format: null });
                  }}
                />
              </Field>
            )}
            {place !== null && place.problem !== null && (
              <p className={styles.hint} data-cs-gen-speech-target-problem="">
                {strings.dialog.unreachable(place.problem)}
              </p>
            )}
            <Field label={strings.speech.text} htmlFor="cs-gen-speech-text" required>
              <TextArea
                id="cs-gen-speech-text"
                rows={4}
                value={form.text}
                invalid={textLength > SPEECH_LIMITS.textChars}
                data-modal-autofocus=""
                data-cs-gen-speech-text=""
                onChange={(event) => {
                  change({ text: event.target.value });
                }}
              />
              <span
                className={cx(styles.counter, textLength > SPEECH_LIMITS.textChars && styles.over)}
                data-cs-gen-speech-text-count=""
              >
                {strings.speech.textCount(textLength, SPEECH_LIMITS.textChars)}
              </span>
            </Field>
            <Field
              label={strings.speech.voice}
              htmlFor="cs-gen-speech-voice"
              hint={voiceOptions.length === 0 ? strings.speech.voiceFree : undefined}
              required
            >
              {voiceOptions.length > 0 ? (
                <Select
                  fullWidth
                  id="cs-gen-speech-voice"
                  value={form.voice === "" ? null : form.voice}
                  options={voiceOptions}
                  placeholder={strings.speech.voicePlaceholder}
                  data-cs-gen-speech-voice=""
                  onChange={(value) => {
                    change({ voice: value });
                  }}
                />
              ) : (
                <Input
                  id="cs-gen-speech-voice"
                  type="text"
                  autoComplete="off"
                  value={form.voice}
                  data-cs-gen-speech-voice=""
                  onChange={(event) => {
                    change({ voice: event.target.value });
                  }}
                />
              )}
            </Field>
            <div className={styles.grid}>
              {range !== null && (
                <Field
                  label={strings.speech.speed}
                  hint={strings.speech.speedHint(range[0], range[1])}
                >
                  <NumberField
                    value={form.speed}
                    min={range[0]}
                    max={range[1]}
                    step={0.1}
                    allowEmpty
                    placeholder={strings.dialog.optional}
                    aria-label={strings.speech.speed}
                    data-cs-gen-speech-speed=""
                    onChange={(value) => {
                      change({ speed: value });
                    }}
                  />
                </Field>
              )}
              {formatOptions.length > 1 && (
                <Field label={strings.speech.format}>
                  <Select
                    fullWidth
                    value={form.format ?? ""}
                    options={formatOptions}
                    aria-label={strings.speech.format}
                    data-cs-gen-speech-format=""
                    onChange={(value) => {
                      change({ format: value === "" ? null : value });
                    }}
                  />
                </Field>
              )}
            </div>
            <Field
              label={strings.dialog.label}
              htmlFor="cs-gen-speech-label"
              hint={strings.dialog.labelHint}
            >
              <Input
                id="cs-gen-speech-label"
                type="text"
                autoComplete="off"
                value={form.label}
                data-cs-gen-speech-label=""
                onChange={(event) => {
                  change({ label: event.target.value });
                }}
              />
            </Field>
            {characters !== null && (
              <ChipPick
                group="speech-characters"
                label={strings.dialog.characters}
                hint={strings.dialog.lineageHint}
                items={characters}
                value={form.characters}
                onChange={(value) => {
                  change({ characters: value });
                }}
              />
            )}
            {problems.length > 0 && (
              <div className={styles.problems} role="alert" data-cs-gen-speech-problems="">
                <strong>{strings.dialog.problems}</strong>
                {problems.map((problem) => (
                  <span key={problem}>{problem}</span>
                ))}
              </div>
            )}
          </>
        )}
      </fieldset>
    </Modal>
  );
}
