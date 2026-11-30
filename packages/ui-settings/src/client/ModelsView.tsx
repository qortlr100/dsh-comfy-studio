// The model view of one server: a folder to pick and the file names the server lists for it, with
// a count and a box that filters as you type. Read-only. A kind that cannot list says so.
// Test handles: `data-cs-servers="models"`, `data-cs-models-folder` (the folder select),
// `data-cs-models-filter`, `data-cs-models-count`, `data-cs-models-file`, `data-cs-models-state=
// "loading|unsupported|failed|empty|nomatch|ready"`, `data-cs-models-back`, `data-cs-models-retry`.

import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import type { ServerView } from "@cs/comfy-servers/types";
import { Field, Select, Spinner } from "@cs/ui-kit";
import { useState } from "react";
import type { ModelsState, ServersControl } from "./contract.ts";
import { filterFiles } from "./model.ts";
import styles from "./ModelsView.module.css";
import { strings } from "./strings.ts";

export interface ModelsViewProps {
  server: ServerView;
  state: ModelsState;
  control: Pick<ServersControl, "pickFolder" | "openModels">;
  onBack: () => void;
}

/** The most file names drawn at once; a longer list is cut and says so. */
const DRAW_LIMIT = 1000;

/**
 * Draw the model view.
 * @param props - the server, the store's models state and the callbacks.
 * @returns the screen.
 */
export function ModelsView({ server, state, control, onBack }: ModelsViewProps) {
  const copy = strings.models;
  const [query, setQuery] = useState("");
  const files = state.result?.supported === true && state.result.ok ? state.result.files : null;
  const matching = files === null ? [] : filterFiles(files, query);
  const unsupported = state.result?.supported === false;
  const failedMessage =
    state.phase === "failed"
      ? (state.error ?? copy.failedRead)
      : state.result?.supported === true && !state.result.ok
        ? state.result.message
        : null;

  let body;
  let bodyState: string;
  if (state.phase === "loading" || state.phase === "idle") {
    bodyState = "loading";
    body = (
      <div className={styles.center}>
        <Spinner size={20} label={copy.loading} />
      </div>
    );
  } else if (unsupported) {
    bodyState = "unsupported";
    body = <p className={styles.note}>{copy.unsupported}</p>;
  } else if (failedMessage !== null) {
    bodyState = "failed";
    body = (
      <div className={styles.failed} role="alert">
        <p className={styles.failedText}>{copy.failed(failedMessage)}</p>
        <Button
          variant="outline"
          size="sm"
          data-cs-models-retry=""
          onClick={() => {
            control.openModels(server.id);
          }}
        >
          {copy.retry}
        </Button>
      </div>
    );
  } else if (files !== null && files.length === 0) {
    bodyState = "empty";
    body = <p className={styles.note}>{copy.empty}</p>;
  } else if (files !== null && matching.length === 0) {
    bodyState = "nomatch";
    body = <p className={styles.note}>{copy.noMatch}</p>;
  } else {
    bodyState = "ready";
    body = (
      <ul className={styles.files} aria-label={copy.listLabel}>
        {matching.slice(0, DRAW_LIMIT).map((file) => (
          <li key={file} className={styles.file} title={file} data-cs-models-file="">
            {file}
          </li>
        ))}
      </ul>
    );
  }

  const folders = state.folders ?? [];
  return (
    <div className={styles.root} data-cs-servers="models" data-cs-models-server={server.id}>
      <div className={styles.head}>
        <Button variant="ghost" size="sm" data-cs-models-back="" onClick={onBack}>
          {copy.back}
        </Button>
        <h4 className={styles.title}>{copy.title(server.name)}</h4>
      </div>
      <Field label={copy.folder} htmlFor="cs-models-folder">
        <Select
          id="cs-models-folder"
          value={state.folder}
          options={folders.map((folder) => ({ value: folder, label: folder }))}
          fullWidth
          disabled={folders.length === 0}
          data-cs-models-folder=""
          onChange={(folder) => {
            control.pickFolder(folder);
          }}
        />
      </Field>
      {files !== null && files.length > 0 && (
        <div className={styles.filterRow}>
          <Input
            className={styles.filter}
            value={query}
            placeholder={copy.filterPlaceholder}
            aria-label={copy.filter}
            data-cs-models-filter=""
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
          <span className={styles.count} data-cs-models-count="">
            {copy.count(matching.length, files.length)}
          </span>
        </div>
      )}
      <div data-cs-models-state={bodyState}>{body}</div>
      {matching.length > DRAW_LIMIT && <p className={styles.note}>{copy.cut(DRAW_LIMIT)}</p>}
    </div>
  );
}
