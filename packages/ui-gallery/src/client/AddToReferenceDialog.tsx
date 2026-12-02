// Dialog for attaching an image asset as a reference to a character, location, or style.

import { Button, Input, Modal, SegmentedControl } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field, Select } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import { useState } from "react";
import type { AddReferenceInput, ReferenceKind, ReferenceTargets } from "./contract.ts";
import { REFERENCE_LIMITS, REFERENCE_ROLE_NEW } from "./ids.ts";
import styles from "./SendDialogs.module.css";
import { strings } from "./strings.ts";

export interface AddToReferenceDialogProps {
  assetId: string;
  targets: ReferenceTargets;
  onSubmit: (input: AddReferenceInput) => Promise<boolean>;
  onClose: () => void;
}

const KINDS: readonly ReferenceKind[] = ["character", "location", "style"];

function initialKind(targets: ReferenceTargets): ReferenceKind {
  return KINDS.find((kind) => targets[kind].items.length > 0) ?? "character";
}

/**
 * Draw the reference-target picker dialog; mount only while open.
 */
export function AddToReferenceDialog({
  assetId,
  targets,
  onSubmit,
  onClose,
}: AddToReferenceDialogProps) {
  const [kind, setKind] = useState<ReferenceKind>(() => initialKind(targets));
  const group = targets[kind];
  const [targetId, setTargetId] = useState<string>(() => group.items[0]?.id ?? "");
  const selectedTarget = group.items.find((item) => item.id === targetId) ?? group.items[0];
  const [roleChoice, setRoleChoice] = useState<string>(
    () => group.roles[0]?.key ?? REFERENCE_ROLE_NEW,
  );
  const [newRole, setNewRole] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const effectiveRoleChoice =
    roleChoice === REFERENCE_ROLE_NEW || group.roles.some((role) => role.key === roleChoice)
      ? roleChoice
      : (group.roles[0]?.key ?? REFERENCE_ROLE_NEW);

  const roleValue =
    effectiveRoleChoice === REFERENCE_ROLE_NEW ? newRole.trim() : effectiveRoleChoice;
  const trimmedNote = note.trim();

  const roleError =
    effectiveRoleChoice !== REFERENCE_ROLE_NEW
      ? null
      : roleValue === ""
        ? strings.referenceDialog.errorRole
        : roleValue.length > REFERENCE_LIMITS.roleLabelChars
          ? strings.referenceDialog.errorRoleLong(REFERENCE_LIMITS.roleLabelChars)
          : null;
  const noteError =
    trimmedNote.length > REFERENCE_LIMITS.noteChars
      ? strings.referenceDialog.errorNoteLong(REFERENCE_LIMITS.noteChars)
      : null;

  const invalid = selectedTarget === undefined || roleError !== null || noteError !== null;

  const targetOptions: SelectOption[] = group.items.map((item) => ({
    value: item.id,
    label: item.name,
  }));
  const roleOptions: SelectOption[] = [
    ...group.roles.map((role) => ({ value: role.key, label: role.label })),
    { value: REFERENCE_ROLE_NEW, label: strings.referenceDialog.roleNew },
  ];

  const onKindChange = (nextKind: ReferenceKind): void => {
    setKind(nextKind);
    const nextGroup = targets[nextKind];
    setTargetId(nextGroup.items[0]?.id ?? "");
    setRoleChoice(nextGroup.roles[0]?.key ?? REFERENCE_ROLE_NEW);
  };

  const submit = (): void => {
    if (invalid || busy || selectedTarget === undefined) return;
    setBusy(true);
    const run = async (): Promise<void> => {
      const done = await onSubmit({
        kind,
        targetId: selectedTarget.id,
        targetName: selectedTarget.name,
        assetId,
        role: roleValue,
        note: trimmedNote,
      });
      setBusy(false);
      if (done) onClose();
    };
    void run();
  };

  const footer = (
    <div className={styles.footer}>
      <Button variant="outline" size="sm" onClick={onClose}>
        {strings.referenceDialog.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={busy || invalid}
        data-cs-gallery-ref-submit=""
        onClick={submit}
      >
        {strings.referenceDialog.submit}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title={strings.referenceDialog.title}
      closeLabel={strings.referenceDialog.close}
      footer={footer}
    >
      <fieldset className={styles.body} disabled={busy} data-cs-gallery-ref-dialog="">
        <div data-cs-gallery-ref-kind="">
          <SegmentedControl
            id="cs-gallery-ref-kind"
            label={strings.referenceDialog.kindLabel}
            value={kind}
            options={KINDS.map((entry) => ({
              value: entry,
              label: strings.referenceDialog.kinds[entry],
            }))}
            onChange={onKindChange}
          />
        </div>
        {group.items.length === 0 ? (
          <p className={styles.empty}>
            {strings.referenceDialog.emptyTarget(strings.referenceDialog.kinds[kind])}
          </p>
        ) : (
          <>
            <Field label={strings.referenceDialog.target}>
              <Select
                fullWidth
                value={selectedTarget?.id ?? null}
                options={targetOptions}
                aria-label={strings.referenceDialog.target}
                data-cs-gallery-ref-target=""
                onChange={setTargetId}
              />
            </Field>
            <Field label={strings.referenceDialog.role}>
              <Select
                fullWidth
                value={effectiveRoleChoice}
                options={roleOptions}
                aria-label={strings.referenceDialog.role}
                data-cs-gallery-ref-role=""
                onChange={setRoleChoice}
              />
            </Field>
            {effectiveRoleChoice === REFERENCE_ROLE_NEW && (
              <Field
                label={strings.referenceDialog.newRoleLabel}
                htmlFor="cs-gallery-ref-new-role"
                error={newRole === "" ? null : roleError}
              >
                <Input
                  id="cs-gallery-ref-new-role"
                  type="text"
                  autoComplete="off"
                  placeholder={strings.referenceDialog.newRolePlaceholder}
                  value={newRole}
                  data-cs-gallery-ref-new-role=""
                  onChange={(event) => {
                    setNewRole(event.currentTarget.value);
                  }}
                />
              </Field>
            )}
            <Field
              label={strings.referenceDialog.note}
              htmlFor="cs-gallery-ref-note"
              error={noteError}
            >
              <Input
                id="cs-gallery-ref-note"
                type="text"
                autoComplete="off"
                placeholder={strings.referenceDialog.notePlaceholder}
                value={note}
                data-cs-gallery-ref-note=""
                onChange={(event) => {
                  setNote(event.currentTarget.value);
                }}
              />
            </Field>
          </>
        )}
      </fieldset>
    </Modal>
  );
}
