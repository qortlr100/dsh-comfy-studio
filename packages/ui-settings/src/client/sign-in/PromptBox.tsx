// The question a running flow waits on: a choice (one button per option), a text, or a secret. A
// typed answer lives in the input element and in the request body, nowhere else: not in React
// state (a controlled input writes its value into the markup's `value` attribute), not in the
// store, not in a key, not in a title, not in a sentence. The input is not in a `<form>` (the
// browser would offer to save a password). It is emptied once the answer is sent, and a new
// question gets a new input.
// Test handles: `data-cs-sign-in-prompt="<kind>"`, `data-cs-sign-in-option="<option id>"`,
// `data-cs-sign-in-input`, `data-cs-sign-in-send`.

import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import type { WirePrompt } from "@cs/sign-in/types";
import { SIGN_IN_LIMITS } from "@cs/sign-in/types";
import { useRef, useState } from "react";
import { answerValue } from "./model.ts";
import styles from "./PromptBox.module.css";
import { signInStrings as copy } from "../strings.ts";

export interface PromptBoxProps {
  prompt: WirePrompt;
  /** An answer to this attempt is out. */
  busy: boolean;
  /** Send an answer; true when it is done with (the typed text may go). */
  onAnswer: (promptId: string, value: string) => Promise<boolean>;
}

/**
 * The input of a `text` or `secret` question and its send button. The typed text stays in the
 * element (an uncontrolled input): the state holds only whether there is something to send.
 * @param props - the prompt, whether an answer is out, and the callback that sends one.
 * @returns the entry row.
 */
function TypedEntry({ prompt, busy, onAnswer }: PromptBoxProps) {
  const element = useRef<HTMLInputElement | null>(null);
  const [ready, setReady] = useState(false);

  const send = (): void => {
    const input = element.current;
    if (input === null || busy) return;
    const value = answerValue(prompt.kind, input.value);
    if (value === null) return;
    const run = async (): Promise<void> => {
      const done = await onAnswer(prompt.id, value);
      // Emptied only when it still holds what was sent: the user may have typed on meanwhile.
      if (done && answerValue(prompt.kind, input.value) === value) {
        input.value = "";
        setReady(false);
      }
    };
    void run();
  };

  return (
    <div className={styles.entry}>
      <Input
        className={styles.input}
        type={prompt.kind === "secret" ? "password" : "text"}
        defaultValue=""
        placeholder={prompt.placeholder}
        aria-label={prompt.message}
        autoComplete="off"
        spellCheck={false}
        maxLength={SIGN_IN_LIMITS.answerChars}
        disabled={busy}
        data-cs-sign-in-input=""
        onChange={(event) => {
          element.current = event.currentTarget;
          setReady(answerValue(prompt.kind, event.currentTarget.value) !== null);
        }}
        onKeyDown={(event) => {
          element.current = event.currentTarget;
          if (event.key === "Enter") send();
        }}
      />
      <Button
        variant="primary"
        size="sm"
        disabled={busy || !ready}
        data-cs-sign-in-send=""
        onClick={send}
      >
        {copy.send}
      </Button>
    </div>
  );
}

/**
 * Draw the question and answer it.
 * @param props - the prompt, whether an answer is out, and the callback that sends one.
 * @returns the question.
 */
export function PromptBox({ prompt, busy, onAnswer }: PromptBoxProps) {
  return (
    <div className={styles.root} data-cs-sign-in-prompt={prompt.kind}>
      <p className={styles.message}>{prompt.message}</p>
      {prompt.kind === "select" ? (
        <div className={styles.options}>
          {(prompt.options ?? []).map((option) => (
            <Button
              key={option.id}
              variant="outline"
              size="sm"
              disabled={busy}
              title={option.description}
              data-cs-sign-in-option={option.id}
              onClick={() => {
                void onAnswer(prompt.id, option.id);
              }}
            >
              {option.label}
            </Button>
          ))}
        </div>
      ) : (
        // A new question starts with an empty input of its own (the prompt id is not a secret).
        <TypedEntry key={prompt.id} prompt={prompt} busy={busy} onAnswer={onAnswer} />
      )}
    </div>
  );
}
