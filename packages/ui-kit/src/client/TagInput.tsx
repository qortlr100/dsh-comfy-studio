// A tag list you type into: chips for the tags, one input for the next one, and optionally a
// menu of suggestions. Spec: docs/DESIGN.md "TagInput".

import { IconCloseOutlineRegular, Menu, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import type { MenuEntry } from "@deepseek-ai/dsh-client-ui-primitives";
import { useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";
import { cx } from "./cx.ts";
import { strings } from "./strings.ts";
import styles from "./TagInput.module.css";
import { addTag, normalizeTag, removeTag } from "./tags.ts";

export interface TagInputProps {
  value: readonly string[];
  /** Called with the whole new list after a tag is added or removed. */
  onChange: (value: string[]) => void;
  /** Tags the user can pick from a menu under the field; the ones already in the list and the ones that do not contain the typed text are left out. */
  suggestions?: readonly string[];
  /** Shown while the list is empty. Default `strings.tagInput.placeholder`. */
  placeholder?: string;
  disabled?: boolean;
  /** The most tags the list holds; once reached, the input stops adding. */
  max?: number;
  id?: string;
  "aria-label"?: string;
  className?: string | undefined;
  /** Test handles and the like land on the root. */
  [key: `data-${string}`]: string | undefined;
}

/**
 * Draw a tag input: Enter or a comma adds the typed text, Backspace on an empty input removes the last tag.
 * @param props - the tags, the change callback and the options.
 * @returns the element.
 */
export function TagInput({
  value,
  onChange,
  suggestions = [],
  placeholder,
  disabled = false,
  max,
  id,
  "aria-label": ariaLabel,
  className,
  ...rest
}: TagInputProps) {
  const [draft, setDraft] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const full = max !== undefined && value.length >= max;

  const commit = (text: string): void => {
    const next = addTag(value, text, max);
    if (next.length !== value.length) onChange(next);
  };

  const closeMenu = (): void => {
    setMenuOpen(false);
  };

  const needle = draft.trim().toLowerCase();
  const entries: MenuEntry[] = suggestions
    .filter(
      (tag) =>
        !value.some((existing) => existing.toLowerCase() === tag.toLowerCase()) &&
        tag.toLowerCase().includes(needle),
    )
    .map((tag) => ({ id: tag, label: tag }));

  const onInputChange = (text: string): void => {
    setMenuOpen(true);
    if (!text.includes(",")) {
      setDraft(text);
      return;
    }
    // A comma ends a tag, also in the middle of pasted text: "a, b, c" adds a and b, keeps " c".
    const parts = text.split(",");
    const tail = parts.pop() ?? "";
    let next: string[] = [...value];
    for (const part of parts) next = addTag(next, part, max);
    if (next.length !== value.length) onChange(next);
    setDraft(tail.trimStart());
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (normalizeTag(draft) !== "") {
        commit(draft);
        setDraft("");
      }
    } else if (event.key === "Backspace" && draft === "" && value.length > 0) {
      const last = value[value.length - 1];
      if (last !== undefined) onChange(removeTag(value, last));
    } else if (event.key === "ArrowDown") {
      setMenuOpen(true);
    }
  };

  const onBoxMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
    if (disabled || event.target instanceof HTMLButtonElement) return;
    if (event.target !== inputRef.current) {
      event.preventDefault();
      inputRef.current?.focus();
    }
  };

  const box = (
    <div
      ref={boxRef}
      className={cx(styles.box, disabled && styles.disabled)}
      onMouseDown={onBoxMouseDown}
    >
      {value.map((tag) => (
        <span key={tag.toLowerCase()} className={styles.chip} data-cs-tag={tag}>
          <Tag tone="neutral" className={styles.tag}>
            <span className={styles.tagText}>{tag}</span>
            <button
              type="button"
              className={styles.remove}
              tabIndex={-1}
              disabled={disabled}
              aria-label={strings.tagInput.removeTag(tag)}
              data-cs-tag-remove={tag}
              onClick={() => {
                onChange(removeTag(value, tag));
                inputRef.current?.focus();
              }}
            >
              <IconCloseOutlineRegular size={10} />
            </button>
          </Tag>
        </span>
      ))}
      <input
        ref={inputRef}
        id={id}
        className={styles.input}
        type="text"
        autoComplete="off"
        value={draft}
        placeholder={value.length === 0 ? (placeholder ?? strings.tagInput.placeholder) : undefined}
        disabled={disabled}
        readOnly={full}
        aria-label={ariaLabel}
        onChange={(event) => {
          onInputChange(event.currentTarget.value);
        }}
        onFocus={() => {
          setMenuOpen(true);
        }}
        onKeyDown={onKeyDown}
      />
    </div>
  );

  return (
    <div className={cx(styles.root, className)} {...rest}>
      <Menu
        open={menuOpen && !disabled && !full && entries.length > 0}
        anchor={box}
        anchorRef={boxRef}
        items={entries}
        portal
        compact
        minWidthFromAnchor
        className={styles.menuRoot}
        onSelect={(tag) => {
          commit(tag);
          setDraft("");
        }}
        onClose={closeMenu}
      />
    </div>
  );
}
