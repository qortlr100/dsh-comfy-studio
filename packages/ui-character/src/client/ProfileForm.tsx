// The profile form of one item. It holds a draft: nothing is sent until 저장, which sends only the
// fields that changed in one `<component>.update`. When the item changes underneath (another
// surface wrote it) while a draft is open, the draft stays and a notice asks what to do. The
// text fields are the kind's (kinds.ts).

import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field, Section, TagInput, TextArea } from "@cs/ui-kit";
import { useState } from "react";
import type { ProfileDraft, RefActions, RefItem, RefSlice } from "./contract.ts";
import type { PendingSave } from "./model.ts";
import styles from "./Detail.module.css";
import type { KindDescriptor } from "./kinds.ts";
import { TAG_FIELDS } from "./kinds.ts";
import {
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
  kind: KindDescriptor;
  item: RefItem;
  slice: RefSlice;
  /** Whether the project state has caught up with a record a call of ours wrote. */
  knows: (record: string) => boolean;
  actions: RefActions;
}

/**
 * A draft, the item as it was when the draft was started (the draft's changes are the difference
 * from it, so a change someone else made to another field is not undone by a save), and the
 * draft's own save that may not have arrived yet (it is not a change from outside).
 */
interface Edit {
  draft: ProfileDraft;
  base: RefItem;
  pending: PendingSave | null;
  /** The record of the last pending save, once its answer came; null before, or with none pending. */
  record: string | null;
}

/**
 * Draw the profile form.
 * @param props - the kind, the item, the kind's items (for the name check) and the actions.
 * @returns the section.
 */
export function ProfileForm({ kind, item, slice, knows, actions }: ProfileFormProps) {
  // The long text fields in the order they are drawn, after the name and the summary.
  const longFields = kind.textFields.filter((field) => field !== "summary");
  const [held, setEdit] = useState<Edit | null>(null);
  const [saving, setSaving] = useState(false);

  // A save of ours is pending only until the state shows it or knows its record. From then on
  // the item is the truth again: an undo that brings the older values back is a change of the
  // item, not a state that lags behind the save.
  const arrived =
    held !== null &&
    held.pending !== null &&
    (pendingShown(kind, item, held.pending) || (held.record !== null && knows(held.record)));
  const edit = arrived ? { ...held, pending: null, record: null } : held;
  if (arrived) setEdit(edit);

  const changes = edit === null ? {} : changesOf(kind, edit.base, edit.draft);
  const dirty = edit !== null && Object.keys(changes).length > 0;
  // Fields someone else changed under the draft; the draft's own saves do not count.
  const foreign = edit === null ? [] : foreignFields(kind, edit.base, item, edit.pending);
  // A draft that says nothing new while the item changed from outside: the form follows the
  // item again.
  const stale = edit !== null && !dirty && foreign.length > 0;
  if (stale) setEdit(null);
  const live = edit !== null && !stale ? edit : null;
  const draft = live === null ? draftOf(kind, item) : live.draft;
  const conflict = dirty && foreign.length > 0;
  const errors = draftErrors(kind, draft, slice, item.id);
  const invalid = Object.keys(errors).length > 0;

  const change = (patch: Partial<ProfileDraft>): void => {
    // From the edit as it is when the key lands, not as it was when this handler was made: a key
    // that lands in the frame a save was applied in would otherwise put the draft back on the
    // base from before the save, and the save's own arrival would look like someone else's change.
    // A text patch names only the fields it sets; the others stay as they are by then.
    setEdit((current) => {
      const from = current === null ? draftOf(kind, item) : current.draft;
      return {
        draft: { ...from, ...patch, text: { ...from.text, ...patch.text } },
        base: current === null ? item : current.base,
        pending: current === null ? null : current.pending,
        record: current === null ? null : current.record,
      };
    });
  };

  const save = (): void => {
    if (!dirty || invalid || saving || edit === null) return;
    setSaving(true);
    const sent = changes;
    // The saved fields become the draft's base at once (the item's own arrival on the
    // stream can come before the answer), so text typed from now on is measured against them
    // and the save's own arrival is not a change from outside. A failed save puts them back.
    const previous = edit;
    const applied: Edit = {
      draft: edit.draft,
      base: baseAfterSave(kind, edit.base, sent),
      pending: addPending(kind, edit.base, edit.pending, sent),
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

  /** @returns the text of a text field, or of the name. */
  const valueOf = (field: string): string =>
    field === "name" ? draft.name : (draft.text[field] ?? "");
  const hint = (field: string) =>
    strings.profile.count(lengthOf(valueOf(field).trim()), textLimit(kind, field));
  const setText = (field: string, value: string): void => {
    change({ text: { [field]: value } });
  };

  const textField = (field: string, rows: number) => (
    <Field
      key={field}
      label={kind.strings.fields[field] ?? field}
      htmlFor={`cs-char-${field}`}
      hint={hint(field)}
      error={errors[field]}
    >
      <TextArea
        id={`cs-char-${field}`}
        rows={rows}
        autoGrow
        maxRows={field === "notes" ? 16 : 8}
        value={valueOf(field)}
        invalid={errors[field] !== undefined}
        data-cs-char-field={field}
        onChange={(event) => {
          setText(field, event.target.value);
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
          <p className={styles.noticeTitle}>{kind.strings.detail.conflictTitle}</p>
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
                  draft: applyChanges(kind, draftOf(kind, item), changes),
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
          error={errors["name"]}
        >
          <Input
            id="cs-char-name"
            type="text"
            autoComplete="off"
            value={draft.name}
            aria-invalid={errors["name"] !== undefined || undefined}
            data-cs-char-field="name"
            onChange={(event) => {
              change({ name: event.target.value });
            }}
          />
        </Field>
        <Field
          label={kind.strings.fields["summary"] ?? strings.createDialog.summary}
          htmlFor="cs-char-summary"
          hint={hint("summary")}
          error={errors["summary"]}
        >
          <Input
            id="cs-char-summary"
            type="text"
            autoComplete="off"
            value={valueOf("summary")}
            aria-invalid={errors["summary"] !== undefined || undefined}
            data-cs-char-field="summary"
            onChange={(event) => {
              setText("summary", event.target.value.replace(/[\r\n]+/g, " "));
            }}
          />
        </Field>
        {longFields.map((field) => textField(field, field === "notes" ? 4 : 3))}
        {TAG_FIELDS.map((field) => (
          <Field key={field} label={strings.profile[field]} error={errors[field]}>
            <TagInput
              value={draft[field]}
              max={kind.limits.tags}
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
