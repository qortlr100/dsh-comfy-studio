// The dialog that edits the project's list of reference roles: rename, reorder, add and remove.
// An existing role keeps its key, so the references under it stay where they are.

import {
  Button,
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconCloseOutlineRegular,
  IconPlusOutlineRegular,
  Input,
  Modal,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { IconButton } from "@cs/ui-kit";
import { useState } from "react";
import type { RefRole, RoleRow } from "./contract.ts";
import styles from "./Dialogs.module.css";
import type { KindLimits } from "./kinds.ts";
import { lengthOf, unseenRoles } from "./model.ts";
import { strings } from "./strings.ts";

export interface RolesDialogProps {
  roles: readonly RefRole[];
  /** The limits of the roles' kind. */
  limits: KindLimits;
  /** Called with the whole new list; resolves with whether it worked. */
  onSubmit: (roles: readonly RoleRow[]) => Promise<boolean>;
  onClose: () => void;
}

/** One row of the editor, with an id of its own so a row keeps its input while others move. */
interface EditorRow extends RoleRow {
  readonly uid: number;
}

/**
 * @param row - a row of the editor.
 * @param limits - the limits of the roles' kind.
 * @returns the reason its label is refused, or null.
 */
function rowError(row: RoleRow, limits: KindLimits): string | null {
  const label = row.label.trim();
  if (label === "") return strings.rolesDialog.errorEmpty;
  if (lengthOf(label) > limits.roleLabelChars) {
    return strings.rolesDialog.errorTooLong(limits.roleLabelChars);
  }
  return null;
}

/**
 * Draw the dialog. Mount it while it is open: it starts afresh each time.
 * @param props - the current roles, their limits and the callbacks.
 * @returns the dialog.
 */
export function RolesDialog({ roles, limits, onSubmit, onClose }: RolesDialogProps) {
  const [nextUid, setNextUid] = useState(roles.length);
  const [rows, setRows] = useState<EditorRow[]>(
    roles.map((role, uid) => ({ key: role.key, label: role.label, uid })),
  );
  const [busy, setBusy] = useState(false);
  // The keys the editor knows: the roles it opened with and the ones merged in since. A role that
  // is new on the server (an agent's add_references made it) joins the list, so saving the whole
  // list does not drop it; a role the user removed here stays removed.
  const [seen, setSeen] = useState<string[]>(roles.map((role) => role.key));
  const [updated, setUpdated] = useState(false);
  const fresh = unseenRoles(roles, seen);
  if (fresh.length > 0) {
    setSeen([...seen, ...fresh.map((role) => role.key)]);
    setRows([
      ...rows,
      ...fresh.map((role, offset) => ({ key: role.key, label: role.label, uid: nextUid + offset })),
    ]);
    setNextUid(nextUid + fresh.length);
    setUpdated(true);
  }

  const move = (index: number, by: -1 | 1): void => {
    setRows((current) => {
      const target = index + by;
      const row = current[index];
      const other = current[target];
      if (row === undefined || other === undefined) return current;
      const next = [...current];
      next[index] = other;
      next[target] = row;
      return next;
    });
  };
  const tooMany = rows.length > limits.roles;
  const none = rows.length === 0;
  const invalid = tooMany || none || rows.some((row) => rowError(row, limits) !== null);

  const submit = (): void => {
    if (invalid || busy) return;
    setBusy(true);
    const run = async (): Promise<void> => {
      const done = await onSubmit(rows.map((row) => ({ key: row.key, label: row.label.trim() })));
      setBusy(false);
      if (done) onClose();
    };
    void run();
  };

  const footer = (
    <div className={styles.footer}>
      <Button variant="outline" size="sm" onClick={onClose}>
        {strings.rolesDialog.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={busy || invalid}
        data-cs-char-roles-submit=""
        onClick={submit}
      >
        {strings.rolesDialog.submit}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title={strings.rolesDialog.title}
      closeLabel={strings.rolesDialog.close}
      description={strings.rolesDialog.description}
      footer={footer}
    >
      <fieldset className={styles.body} disabled={busy} data-cs-char-roles-dialog="">
        {updated && (
          <p className={styles.hint} role="status" data-cs-char-roles-updated="">
            {strings.rolesDialog.updated}
          </p>
        )}
        <ul className={styles.roleList}>
          {rows.map((row, index) => {
            const error = rowError(row, limits);
            return (
              <li key={row.uid} className={styles.roleRow} data-cs-char-role-row="">
                <Input
                  type="text"
                  autoComplete="off"
                  value={row.label}
                  aria-label={strings.rolesDialog.label(index)}
                  aria-invalid={error !== null || undefined}
                  data-cs-char-role-label=""
                  onChange={(event) => {
                    const label = event.target.value;
                    setRows((current) =>
                      current.map((other) => (other.uid === row.uid ? { ...other, label } : other)),
                    );
                  }}
                />
                <IconButton
                  icon={<IconChevronUpOutlineRegular />}
                  label={strings.rolesDialog.up}
                  size="sm"
                  disabled={index === 0}
                  data-cs-char-role-up=""
                  onClick={() => {
                    move(index, -1);
                  }}
                />
                <IconButton
                  icon={<IconChevronDownOutlineRegular />}
                  label={strings.rolesDialog.down}
                  size="sm"
                  disabled={index === rows.length - 1}
                  data-cs-char-role-down=""
                  onClick={() => {
                    move(index, 1);
                  }}
                />
                <IconButton
                  icon={<IconCloseOutlineRegular />}
                  label={strings.rolesDialog.remove}
                  size="sm"
                  data-cs-char-role-remove=""
                  onClick={() => {
                    setRows((current) => current.filter((other) => other.uid !== row.uid));
                  }}
                />
              </li>
            );
          })}
        </ul>
        {tooMany && (
          <p className={styles.error} role="alert">
            {strings.rolesDialog.errorTooMany(limits.roles)}
          </p>
        )}
        {none && (
          <p className={styles.error} role="alert">
            {strings.rolesDialog.errorNone}
          </p>
        )}
        <div>
          <Button
            size="sm"
            variant="outline"
            icon={<IconPlusOutlineRegular />}
            data-cs-char-role-add=""
            onClick={() => {
              setRows((current) => [...current, { key: null, label: "", uid: nextUid }]);
              setNextUid(nextUid + 1);
            }}
          >
            {strings.rolesDialog.add}
          </Button>
        </div>
        <p className={styles.hint}>{strings.rolesDialog.keepsReferences}</p>
      </fieldset>
    </Modal>
  );
}
