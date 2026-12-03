// The reference images of one item, grouped by role in the order of the project's roles.
// Each reference has a role picker, a one-line note and a remove button; the section's buttons
// add images (media picker, then a dialog for the role and the note) and edit the role list.

import { Button, IconCloseOutlineRegular, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { IconButton, MediaPickerDialog, MediaThumb, Section, Select } from "@cs/ui-kit";
import type { MediaPickerItem, SelectOption } from "@cs/ui-kit";
import { useState } from "react";
import { AddReferencesDialog } from "./AddReferencesDialog.tsx";
import type { AssetView, RefActions, RefItem, RefSlice, ReferenceView } from "./contract.ts";
import styles from "./Detail.module.css";
import type { KindDescriptor } from "./kinds.ts";
import { NOTE_FIELD, noteFieldAfter, noteToSend, roleGroups } from "./model.ts";
import type { NoteField } from "./model.ts";
import { RolesDialog } from "./RolesDialog.tsx";
import { strings } from "./strings.ts";

export interface ReferencesBlockProps {
  kind: KindDescriptor;
  item: RefItem;
  slice: RefSlice;
  views: ReadonlyMap<string, AssetView>;
  /** The images the user can pick from. */
  choices: readonly MediaPickerItem[];
  actions: RefActions;
}

interface NoteInputProps {
  note: string;
  label: string;
  /** The most characters of the note. */
  max: number;
  /** Send the note; resolves whether it was saved. */
  onCommit: (note: string) => Promise<boolean>;
}

/** A one-line note that is sent when the field is left or Enter is pressed, and only when it changed. */
function NoteInput({ note, label, max, onCommit }: NoteInputProps) {
  // The field stays mounted when the stored note changes: what is typed after a note was sent
  // (the save arrives a moment later) is not replaced, and the focus stays.
  const [field, setField] = useState<NoteField>(NOTE_FIELD);
  const [seen, setSeen] = useState(note);
  if (seen !== note) {
    // The stored note moved: our save arriving, or a change made elsewhere.
    setSeen(note);
    setField(noteFieldAfter(field, seen, note));
  }
  const text = field.draft ?? note;
  const commit = (): void => {
    const typed = noteToSend(field, note);
    if (typed === null) return;
    setField((current) => ({ ...current, sent: typed }));
    const run = async (): Promise<void> => {
      const saved = await onCommit(typed);
      // A refused note may be sent again.
      if (!saved) {
        setField((current) => (current.sent === typed ? { ...current, sent: null } : current));
      }
    };
    void run();
  };
  return (
    <Input
      type="text"
      autoComplete="off"
      value={text}
      maxLength={max}
      placeholder={strings.references.notePlaceholder}
      aria-label={label}
      data-cs-char-ref-note=""
      onChange={(event) => {
        const value = event.target.value;
        setField((current) => ({ ...current, draft: value }));
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        commit();
      }}
    />
  );
}

/**
 * Draw the references section.
 * @param props - the kind, the item, the project's roles of the kind, the asset files, the pickable images and the actions.
 * @returns the section.
 */
export function ReferencesBlock({
  kind,
  item,
  slice,
  views,
  choices,
  actions,
}: ReferencesBlockProps) {
  const [picking, setPicking] = useState(false);
  const [adding, setAdding] = useState<readonly string[] | null>(null);
  const [editingRoles, setEditingRoles] = useState(false);
  const groups = roleGroups(item, slice.roles, views);
  const roleOptions: SelectOption[] = slice.roles.map((role) => ({
    value: role.key,
    label: role.label,
  }));

  const optionsFor = (reference: ReferenceView): SelectOption[] =>
    slice.roles.some((role) => role.key === reference.role)
      ? roleOptions
      : [
          ...roleOptions,
          { value: reference.role, label: `${reference.role} ${strings.references.unknownRole}` },
        ];

  return (
    <Section
      title={strings.references.title}
      data-cs-char-references=""
      actions={
        <div className={styles.buttons}>
          <Button
            size="sm"
            variant="outline"
            data-cs-char-roles-edit=""
            onClick={() => {
              setEditingRoles(true);
            }}
          >
            {strings.references.editRoles}
          </Button>
          <Button
            size="sm"
            variant="outline"
            data-cs-char-add-refs=""
            onClick={() => {
              setPicking(true);
            }}
          >
            {strings.references.add}
          </Button>
        </div>
      }
    >
      {groups.length === 0 ? (
        <p className={styles.muted} data-cs-char-refs-empty="">
          {strings.references.empty}
        </p>
      ) : (
        <div className={styles.groups}>
          {groups.map((group) => (
            <div key={group.key} className={styles.group} data-cs-char-role={group.key}>
              <h4 className={styles.groupTitle}>
                {group.label}
                <span className={styles.groupCount}>{group.references.length}</span>
              </h4>
              <div className={styles.refGrid}>
                {group.references.map((reference) => {
                  const name = reference.view?.name ?? reference.asset;
                  return (
                    <div
                      key={reference.asset}
                      className={styles.ref}
                      data-cs-char-ref={reference.asset}
                    >
                      <MediaThumb
                        kind="image"
                        src={reference.view?.thumbUrl ?? null}
                        alt={reference.view === null ? strings.references.missing : name}
                        corner={
                          <IconButton
                            icon={<IconCloseOutlineRegular />}
                            label={strings.references.removeLabel(name)}
                            size="sm"
                            variant="outline"
                            data-cs-char-ref-remove=""
                            onClick={() => {
                              void actions.removeReference(item.id, item.name, reference.asset);
                            }}
                          />
                        }
                      />
                      <Select
                        size="sm"
                        fullWidth
                        value={reference.role}
                        options={optionsFor(reference)}
                        aria-label={strings.references.roleLabel(name)}
                        data-cs-char-ref-role=""
                        onChange={(role) => {
                          if (role === reference.role) return;
                          void actions.setReference(item.id, item.name, reference.asset, { role });
                        }}
                      />
                      <NoteInput
                        note={reference.note}
                        label={strings.references.noteLabel(name)}
                        max={kind.limits.referenceNoteChars}
                        onCommit={(note) =>
                          actions.setReference(item.id, item.name, reference.asset, { note })
                        }
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
      <MediaPickerDialog
        open={picking}
        title={strings.references.pickTitle}
        items={choices}
        multiple
        max={kind.limits.referencesPerCall}
        confirmLabel={strings.references.pickConfirm}
        onPick={(ids) => {
          setPicking(false);
          if (ids.length > 0) setAdding(ids);
        }}
        onClose={() => {
          setPicking(false);
        }}
      />
      {adding !== null && (
        <AddReferencesDialog
          assets={adding}
          roles={slice.roles}
          limits={kind.limits}
          onSubmit={(role, note) => actions.addReferences(item.id, item.name, adding, role, note)}
          onClose={() => {
            setAdding(null);
          }}
        />
      )}
      {editingRoles && (
        <RolesDialog
          roles={slice.roles}
          limits={kind.limits}
          onSubmit={actions.setRoles}
          onClose={() => {
            setEditingRoles(false);
          }}
        />
      )}
    </Section>
  );
}
