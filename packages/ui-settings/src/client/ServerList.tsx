// The list screen: the registered servers as rows (name, kind, address, whether the secrets are
// stored, the last connection test of this session) with their actions, the delete confirm, and
// the empty, loading and failed states.
// Test handles: `data-cs-servers="list"`, `data-cs-server="<id>"` with `data-cs-server-name`,
// `data-cs-server-kind`, `data-cs-server-url`, `data-cs-server-secrets="ok|missing"`,
// `data-cs-server-test-result="running|ok|failed"`, `data-cs-server-action="test|models|edit|remove"`,
// `data-cs-servers-add`, `data-cs-servers-empty`, `data-cs-servers-failed`, `data-cs-servers-retry`.

import { Button, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import { RUNNABLE_SERVER_KINDS, type ServerView } from "@cs/comfy-servers/types";
import { ConfirmDialog, EmptyState, Spinner } from "@cs/ui-kit";
import { useState } from "react";
import type { ActionBusy, Failure, ServersControl, ServersState, TestEntry } from "./contract.ts";
import { devicesText, rowSecrets } from "./model.ts";
import styles from "./ServerList.module.css";
import { strings } from "./strings.ts";

export interface ServerListProps {
  state: ServersState;
  busy: ActionBusy;
  control: Pick<ServersControl, "load" | "testStored" | "remove">;
  onAdd: () => void;
  onEdit: (server: ServerView) => void;
  onModels: (server: ServerView) => void;
}

/**
 * Draw the secrets of one server: stored or not, per slot of its kind.
 * @param props - the server.
 * @returns the line.
 */
function Secrets({ server }: { server: ServerView }) {
  const { secrets, missing } = rowSecrets(server);
  const single = secrets.length === 1;
  return (
    <div
      className={styles.secrets}
      data-cs-server-secrets={missing ? "missing" : "ok"}
      data-warn={missing ? "" : undefined}
    >
      {secrets.map(({ slot, stored, required }) => (
        <span
          key={slot}
          className={required && !stored ? styles.warn : styles.secret}
          data-cs-server-secret={slot}
          data-cs-server-secret-stored={stored ? "yes" : "no"}
        >
          {single
            ? stored
              ? strings.list.keyStored
              : strings.list.keyMissing
            : strings.list.slotState(slot, stored)}
        </span>
      ))}
    </div>
  );
}

/**
 * Draw the last connection test of one server.
 * @param props - the entry.
 * @returns the line.
 */
function TestLine({ entry }: { entry: TestEntry }) {
  if (entry.phase === "running") {
    return (
      <div className={styles.test} data-cs-server-test-result="running">
        <Spinner size={14} label={strings.list.testing} />
        <span>{strings.list.testing}</span>
      </div>
    );
  }
  if (entry.phase === "failed") {
    return (
      <div className={styles.testFailed} data-cs-server-test-result="failed" role="status">
        {strings.list.testFailed(entry.failure.message)}
      </div>
    );
  }
  const { result } = entry;
  return result.ok ? (
    <div className={styles.testOk} data-cs-server-test-result="ok" role="status">
      {strings.list.testOk(result.version, devicesText(result))}
    </div>
  ) : (
    <div className={styles.testFailed} data-cs-server-test-result="failed" role="status">
      {strings.list.testFailed(result.message)}
    </div>
  );
}

/**
 * Draw the list screen.
 * @param props - the store's state and the callbacks that change the screen.
 * @returns the screen.
 */
export function ServerList({ state, busy, control, onAdd, onEdit, onModels }: ServerListProps) {
  const [removing, setRemoving] = useState<ServerView | null>(null);
  const [removeFailure, setRemoveFailure] = useState<Failure | null>(null);
  const locked = busy.op !== null;

  const confirmRemove = (): void => {
    const target = removing;
    if (target === null) return;
    const answer = async (): Promise<void> => {
      const outcome = await control.remove(target.id);
      if (outcome.status === "busy") return;
      // A late answer is for the server that was asked about, not for whichever one is open now.
      if (outcome.status === "ok") {
        setRemoving((current) => (current?.id === target.id ? null : current));
      } else {
        setRemoveFailure(outcome.failure);
      }
    };
    void answer();
  };

  const cancelRemove = (): void => {
    if (busy.op === "delete") return;
    setRemoving(null);
    setRemoveFailure(null);
  };

  if (state.phase === "loading") {
    return (
      <div className={styles.center} data-cs-servers="list" data-cs-servers-loading="">
        <Spinner size={20} label={strings.list.loading} />
      </div>
    );
  }
  if (state.phase === "failed") {
    return (
      <div data-cs-servers="list" data-cs-servers-failed="">
        <EmptyState
          title={strings.list.failedTitle}
          description={state.error ?? undefined}
          variant="inline"
          action={
            <Button variant="outline" size="sm" data-cs-servers-retry="" onClick={control.load}>
              {strings.list.retry}
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className={styles.root} data-cs-servers="list">
      <p className={styles.lead}>{strings.lead}</p>
      <div className={styles.toolbar}>
        <Button variant="primary" size="sm" data-cs-servers-add="" onClick={onAdd}>
          {strings.list.add}
        </Button>
      </div>
      {state.error !== null && (
        <p className={styles.readError} role="alert" data-cs-servers-read-error="">
          {state.error}{" "}
          <Button variant="ghost" size="sm" data-cs-servers-retry="" onClick={control.load}>
            {strings.list.retry}
          </Button>
        </p>
      )}
      {state.servers.length === 0 ? (
        <div data-cs-servers-empty="">
          <EmptyState
            title={strings.list.emptyTitle}
            description={strings.list.emptyDescription}
            variant="inline"
          />
        </div>
      ) : (
        <ul className={styles.list} aria-label={strings.list.listLabel}>
          {state.servers.map((server) => {
            const entry = state.tests[server.id];
            const testing = entry?.phase === "running";
            const runnable = RUNNABLE_SERVER_KINDS.includes(server.kind);
            return (
              <li
                key={server.id}
                className={styles.row}
                data-cs-server={server.id}
                data-cs-server-name={server.name}
                data-cs-server-kind={server.kind}
                data-cs-server-runnable={runnable ? "yes" : "no"}
              >
                <div className={styles.head}>
                  <span className={styles.name}>{server.name}</span>
                  <Tag tone="neutral">{strings.kinds[server.kind]}</Tag>
                  {!runnable && <Tag tone="warning">{strings.list.notRunnable}</Tag>}
                </div>
                {!runnable && (
                  <div className={styles.notRunnable} data-cs-server-not-runnable="">
                    {strings.list.notRunnableHint}
                  </div>
                )}
                <div className={styles.url} title={server.base_url} data-cs-server-url="">
                  {server.base_url}
                </div>
                <Secrets server={server} />
                {entry !== undefined && <TestLine entry={entry} />}
                <div className={styles.actions}>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={testing}
                    data-cs-server-action="test"
                    onClick={() => {
                      void control.testStored(server.id);
                    }}
                  >
                    {strings.list.test}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    data-cs-server-action="models"
                    onClick={() => {
                      onModels(server);
                    }}
                  >
                    {strings.list.models}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={locked}
                    data-cs-server-action="edit"
                    onClick={() => {
                      onEdit(server);
                    }}
                  >
                    {strings.list.edit}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={locked}
                    data-cs-server-action="remove"
                    onClick={() => {
                      setRemoveFailure(null);
                      setRemoving(server);
                    }}
                  >
                    {strings.list.remove}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={removing !== null}
        title={strings.remove.title}
        description={removing === null ? "" : strings.remove.description(removing.name)}
        confirmLabel={strings.remove.confirm}
        cancelLabel={strings.remove.cancel}
        danger
        busy={busy.op === "delete"}
        onConfirm={confirmRemove}
        onCancel={cancelRemove}
      >
        {removeFailure !== null && (
          <p className={styles.dialogError} role="alert" data-cs-server-remove-failure="">
            {removeFailure.message}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
