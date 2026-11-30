// The form screen: add or edit one server. The fields live in this component (a typed secret
// stays here and goes to the request body, nothing else); the checks and the draft come from
// model.ts; the lock against a second request is in the actions, and this form only follows their
// busy flag (a save or delete locks every input; this form's own draft test locks its inputs but not cancel). A failed save keeps the
// form as typed. An answer that arrives after the form is gone is dropped.
// Test handles: `data-cs-servers="form"`, `data-cs-server-form="<id|new>"`, the inputs by id
// (`cs-server-name`, `cs-server-kind`, `cs-server-url`, `cs-server-volume-endpoint`, `-region`,
// `-bucket`, `cs-server-secret-<slot>`), `data-cs-server-field-error="<field>"`,
// `data-cs-server-secret-note="<slot>"`, `data-cs-server-secret-clear="<slot>"`,
// `data-cs-server-draft-test="running|ok|failed"`, `data-cs-server-failure="<code>"`,
// `data-cs-server-form-action="test|save|cancel"`.

import { Button, Input, SettingsSecretField } from "@deepseek-ai/dsh-client-ui-primitives";
import type { ComfyServerKind, SecretSlot, ServerView } from "@cs/comfy-servers/types";
import { Field, Select, Spinner } from "@cs/ui-kit";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { ActionBusy, Failure, FormState, ServersControl } from "./contract.ts";
import {
  buildDraft,
  changeKind,
  checkForm,
  devicesText,
  emptyForm,
  formOf,
  hasProblems,
  slotStates,
} from "./model.ts";
import type { AddressProblem, SlotState, VolumeFieldProblem } from "./model.ts";
import styles from "./ServerForm.module.css";
import { strings } from "./strings.ts";

export interface ServerFormProps {
  /** The server to edit as it is stored; null for a new one. */
  server: ServerView | null;
  /** Every registered server, for the name clash. */
  servers: readonly ServerView[];
  busy: ActionBusy;
  control: Pick<ServersControl, "save" | "testDraft">;
  /** Leave the form for the list. */
  onClose: () => void;
}

type DraftTest =
  | { phase: "running" }
  | { phase: "ok"; version: string | null; devices: string }
  | { phase: "failed"; message: string; detail: string | null };

/** The id of one of the form's inputs. */
function fieldId(name: string): string {
  return `cs-server-${name}`;
}

/**
 * @param field - which field, for the test handle.
 * @param text - the sentence, if there is a problem.
 * @returns the error line's content for a `Field`.
 */
function fieldError(field: string, text: string | undefined): ReactNode {
  return text === undefined ? undefined : <span data-cs-server-field-error={field}>{text}</span>;
}

/**
 * Draw one secret field with its state and what the form will do with the stored value.
 * @param props - the slot's state, the typed text and the callbacks.
 * @returns the field.
 */
function SecretField({
  kind,
  state,
  text,
  locked,
  problem,
  onEdit,
  onClear,
}: {
  kind: ComfyServerKind;
  state: SlotState;
  text: string;
  locked: boolean;
  problem: string | undefined;
  onEdit: (text: string) => void;
  onClear: (clear: boolean) => void;
}) {
  const label = strings.form.secretLabels[kind][state.slot] ?? state.slot;
  const form = strings.form;
  let note: string | undefined;
  if (state.dropped)
    note = state.required ? form.secretDroppedRequired : form.secretDroppedOptional;
  else if (state.clearing) note = form.secretWillClear;
  else if (state.stored) note = form.secretKeep;
  const hint = form.secretHints[kind][state.slot] ?? "";
  const stateLabel = state.carries
    ? form.secretStored
    : state.dropped
      ? form.secretUnused
      : form.secretNone;
  return (
    <div className={styles.secret} data-cs-server-secret-field={state.slot}>
      <SettingsSecretField
        id={fieldId(`secret-${state.slot}`)}
        label={label}
        hint={hint}
        text={text}
        disabled={locked || state.clearing}
        onEdit={onEdit}
        configured={state.carries}
        stateLabel={stateLabel}
      />
      {note !== undefined && (
        <p
          className={state.dropped ? styles.noteWarn : styles.note}
          data-cs-server-secret-note={state.slot}
        >
          {note}
        </p>
      )}
      {state.carries && !state.required && (
        <div>
          <Button
            variant="ghost"
            size="sm"
            disabled={locked}
            data-cs-server-secret-clear={state.slot}
            onClick={() => {
              onClear(!state.clearing);
            }}
          >
            {state.clearing ? form.secretClearUndo : form.secretClear}
          </Button>
        </div>
      )}
      {problem !== undefined && (
        <p
          className={styles.error}
          role="alert"
          data-cs-server-field-error={`secret-${state.slot}`}
        >
          {problem}
        </p>
      )}
    </div>
  );
}

/**
 * Draw the form.
 * @param props - the server, the registry's servers, the lock and the store's control.
 * @returns the screen.
 */
export function ServerForm({ server, servers, busy, control, onClose }: ServerFormProps) {
  const [form, setForm] = useState<FormState>(() =>
    server === null ? emptyForm() : formOf(server),
  );
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [test, setTest] = useState<DraftTest | null>(null);
  /** False once the form is gone: an answer that arrives later is dropped. */
  const alive = useRef(true);
  /** Bumped by every edit: a test answer for an older form is dropped. */
  const edits = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const testing = test?.phase === "running";
  // A save or a delete locks everything; this form's own draft test locks its inputs and its
  // buttons except cancel (a late answer is dropped), and shows only here.
  const writing = busy.op !== null;
  const locked = writing || testing;
  const copy = strings.form;
  const problems = checkForm(form, server, servers);
  const states = slotStates(server, form);
  // A message that waits for the first attempt is only "this is empty"; the rest shows at once.
  const shown = <P extends string>(problem: P | undefined): P | undefined =>
    problem === "required" && !tried ? undefined : problem;

  const edit = (next: FormState): void => {
    edits.current += 1;
    setForm(next);
    setTest(null);
    setFailure(null);
  };

  const nameProblem = shown(problems.name);
  const nameText =
    failure?.code === "name_taken"
      ? failure.message
      : nameProblem === undefined
        ? undefined
        : copy.nameProblems[nameProblem];
  const addressText = (problem: AddressProblem | undefined): string | undefined =>
    problem === undefined ? undefined : copy.addressProblems[problem];
  const baseProblem = shown(problems.baseUrl);
  const endpointProblem = shown(problems.endpoint);
  const volumeText = (problem: VolumeFieldProblem | undefined): string | undefined =>
    problem === undefined ? undefined : copy.volumeProblems[problem];
  const regionProblem = shown(problems.region);
  const bucketProblem = shown(problems.bucket);

  const send = async (): Promise<void> => {
    const outcome = await control.save(server?.id ?? null, buildDraft(form, server));
    if (!alive.current || outcome.status === "busy") return;
    if (outcome.status === "ok") onClose();
    else setFailure(outcome.failure);
  };

  const save = (): void => {
    setTried(true);
    if (hasProblems(problems) || locked) return;
    void send();
  };

  const runTest = (): void => {
    setTried(true);
    if (hasProblems(problems) || locked) return;
    const mine = edits.current;
    setTest({ phase: "running" });
    setFailure(null);
    const run = async (): Promise<void> => {
      const outcome = await control.testDraft(server?.id ?? null, buildDraft(form, server));
      if (!alive.current || mine !== edits.current) return;
      if (outcome.status === "busy") {
        // Another draft test is out (of a form that is gone): nothing was sent.
        setTest(null);
      } else if (outcome.status === "failed") {
        setTest({
          phase: "failed",
          message: outcome.failure.message,
          detail: outcome.failure.detail,
        });
      } else if (outcome.value.ok) {
        setTest({
          phase: "ok",
          version: outcome.value.version,
          devices: devicesText(outcome.value),
        });
      } else {
        setTest({ phase: "failed", message: outcome.value.message, detail: null });
      }
    };
    void run();
  };

  /** Enter in a single-line field saves, when the form can be saved. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.defaultPrevented) return;
    if (!(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    save();
  };

  const setSecret = (slot: SecretSlot, patch: Partial<FormState["secrets"][SecretSlot]>): void => {
    edit({ ...form, secrets: { ...form.secrets, [slot]: { ...form.secrets[slot], ...patch } } });
  };

  let testLine: ReactNode = null;
  if (test?.phase === "running") {
    testLine = (
      <div className={styles.testRunning} data-cs-server-draft-test="running">
        <Spinner size={14} label={copy.testing} />
        <span>{copy.testing}</span>
      </div>
    );
  } else if (test?.phase === "ok") {
    testLine = (
      <div className={styles.testOk} data-cs-server-draft-test="ok" role="status">
        {strings.list.testOk(test.version, test.devices)}
      </div>
    );
  } else if (test?.phase === "failed") {
    testLine = (
      <div className={styles.testFailed} data-cs-server-draft-test="failed" role="status">
        {strings.list.testFailed(test.message)}
        {test.detail !== null && <span className={styles.failureDetail}> {test.detail}</span>}
      </div>
    );
  }

  return (
    // Not a `<form>` element: a form with text fields and a password field that leaves the page
    // after a submit looks like a sign-up to a password manager, which then offers to save the
    // API key. Enter is handled here instead.
    <div
      className={styles.root}
      data-cs-servers="form"
      data-cs-server-form={server?.id ?? "new"}
      onKeyDown={onKeyDown}
    >
      <h4 className={styles.title}>
        {server === null ? copy.addTitle : copy.editTitle(server.name)}
      </h4>
      <fieldset className={styles.fields} disabled={locked}>
        <Field
          label={copy.name}
          htmlFor={fieldId("name")}
          required
          error={fieldError("name", nameText)}
        >
          <Input
            id={fieldId("name")}
            className={styles.input}
            value={form.name}
            placeholder={copy.namePlaceholder}
            autoComplete="off"
            aria-invalid={nameText !== undefined}
            onChange={(event) => {
              edit({ ...form, name: event.target.value });
            }}
          />
        </Field>
        <Field label={copy.kind} htmlFor={fieldId("kind")}>
          <Select
            id={fieldId("kind")}
            value={form.kind}
            options={strings.kindOptions(server?.kind ?? null)}
            fullWidth
            disabled={locked}
            onChange={(kind) => {
              edit(changeKind(form, kind));
            }}
          />
        </Field>
        <Field
          label={copy.address}
          htmlFor={fieldId("url")}
          required
          hint={copy.addressHints[form.kind]}
          error={fieldError("url", addressText(baseProblem))}
        >
          <Input
            id={fieldId("url")}
            className={styles.input}
            value={form.baseUrl}
            placeholder={copy.addressPlaceholder}
            autoComplete="off"
            aria-invalid={baseProblem !== undefined}
            spellCheck={false}
            onChange={(event) => {
              edit({ ...form, baseUrl: event.target.value });
            }}
          />
        </Field>
        {form.kind === "runpod" && (
          <div className={styles.group} data-cs-server-volume="">
            <h5 className={styles.groupTitle}>{copy.volumeTitle}</h5>
            <Field
              label={copy.volumeEndpoint}
              htmlFor={fieldId("volume-endpoint")}
              required
              hint={copy.volumeEndpointHint}
              error={fieldError("volume-endpoint", addressText(endpointProblem))}
            >
              <Input
                id={fieldId("volume-endpoint")}
                className={styles.input}
                value={form.endpoint}
                aria-invalid={endpointProblem !== undefined}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  edit({ ...form, endpoint: event.target.value });
                }}
              />
            </Field>
            <Field
              label={copy.volumeRegion}
              htmlFor={fieldId("volume-region")}
              required
              hint={copy.volumeRegionHint}
              error={fieldError("volume-region", volumeText(regionProblem))}
            >
              <Input
                id={fieldId("volume-region")}
                className={styles.input}
                value={form.region}
                aria-invalid={regionProblem !== undefined}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  edit({ ...form, region: event.target.value });
                }}
              />
            </Field>
            <Field
              label={copy.volumeBucket}
              htmlFor={fieldId("volume-bucket")}
              required
              error={fieldError("volume-bucket", volumeText(bucketProblem))}
            >
              <Input
                id={fieldId("volume-bucket")}
                className={styles.input}
                value={form.bucket}
                aria-invalid={bucketProblem !== undefined}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  edit({ ...form, bucket: event.target.value });
                }}
              />
            </Field>
          </div>
        )}
        {states.map((state) => {
          const input = form.secrets[state.slot];
          const problem = shown(problems.secrets[state.slot]);
          return (
            <SecretField
              key={`${form.kind}-${state.slot}`}
              kind={form.kind}
              state={state}
              text={input.text}
              locked={locked}
              problem={problem === undefined ? undefined : copy.secretProblems[problem]}
              onEdit={(text) => {
                setSecret(state.slot, { text, clear: false });
              }}
              onClear={(clear) => {
                setSecret(state.slot, { clear, text: "" });
              }}
            />
          );
        })}
      </fieldset>
      {testLine}
      {failure !== null && failure.code !== "name_taken" && (
        <div className={styles.failure} role="alert" data-cs-server-failure={failure.code}>
          <p className={styles.failureText}>{failure.message}</p>
          {failure.detail !== null && <p className={styles.failureDetail}>{failure.detail}</p>}
        </div>
      )}
      <div className={styles.actions}>
        <Button
          variant="outline"
          size="sm"
          type="button"
          disabled={locked}
          data-cs-server-form-action="test"
          onClick={runTest}
        >
          {testing ? copy.testing : copy.test}
        </Button>
        <span className={styles.spacer} />
        <Button
          variant="outline"
          size="sm"
          type="button"
          disabled={writing}
          data-cs-server-form-action="cancel"
          onClick={onClose}
        >
          {copy.cancel}
        </Button>
        <Button
          variant="primary"
          size="sm"
          type="button"
          disabled={locked}
          data-cs-server-form-action="save"
          onClick={save}
        >
          {busy.op === "save" ? copy.saving : copy.save}
        </Button>
      </div>
    </div>
  );
}
