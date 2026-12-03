// The dialog that asks for an external image generation (`image.generate`): the place (when there
// are several), the prompt, the model, size, quality, background and format (each "기본값" until
// picked), the count, a name, the reference images and the mask (only at a place that edits
// images) and the lineage to cite (characters, locations, styles: only the kinds the project
// has). "시작" checks with the server first and shows what it refuses inside the dialog. The draft
// lives while the dialog is open. Test handles: `data-cs-gen-image-dialog` (the body), `-target`,
// `-no-target`, `-target-problem`, `-prompt`, `-prompt-count`, `-model`, `-size`, `-quality`,
// `-background`, `-format`, `-count`, `-label`, `-refs` (the reference list) with `-ref="<asset>"`,
// `-ref-add`, `-ref-remove`, `-mask`, `-mask-add`, `-mask-clear`, `-no-edit`, `-problems`,
// `-submit`, `-cancel`; the lineage is `data-cs-gen-pick="image-characters|image-locations|image-styles"`.

import { Button, Input, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import type { ImageFacts } from "@cs/catalog/types";
import { IMAGE_LIMITS } from "@cs/image/types";
import { Field, MediaPickerDialog, NumberField, Select, Spinner, TextArea, cx } from "@cs/ui-kit";
import type { MediaPickerItem, SelectOption } from "@cs/ui-kit";
import { useState } from "react";
import { ChipPick } from "./ChipPick.tsx";
import type { GenerationActions, StartOutcome } from "./contract.ts";
import styles from "./Dialog.module.css";
import {
  EMPTY_IMAGE_FORM,
  imageCall,
  imageReady,
  maxImageCount,
  maxReferenceImages,
  placeOf,
  pointCount,
} from "./forms.ts";
import type { ImageForm, LineageSources, PlaceChoice } from "./forms.ts";
import { strings } from "./strings.ts";

export interface ImageDialogProps {
  /** The `image` places of the catalog. */
  choices: readonly PlaceChoice<ImageFacts>[];
  loadingCatalog: boolean;
  /** The project's characters, locations and styles; a kind that is null is not offered. */
  lineage: LineageSources;
  /** The library's image files a reference can be; a mask is picked from `maskItems`. */
  imageItems: readonly MediaPickerItem[];
  /** The library's PNG files. */
  maskItems: readonly MediaPickerItem[];
  /** A file's name by asset id, for the chips. */
  nameOf: (id: string) => string;
  actions: Pick<GenerationActions, "start">;
  /** Called with the pending record's id once the run is started. */
  onStarted: (record: string) => void;
  onClose: () => void;
}

/**
 * @param values - the place's values for it.
 * @returns the options: "기본값" and then each value.
 */
function optionsOf(values: readonly string[]): SelectOption[] {
  return [
    { value: "", label: strings.dialog.optional },
    ...values.map((value) => ({ value, label: value })),
  ];
}

/**
 * Draw the dialog. Mount it while it is open.
 * @param props - the places, the library's files, the lineage and the callbacks.
 * @returns the dialog.
 */
export function ImageDialog({
  choices,
  loadingCatalog,
  lineage,
  imageItems,
  maskItems,
  nameOf,
  actions,
  onStarted,
  onClose,
}: ImageDialogProps) {
  const [form, setForm] = useState<ImageForm>(EMPTY_IMAGE_FORM);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<readonly string[]>([]);
  const [picking, setPicking] = useState<"images" | "mask" | null>(null);
  const place = placeOf(choices, form.place);
  const facts = place?.facts ?? null;
  const promptLength = pointCount(form.prompt);
  const ready = imageReady(form, place) && !busy;
  const maxCount = maxImageCount(facts);
  const maxRefs = maxReferenceImages(facts);

  const change = (patch: Partial<ImageForm>): void => {
    setForm((current) => ({ ...current, ...patch }));
  };

  const submit = (): void => {
    if (!ready || place === null) return;
    setBusy(true);
    setProblems([]);
    const call = imageCall(form, place);
    const go = async (): Promise<void> => {
      const result: StartOutcome = await actions.start({ kind: "image", ...call });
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
  const modelOptions: SelectOption[] = [
    { value: "", label: strings.dialog.optional },
    ...(facts?.models ?? []).map((model) => ({ value: model.id, label: model.label })),
  ];
  const refsActive = maxRefs > 0 ? form.images : [];

  const footer = (
    <div className={styles.footer}>
      <Button variant="outline" size="sm" data-cs-gen-image-cancel="" onClick={onClose}>
        {strings.dialog.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={!ready}
        data-cs-gen-image-submit=""
        onClick={submit}
      >
        {busy ? <Spinner size={14} label={strings.dialog.submitting} /> : null}
        {strings.dialog.submit}
      </Button>
    </div>
  );

  // The pickers are modals of their own, drawn beside this one, not inside its body.
  return (
    <>
      <Modal
        open
        onClose={onClose}
        title={strings.image.title}
        closeLabel={strings.dialog.close}
        footer={footer}
      >
        <fieldset className={styles.body} disabled={busy} data-cs-gen-image-dialog="">
          {loadingCatalog ? (
            <Spinner size={16} label={strings.dialog.loadingCatalog} />
          ) : choices.length === 0 ? (
            <p className={styles.hint} data-cs-gen-image-no-target="">
              {strings.image.noTarget}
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
                    data-cs-gen-image-target=""
                    onChange={(value) => {
                      // The models, sizes and the edit inputs belong to the place.
                      change({
                        place: value,
                        model: null,
                        size: null,
                        quality: null,
                        background: null,
                        format: null,
                        count: 1,
                        images: [],
                        mask: null,
                      });
                    }}
                  />
                </Field>
              )}
              {place !== null && place.problem !== null && (
                <p className={styles.hint} data-cs-gen-image-target-problem="">
                  {strings.dialog.unreachable(place.problem)}
                </p>
              )}
              <Field label={strings.image.prompt} htmlFor="cs-gen-image-prompt" required>
                <TextArea
                  id="cs-gen-image-prompt"
                  rows={5}
                  value={form.prompt}
                  invalid={promptLength > IMAGE_LIMITS.promptChars}
                  data-modal-autofocus=""
                  data-cs-gen-image-prompt=""
                  onChange={(event) => {
                    change({ prompt: event.target.value });
                  }}
                />
                <span
                  className={cx(
                    styles.counter,
                    promptLength > IMAGE_LIMITS.promptChars && styles.over,
                  )}
                  data-cs-gen-image-prompt-count=""
                >
                  {strings.image.promptCount(promptLength, IMAGE_LIMITS.promptChars)}
                </span>
              </Field>
              <div className={styles.grid}>
                {modelOptions.length > 1 && (
                  <Field label={strings.image.model}>
                    <Select
                      fullWidth
                      value={form.model ?? ""}
                      options={modelOptions}
                      aria-label={strings.image.model}
                      data-cs-gen-image-model=""
                      onChange={(value) => {
                        change({ model: value === "" ? null : value });
                      }}
                    />
                  </Field>
                )}
                {facts !== null && facts.sizes.length > 0 && (
                  <Field label={strings.image.size}>
                    <Select
                      fullWidth
                      value={form.size ?? ""}
                      options={optionsOf(facts.sizes)}
                      aria-label={strings.image.size}
                      data-cs-gen-image-size=""
                      onChange={(value) => {
                        change({ size: value === "" ? null : value });
                      }}
                    />
                  </Field>
                )}
                {facts !== null && facts.qualities.length > 0 && (
                  <Field label={strings.image.quality}>
                    <Select
                      fullWidth
                      value={form.quality ?? ""}
                      options={optionsOf(facts.qualities)}
                      aria-label={strings.image.quality}
                      data-cs-gen-image-quality=""
                      onChange={(value) => {
                        change({ quality: value === "" ? null : value });
                      }}
                    />
                  </Field>
                )}
                {facts !== null && facts.backgrounds.length > 0 && (
                  <Field label={strings.image.background}>
                    <Select
                      fullWidth
                      value={form.background ?? ""}
                      options={optionsOf(facts.backgrounds)}
                      aria-label={strings.image.background}
                      data-cs-gen-image-background=""
                      onChange={(value) => {
                        change({ background: value === "" ? null : value });
                      }}
                    />
                  </Field>
                )}
                {facts !== null && facts.formats.length > 0 && (
                  <Field label={strings.image.format}>
                    <Select
                      fullWidth
                      value={form.format ?? ""}
                      options={optionsOf(facts.formats)}
                      aria-label={strings.image.format}
                      data-cs-gen-image-format=""
                      onChange={(value) => {
                        change({ format: value === "" ? null : value });
                      }}
                    />
                  </Field>
                )}
                {maxCount > 1 && (
                  <Field label={strings.image.count}>
                    <NumberField
                      value={form.count}
                      min={1}
                      max={maxCount}
                      integer
                      aria-label={strings.image.count}
                      data-cs-gen-image-count=""
                      onChange={(value) => {
                        change({ count: value ?? 1 });
                      }}
                    />
                  </Field>
                )}
              </div>
              <Field
                label={strings.dialog.label}
                htmlFor="cs-gen-image-label"
                hint={strings.dialog.labelHint}
              >
                <Input
                  id="cs-gen-image-label"
                  type="text"
                  autoComplete="off"
                  value={form.label}
                  data-cs-gen-image-label=""
                  onChange={(event) => {
                    change({ label: event.target.value });
                  }}
                />
              </Field>

              {facts !== null && maxRefs === 0 && (
                <p className={styles.hint} data-cs-gen-image-no-edit="">
                  {strings.image.noEdit}
                </p>
              )}
              {maxRefs > 0 && (
                <div className={styles.pick}>
                  <span className={styles.pickLabel}>{strings.image.references}</span>
                  <div className={styles.files} data-cs-gen-image-refs="">
                    {refsActive.map((id) => (
                      <div key={id} className={styles.file} data-cs-gen-image-ref={id}>
                        <span className={styles.fileName}>{nameOf(id)}</span>
                        <Button
                          variant="outline"
                          size="sm"
                          data-cs-gen-image-ref-remove=""
                          onClick={() => {
                            change({
                              images: form.images.filter((other) => other !== id),
                              mask: form.images.length <= 1 ? null : form.mask,
                            });
                          }}
                        >
                          {strings.dialog.remove}
                        </Button>
                      </div>
                    ))}
                  </div>
                  <div className={styles.chips}>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={refsActive.length >= maxRefs}
                      data-cs-gen-image-ref-add=""
                      onClick={() => {
                        setPicking("images");
                      }}
                    >
                      {strings.image.referencesAdd}
                    </Button>
                  </div>
                  <p className={styles.hint}>{strings.image.referencesHint}</p>
                </div>
              )}
              {maxRefs > 0 && refsActive.length > 0 && (
                <div className={styles.pick}>
                  <span className={styles.pickLabel}>{strings.image.mask}</span>
                  {form.mask !== null && (
                    <div className={styles.file} data-cs-gen-image-mask="">
                      <span className={styles.fileName}>{nameOf(form.mask)}</span>
                      <Button
                        variant="outline"
                        size="sm"
                        data-cs-gen-image-mask-clear=""
                        onClick={() => {
                          change({ mask: null });
                        }}
                      >
                        {strings.dialog.remove}
                      </Button>
                    </div>
                  )}
                  <div className={styles.chips}>
                    <Button
                      variant="outline"
                      size="sm"
                      data-cs-gen-image-mask-add=""
                      onClick={() => {
                        setPicking("mask");
                      }}
                    >
                      {strings.image.maskAdd}
                    </Button>
                  </div>
                  <p className={styles.hint}>{strings.image.maskHint}</p>
                </div>
              )}

              {lineage.characters !== null && (
                <ChipPick
                  group="image-characters"
                  label={strings.dialog.characters}
                  items={lineage.characters}
                  value={form.characters}
                  onChange={(value) => {
                    change({ characters: value });
                  }}
                />
              )}
              {lineage.locations !== null && (
                <ChipPick
                  group="image-locations"
                  label={strings.dialog.locations}
                  items={lineage.locations}
                  value={form.locations}
                  onChange={(value) => {
                    change({ locations: value });
                  }}
                />
              )}
              {lineage.styles !== null && (
                <ChipPick
                  group="image-styles"
                  label={strings.dialog.styles}
                  hint={strings.dialog.lineageHint}
                  items={lineage.styles}
                  value={form.styles}
                  onChange={(value) => {
                    change({ styles: value });
                  }}
                />
              )}
              {problems.length > 0 && (
                <div className={styles.problems} role="alert" data-cs-gen-image-problems="">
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

      {picking === "images" && (
        <MediaPickerDialog
          open
          multiple
          max={Math.max(1, maxRefs - form.images.length)}
          title={strings.image.referencesTitle}
          confirmLabel={strings.image.referencesConfirm}
          items={imageItems.filter((item) => !form.images.includes(item.id))}
          onPick={(ids) => {
            setPicking(null);
            change({ images: [...form.images, ...ids].slice(0, maxRefs) });
          }}
          onClose={() => {
            setPicking(null);
          }}
        />
      )}
      {picking === "mask" && (
        <MediaPickerDialog
          open
          title={strings.image.maskTitle}
          items={maskItems}
          onPick={(ids) => {
            setPicking(null);
            const [asset] = ids;
            if (asset !== undefined) change({ mask: asset });
          }}
          onClose={() => {
            setPicking(null);
          }}
        />
      )}
    </>
  );
}
