// The choices of a select field, as a list of exact strings. A choice is written into the graph
// as it is, so nothing is trimmed, split or folded: `Model.safetensors` and `model.safetensors`
// are two choices, and a comma or a run of spaces is part of the text. (The tag input of the
// kit normalizes all of these; it is for tags.)

import { Button, IconCloseOutlineRegular, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { IconButton } from "@cs/ui-kit";
import { useState } from "react";
import styles from "./OptionsEditor.module.css";
import { addOption, removeOptionAt } from "./model.ts";
import { strings } from "./strings.ts";

export interface OptionsEditorProps {
  options: readonly string[];
  onChange: (next: readonly string[]) => void;
}

/**
 * Draw the choices and the row that adds one.
 * @param props - the choices and what to do with a changed list.
 * @returns the editor.
 */
export function OptionsEditor({ options, onChange }: OptionsEditorProps) {
  const [text, setText] = useState("");
  const added = addOption(options, text);

  const add = (): void => {
    if (added === null) return;
    onChange(added);
    setText("");
  };

  return (
    <div className={styles.root} data-cs-wf-field-options="">
      {options.length > 0 && (
        <ul className={styles.list}>
          {options.map((option, index) => (
            <li key={`${index}:${option}`} className={styles.item} data-cs-wf-field-option={index}>
              <span className={styles.text} data-cs-wf-field-option-text="">
                {option}
              </span>
              <IconButton
                size="sm"
                icon={<IconCloseOutlineRegular size={14} />}
                label={strings.fields.optionRemove(option)}
                data-cs-wf-field-option-remove=""
                onClick={() => {
                  onChange(removeOptionAt(options, index));
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <div className={styles.add}>
        <div className={styles.input}>
          <Input
            type="text"
            autoComplete="off"
            value={text}
            placeholder={strings.fields.optionsPlaceholder}
            aria-label={strings.fields.optionsLabel}
            data-cs-wf-field-option-input=""
            onChange={(event) => {
              setText(event.target.value);
            }}
            onKeyDown={(event) => {
              // Enter while a Korean syllable is being composed ends the composition, not the
              // entry.
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              add();
            }}
          />
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={added === null}
          data-cs-wf-field-option-add=""
          onClick={add}
        >
          {strings.fields.optionAdd}
        </Button>
      </div>
    </div>
  );
}
