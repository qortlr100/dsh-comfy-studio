// The dialog that copies an item of one kind from another project: pick the project, read its
// items of the kind, pick one, and (optionally) give the copy another name.

import { Button, Input, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field, Select, Spinner } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import { useEffect, useRef, useState } from "react";
import type { ForeignItem, ProjectChoice, RefActions } from "./contract.ts";
import styles from "./Dialogs.module.css";
import type { KindDescriptor } from "./kinds.ts";
import { lengthOf, nameKey } from "./model.ts";
import { strings } from "./strings.ts";

export interface CopyDialogProps {
  kind: KindDescriptor;
  actions: Pick<RefActions, "projects" | "itemsOf">;
  /** The names the open project's items of the kind have now. */
  takenNames: readonly string[];
  /** Called to copy; `name` is null to keep the original name. Resolves with whether it worked. */
  onSubmit: (project: string, item: string, name: string | null) => Promise<boolean>;
  onClose: () => void;
}

/** What a read of the other projects is doing. */
type Load<T> = { phase: "loading" } | { phase: "failed" } | { phase: "ready"; value: T };

/**
 * Draw the dialog. Mount it while it is open: it reads the project list when it mounts.
 * @param props - the kind, the reads, the taken names and the callbacks.
 * @returns the dialog.
 */
export function CopyDialog({ kind, actions, takenNames, onSubmit, onClose }: CopyDialogProps) {
  const said = kind.strings.copy;
  const [projects, setProjects] = useState<Load<ProjectChoice[]>>({ phase: "loading" });
  const [project, setProject] = useState<string | null>(null);
  const [items, setItems] = useState<Load<ForeignItem[]> | null>(null);
  const [item, setItem] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  // The newest project read wins when the user picks again before the first answer.
  const reading = useRef(0);

  useEffect(() => {
    let live = true;
    const read = async (): Promise<void> => {
      const found = await actions.projects();
      if (live) {
        setProjects(found === null ? { phase: "failed" } : { phase: "ready", value: found });
      }
    };
    void read();
    return () => {
      live = false;
    };
  }, [actions]);

  const pickProject = (id: string): void => {
    setProject(id);
    setItem(null);
    setItems({ phase: "loading" });
    reading.current += 1;
    const mine = reading.current;
    const read = async (): Promise<void> => {
      const found = await actions.itemsOf(id);
      if (reading.current !== mine) return;
      setItems(found === null ? { phase: "failed" } : { phase: "ready", value: found });
    };
    void read();
  };

  const projectOptions: SelectOption[] =
    projects.phase === "ready"
      ? projects.value.map((choice) => ({ value: choice.id, label: choice.title }))
      : [];
  const itemList = items !== null && items.phase === "ready" ? items.value : [];
  const itemOptions: SelectOption[] = itemList.map((entry) => ({
    value: entry.id,
    label: entry.name,
    ...(entry.summary === "" ? {} : { description: entry.summary }),
  }));
  const chosen = itemList.find((entry) => entry.id === item);
  const trimmed = name.normalize("NFC").trim();
  const finalName = trimmed === "" ? (chosen?.name ?? "") : trimmed;
  const nameError =
    chosen === undefined
      ? null
      : lengthOf(finalName) > kind.limits.nameChars
        ? strings.profile.errorTooLong(kind.limits.nameChars)
        : takenNames.some((other) => nameKey(other) === nameKey(finalName))
          ? kind.strings.errorNameTaken
          : null;
  const ready = project !== null && chosen !== undefined && nameError === null;

  const submit = (): void => {
    if (!ready || busy) return;
    setBusy(true);
    const run = async (): Promise<void> => {
      const done = await onSubmit(project, chosen.id, trimmed === "" ? null : trimmed);
      setBusy(false);
      if (done) onClose();
    };
    void run();
  };

  const footer = (
    <div className={styles.footer}>
      <Button variant="outline" size="sm" onClick={onClose}>
        {strings.copyDialog.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={busy || !ready}
        data-cs-char-copy-submit=""
        onClick={submit}
      >
        {strings.copyDialog.submit}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title={strings.copyDialog.title}
      closeLabel={strings.copyDialog.close}
      footer={footer}
    >
      <fieldset className={styles.body} disabled={busy} data-cs-char-copy-dialog="">
        <Field label={strings.copyDialog.project}>
          {projects.phase === "loading" ? (
            <Spinner size={16} label={strings.copyDialog.loading} />
          ) : projects.phase === "failed" ? (
            <p className={styles.error} role="alert">
              {strings.copyDialog.failedProjects}
            </p>
          ) : projects.value.length === 0 ? (
            <p className={styles.hint} data-cs-char-copy-no-projects="">
              {strings.copyDialog.noProjects}
            </p>
          ) : (
            <Select
              fullWidth
              value={project}
              options={projectOptions}
              placeholder={strings.copyDialog.projectPlaceholder}
              aria-label={strings.copyDialog.project}
              data-cs-char-copy-project=""
              onChange={pickProject}
            />
          )}
        </Field>
        {items !== null && (
          <Field label={said.item}>
            {items.phase === "loading" ? (
              <Spinner size={16} label={strings.copyDialog.loading} />
            ) : items.phase === "failed" ? (
              <p className={styles.error} role="alert">
                {said.failedItems}
              </p>
            ) : items.value.length === 0 ? (
              <p className={styles.hint} data-cs-char-copy-no-characters="">
                {said.noItems}
              </p>
            ) : (
              <Select
                fullWidth
                value={item}
                options={itemOptions}
                placeholder={said.itemPlaceholder}
                aria-label={said.item}
                data-cs-char-copy-character=""
                onChange={setItem}
              />
            )}
          </Field>
        )}
        {chosen !== undefined && (
          <Field
            label={strings.copyDialog.name}
            htmlFor="cs-char-copy-name"
            hint={strings.copyDialog.nameHint}
            error={nameError}
          >
            <Input
              id="cs-char-copy-name"
              type="text"
              autoComplete="off"
              value={name}
              placeholder={chosen.name}
              data-cs-char-copy-name=""
              onChange={(event) => {
                setName(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                submit();
              }}
            />
          </Field>
        )}
      </fieldset>
    </Modal>
  );
}
