// The detail pane of one preset, or of a new one: name, description, content and the three
// switches, saved together (only the changed fields go to the route) or put back as they are
// stored; delete behind a confirm dialog; this preset's pending proposals; its versions.
// The stored preset is read when the pane opens and again whenever the list says it changed; a
// draft the user has not touched follows it, a touched one stays and says the stored text moved.
// Test handles: `data-cs-preset-editor="<id|new>"`, `data-cs-preset-name`, `-description`,
// `-content`, `data-cs-preset-name-error`, `data-cs-preset-switch="enabled|inline|auto_improve"`,
// `data-cs-preset-save`, `-revert`, `-delete`, `-stale`, `data-cs-preset-editor-pending`,
// `data-cs-preset-context="families|roles|kinds"` (the "맥락" section's chip groups; each chip is
// `data-cs-preset-chip="<value>"`), `data-cs-preset-context-error`.

import { Button, Input, Switch } from "@deepseek-ai/dsh-client-ui-primitives";
import { PRESET_KINDS, PRESET_LIMITS, PRESET_ROLES } from "@cs/preset/types";
import type { PresetFamilyChoice } from "@cs/preset/types";
import { ConfirmDialog, Field, Section, Spinner, TextArea } from "@cs/ui-kit";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { PresetActions, PresetRow, ProposalView } from "./contract.ts";
import {
  NEW_DRAFT,
  NEW_EDIT,
  absorbStored,
  draftChanges,
  draftAfterSave,
  draftOf,
  draftProblems,
  toggleTag,
} from "./model.ts";
import type { DraftProblem, EditState, PresetDraft } from "./model.ts";
import styles from "./PresetEditor.module.css";
import { ProposalCard } from "./ProposalCard.tsx";
import { strings } from "./strings.ts";
import { TagPicker } from "./TagPicker.tsx";
import type { TagOption } from "./TagPicker.tsx";
import { Versions } from "./Versions.tsx";

export interface PresetEditorProps {
  /** The preset's list row; null for a new preset. */
  row: PresetRow | null;
  /** This preset's pending proposals. */
  pending: readonly ProposalView[];
  actions: PresetActions;
  /** The model families the "맥락" section offers. */
  familyChoices: readonly PresetFamilyChoice[];
  /** A new preset was created. */
  onCreated: (id: string) => void;
  /** The preset was deleted. */
  onDeleted: () => void;
}

/** One switch with its name and what it does. */
function SwitchRow({
  field,
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  field: string;
  label: string;
  hint: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled: boolean;
}) {
  return (
    <div className={styles.switchRow} data-cs-preset-switch={field}>
      <div className={styles.switchText}>
        <span className={styles.switchLabel}>{label}</span>
        <span className={styles.switchHint}>{hint}</span>
      </div>
      <Switch checked={checked} onChange={onChange} label={label} disabled={disabled} />
    </div>
  );
}

/**
 * Draw the editor. The parent keys it by the preset's id, so its state starts over for another one.
 * @param props - the row, its pending proposals, the actions and the two callbacks.
 * @returns the element.
 */
export function PresetEditor({
  row,
  pending,
  actions,
  familyChoices,
  onCreated,
  onDeleted,
}: PresetEditorProps) {
  const e = strings.editor;
  const id = row?.id ?? null;
  const updatedAt = row?.updatedAt ?? null;
  const [edit, setEdit] = useState<EditState>(NEW_EDIT);
  const { base, draft, stale } = edit;
  const [nameTaken, setNameTaken] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Read the stored preset when the pane opens and whenever the list says it changed.
  useEffect(() => {
    if (id === null || updatedAt === null) return undefined;
    let current = true;
    const load = async (): Promise<void> => {
      const preset = await actions.loadPreset(id);
      if (!current || preset === null) return;
      setEdit((before) => absorbStored(before, preset));
    };
    void load();
    return () => {
      current = false;
    };
  }, [actions, id, updatedAt]);

  if (id !== null && base === null) {
    return (
      <div className={styles.loading} data-cs-preset-editor={id}>
        <Spinner size={20} label={e.loading} />
      </div>
    );
  }

  const changes = base === null ? null : draftChanges(base, draft);
  const changed = changes === null ? true : Object.keys(changes).length > 0;
  const problems = draftProblems(draft);
  const blocked = Object.keys(problems).length > 0;
  const takenNow = nameTaken !== null && draft.name.trim() === nameTaken;
  // The form of a new preset gives way to the stored preset's editor when the create answers:
  // nothing typed meanwhile could be kept, so the text fields are read-only until then.
  const creating = saving && base === null;

  const problemText = (problem: DraftProblem | undefined): string | undefined =>
    problem === undefined || (problem === "required" && !tried) ? undefined : e.problems[problem];
  const nameError: ReactNode = takenNow ? (
    <span data-cs-preset-name-error="name_taken">{e.nameTaken}</span>
  ) : problems.name !== undefined && problemText(problems.name) !== undefined ? (
    <span data-cs-preset-name-error={problems.name}>{problemText(problems.name)}</span>
  ) : undefined;

  const c = strings.context;
  // A family the preset carries that the host no longer offers still shows, by its id, so it can be taken off.
  const familyOptions: TagOption[] = familyChoices.map((choice) => ({
    value: choice.id,
    label: choice.name,
  }));
  for (const family of draft.families)
    if (!familyOptions.some((option) => option.value === family))
      familyOptions.push({ value: family, label: family });
  const roleOptions: TagOption[] = PRESET_ROLES.map((value) => ({
    value,
    label: c.roleLabels[value] ?? value,
  }));
  const kindOptions: TagOption[] = PRESET_KINDS.map((value) => ({
    value,
    label: c.kindLabels[value] ?? value,
  }));

  const change = (next: Partial<PresetDraft>): void => {
    setEdit((current) => ({ ...current, draft: { ...current.draft, ...next } }));
  };

  const save = (): void => {
    setTried(true);
    if (blocked || takenNow || saving) return;
    const name = draft.name.trim();
    /** The draft as it is sent; what is typed after this is kept when the answer arrives. */
    const sent = draft;
    const send = async (): Promise<void> => {
      setSaving(true);
      if (base === null) {
        const result = await actions.create({
          name,
          description: draft.description.trim(),
          content: draft.content,
          enabled: draft.enabled,
          inline: draft.inline,
          auto_improve: draft.autoImprove,
          ...(draft.families.length === 0 ? {} : { families: [...draft.families] }),
          ...(draft.roles.length === 0 ? {} : { roles: [...draft.roles] }),
          ...(draft.kinds.length === 0 ? {} : { kinds: [...draft.kinds] }),
        });
        setSaving(false);
        if (result.ok) onCreated(result.preset.id);
        else if (result.nameTaken) setNameTaken(name);
        return;
      }
      if (changes === null || !changed) {
        setSaving(false);
        return;
      }
      const result = await actions.update({ id: base.id, ...changes });
      setSaving(false);
      if (result.ok) {
        setEdit((current) => ({
          base: result.preset,
          draft: draftAfterSave(sent, current.draft, result.preset),
          stale: false,
        }));
        setTried(false);
      } else if (result.nameTaken) {
        setNameTaken(name);
      }
    };
    void send();
  };

  const revert = (): void => {
    setEdit({ base, draft: base === null ? NEW_DRAFT : draftOf(base), stale: false });
    setTried(false);
    setNameTaken(null);
  };

  const remove = (): void => {
    if (id === null) return;
    setDeleting(true);
    const send = async (): Promise<void> => {
      const done = await actions.remove(id);
      setDeleting(false);
      setConfirming(false);
      if (done) onDeleted();
    };
    void send();
  };

  const fieldId = (name: string): string => `cs-preset-${id ?? "new"}-${name}`;

  return (
    <div className={styles.root} data-cs-preset-editor={id ?? "new"}>
      <h2 className={styles.title}>{base === null ? e.newTitle : base.name}</h2>
      {stale && (
        <p className={styles.stale} data-cs-preset-stale="">
          {e.changedElsewhere}
        </p>
      )}
      <div className={styles.fields}>
        <Field label={e.name} htmlFor={fieldId("name")} required error={nameError}>
          <Input
            id={fieldId("name")}
            className={styles.input}
            value={draft.name}
            readOnly={creating}
            aria-invalid={nameError !== undefined}
            data-cs-preset-name=""
            onChange={(event) => {
              change({ name: event.target.value });
            }}
          />
        </Field>
        <Field
          label={e.description}
          htmlFor={fieldId("description")}
          hint={e.descriptionHint}
          error={problemText(problems.description)}
        >
          <Input
            id={fieldId("description")}
            className={styles.input}
            value={draft.description}
            readOnly={creating}
            data-cs-preset-description=""
            onChange={(event) => {
              change({ description: event.target.value });
            }}
          />
        </Field>
        <Field
          label={e.content}
          htmlFor={fieldId("content")}
          required
          hint={e.contentHint(draft.content.length, PRESET_LIMITS.contentChars)}
          error={problemText(problems.content)}
        >
          <TextArea
            id={fieldId("content")}
            mono
            autoGrow
            rows={8}
            maxRows={24}
            invalid={problemText(problems.content) !== undefined}
            value={draft.content}
            readOnly={creating}
            data-cs-preset-content=""
            onChange={(event) => {
              change({ content: event.target.value });
            }}
          />
        </Field>
        <Section title={c.title} description={c.hint} data-cs-preset-context-section="">
          <div className={styles.contextFields}>
            <Field
              label={c.families}
              hint={c.familiesHint}
              error={
                problems.families === undefined ? undefined : (
                  <span data-cs-preset-context-error="families">{e.problems.tooMany}</span>
                )
              }
            >
              <TagPicker
                field="families"
                label={c.families}
                options={familyOptions}
                selected={draft.families}
                disabled={saving}
                onToggle={(value) => {
                  change({ families: toggleTag(draft.families, value) });
                }}
              />
            </Field>
            <Field label={c.roles}>
              <TagPicker
                field="roles"
                label={c.roles}
                options={roleOptions}
                selected={draft.roles}
                disabled={saving}
                onToggle={(value) => {
                  change({ roles: toggleTag(draft.roles, value) });
                }}
              />
            </Field>
            <Field label={c.kinds}>
              <TagPicker
                field="kinds"
                label={c.kinds}
                options={kindOptions}
                selected={draft.kinds}
                disabled={saving}
                onToggle={(value) => {
                  change({ kinds: toggleTag(draft.kinds, value) });
                }}
              />
            </Field>
          </div>
        </Section>
        <div className={styles.switches}>
          <SwitchRow
            field="enabled"
            label={e.enabled}
            hint={e.enabledHint}
            checked={draft.enabled}
            disabled={saving}
            onChange={(next) => {
              change({ enabled: next });
            }}
          />
          <SwitchRow
            field="inline"
            label={e.inline}
            hint={e.inlineHint}
            checked={draft.inline}
            disabled={saving}
            onChange={(next) => {
              change({ inline: next });
            }}
          />
          <SwitchRow
            field="auto_improve"
            label={e.autoImprove}
            hint={e.autoImproveHint}
            checked={draft.autoImprove}
            disabled={saving}
            onChange={(next) => {
              change({ autoImprove: next });
            }}
          />
        </div>
      </div>
      <div className={styles.footer}>
        {id !== null && (
          <Button
            variant="ghost"
            size="sm"
            className={styles.delete}
            data-cs-preset-delete=""
            onClick={() => {
              setConfirming(true);
            }}
          >
            {e.delete}
          </Button>
        )}
        <span className={styles.spacer} />
        <Button
          variant="outline"
          size="sm"
          disabled={saving || (base !== null && !changed && !stale)}
          data-cs-preset-revert=""
          onClick={revert}
        >
          {e.revert}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={saving || !changed}
          aria-busy={saving || undefined}
          data-cs-preset-save=""
          onClick={save}
        >
          {base === null ? e.create : e.save}
        </Button>
      </div>
      {pending.length > 0 && (
        <Section title={e.pendingTitle} data-cs-preset-editor-pending="">
          <div className={styles.cards}>
            {pending.map((proposal) => (
              <ProposalCard key={proposal.id} proposal={proposal} decidable actions={actions} />
            ))}
          </div>
        </Section>
      )}
      {id !== null && updatedAt !== null && (
        <Versions presetId={id} updatedAt={updatedAt} actions={actions} />
      )}
      <ConfirmDialog
        open={confirming}
        title={e.deleteTitle}
        description={e.deleteDescription(base?.name ?? "", row?.pending ?? 0)}
        confirmLabel={e.deleteConfirm}
        danger
        busy={deleting}
        onConfirm={remove}
        onCancel={() => {
          if (!deleting) setConfirming(false);
        }}
      />
    </div>
  );
}
