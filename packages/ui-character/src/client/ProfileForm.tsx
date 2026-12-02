// The profile form of one character. It holds a draft: nothing is sent until 저장, which sends
// only the fields that changed in one `char.update`. When the character changes underneath
// (another surface wrote it) while a draft is open, the draft stays and a notice asks what to do.

import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field, Section, TagInput, TextArea } from "@cs/ui-kit";
import type { CharSlice, CharacterItem } from "@cs/character/types";
import { CHAR_LIMITS } from "@cs/character/types";
import { useState } from "react";
import type { CharacterActions, ProfileDraft } from "./contract.ts";
import type { PendingSave } from "./model.ts";
import styles from "./Detail.module.css";
import {
  FORM_TAG_FIELDS,
  addPending,
  applyChanges,
  baseAfterSave,
  foreignFields,
  changesOf,
  draftErrors,
  draftOf,
  lengthOf,
  pendingShown,
  textLimit,
} from "./model.ts";
import { strings } from "./strings.ts";

export interface ProfileFormProps {
  item: CharacterItem;
  slice: CharSlice;
  /** Whether the project state has caught up with a record a call of ours wrote. */
  knows: (record: string) => boolean;
  actions: CharacterActions;
}

/**
 * A draft, the character as it was when the draft was started (the draft's changes are the
 * difference from it, so a change someone else made to another field is not undone by a save),
 * and the draft's own save that may not have arrived yet (it is not a change from outside).
 */
interface Edit {
  draft: ProfileDraft;
  base: CharacterItem;
  pending: PendingSave | null;
  /** The record of the last pending save, once its answer came; null before, or with none pending. */
  record: string | null;
}

/** The long text fields in the order they are drawn, after the name and the summary. */
const LONG_FIELDS = [
  "appearance",
  "personality",
  "background",
  "speech_style",
  "voice_hint",
  "restrictions",
  "notes",
] as const;

/**
 * Draw the profile form.
 * @param props - the character, the project's characters (for the name check) and the actions.
 * @returns the section.
 */
export function ProfileForm({ item, slice, knows, actions }: ProfileFormProps) {
  const [held, setEdit] = useState<Edit | null>(null);
  const [saving, setSaving] = useState(false);

  // A save of ours is pending only until the state shows it or knows its record. From then on
  // the character is the truth again: an undo that brings the older values back is a change
  // of the character, not a state that lags behind the save.
  const arrived =
    held !== null &&
    held.pending !== null &&
    (pendingShown(item, held.pending) || (held.record !== null && knows(held.record)));
  const edit = arrived ? { ...held, pending: null, record: null } : held;
  if (arrived) setEdit(edit);

  const changes = edit === null ? {} : changesOf(edit.base, edit.draft);
  const dirty = edit !== null && Object.keys(changes).length > 0;
  // Fields someone else changed under the draft; the draft's own saves do not count.
  const foreign = edit === null ? [] : foreignFields(edit.base, item, edit.pending);
  // A draft that says nothing new while the character changed from outside: the form follows
  // the character again.
  const stale = edit !== null && !dirty && foreign.length > 0;
  if (stale) setEdit(null);
  const live = edit !== null && !stale ? edit : null;
  const draft = live === null ? draftOf(item) : live.draft;
  const conflict = dirty && foreign.length > 0;
  const errors = draftErrors(draft, slice, item.id);
  const invalid = Object.keys(errors).length > 0;

  const change = (patch: Partial<ProfileDraft>): void => {
    // From the edit as it is when the key lands, not as it was when this handler was made: a key
    // that lands in the frame a save was applied in would otherwise put the draft back on the
    // base from before the save, and the save's own arrival would look like someone else's change.
    setEdit((current) => ({
      draft: { ...(current === null ? draftOf(item) : current.draft), ...patch },
      base: current === null ? item : current.base,
      pending: current === null ? null : current.pending,
      record: current === null ? null : current.record,
    }));
  };

  const save = (): void => {
    if (!dirty || invalid || saving || edit === null) return;
    setSaving(true);
    const sent = changes;
    // The saved fields become the draft's base at once (the character's own arrival on the
    // stream can come before the answer), so text typed from now on is measured against them
    // and the save's own arrival is not a change from outside. A failed save puts them back.
    const previous = edit;
    const applied: Edit = {
      draft: edit.draft,
      base: baseAfterSave(edit.base, sent),
      pending: addPending(edit.base, edit.pending, sent),
      // Known when the save answers; until then only the values tell that it arrived.
      record: null,
    };
    setEdit(applied);
    const run = async (): Promise<void> => {
      const record = await actions.saveProfile(item.id, item.name, sent);
      setSaving(false);
      if (record === null) {
        setEdit((current) =>
          current !== null && current.base === applied.base
            ? {
                draft: current.draft,
                base: previous.base,
                pending: previous.pending,
                record: previous.record,
              }
            : current,
        );
        return;
      }
      // A save still pending is known by its record from now on.
      setEdit((current) =>
        current !== null && current.pending !== null ? { ...current, record } : current,
      );
    };
    void run();
  };

  const hint = (field: "name" | "summary" | (typeof LONG_FIELDS)[number]) =>
    strings.profile.count(lengthOf(draft[field].trim()), textLimit(field));

  const textField = (field: (typeof LONG_FIELDS)[number], rows: number) => (
    <Field
      key={field}
      label={strings.profile[field]}
      htmlFor={`cs-char-${field}`}
      hint={hint(field)}
      error={errors[field]}
    >
      <TextArea
        id={`cs-char-${field}`}
        rows={rows}
        autoGrow
        maxRows={field === "notes" ? 16 : 8}
        value={draft[field]}
        invalid={errors[field] !== undefined}
        data-cs-char-field={field}
        onChange={(event) => {
          change({ [field]: event.target.value });
        }}
      />
    </Field>
  );

  return (
    <Section
      title={strings.profile.title}
      data-cs-char-profile=""
      actions={
        <div className={styles.buttons}>
          <Button
            size="sm"
            variant="outline"
            disabled={!dirty || saving}
            data-cs-char-revert=""
            onClick={() => {
              setEdit(null);
            }}
          >
            {strings.detail.revert}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!dirty || invalid || saving}
            data-cs-char-save=""
            onClick={save}
          >
            {strings.detail.save}
          </Button>
        </div>
      }
    >
      {conflict && edit !== null && (
        <div className={styles.notice} role="alert" data-cs-char-conflict="">
          <p className={styles.noticeTitle}>{strings.detail.conflictTitle}</p>
          <p className={styles.noticeText}>{strings.detail.conflictDescription}</p>
          <div className={styles.buttons}>
            <Button
              size="sm"
              variant="outline"
              data-cs-char-conflict-reload=""
              onClick={() => {
                setEdit(null);
              }}
            >
              {strings.detail.conflictReload}
            </Button>
            <Button
              size="sm"
              variant="outline"
              data-cs-char-conflict-keep=""
              onClick={() => {
                setEdit({
                  draft: applyChanges(draftOf(item), changes),
                  base: item,
                  pending: null,
                  record: null,
                });
              }}
            >
              {strings.detail.conflictKeep}
            </Button>
          </div>
        </div>
      )}
      <div className={styles.form}>
        <Field
          label={strings.profile.name}
          htmlFor="cs-char-name"
          hint={hint("name")}
          error={errors.name}
        >
          <Input
            id="cs-char-name"
            type="text"
            autoComplete="off"
            value={draft.name}
            aria-invalid={errors.name !== undefined || undefined}
            data-cs-char-field="name"
            onChange={(event) => {
              change({ name: event.target.value });
            }}
          />
        </Field>
        <Field
          label={strings.profile.summary}
          htmlFor="cs-char-summary"
          hint={hint("summary")}
          error={errors.summary}
        >
          <Input
            id="cs-char-summary"
            type="text"
            autoComplete="off"
            value={draft.summary}
            aria-invalid={errors.summary !== undefined || undefined}
            data-cs-char-field="summary"
            onChange={(event) => {
              change({ summary: event.target.value.replace(/[\r\n]+/g, " ") });
            }}
          />
        </Field>
        {LONG_FIELDS.map((field) => textField(field, field === "notes" ? 4 : 3))}
        {FORM_TAG_FIELDS.map((field) => (
          <Field key={field} label={strings.profile[field]} error={errors[field]}>
            <TagInput
              value={draft[field]}
              max={CHAR_LIMITS.tags}
              placeholder={strings.profile.tagPlaceholder}
              aria-label={strings.profile[field]}
              data-cs-char-field={field}
              onChange={(tags) => {
                change({ [field]: tags });
              }}
            />
          </Field>
        ))}
      </div>
    </Section>
  );
}
