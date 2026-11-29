// A multi-line text input: dsh's input look on a native textarea, optionally growing with its text.
// Spec: docs/DESIGN.md "TextArea".

import {
  forwardRef,
  useCallback,
  useLayoutEffect,
  useRef,
  type FormEvent,
  type TextareaHTMLAttributes,
} from "react";
import { cx } from "./cx.ts";
import styles from "./TextArea.module.css";

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** Draws the border in the error colour and sets `aria-invalid`. */
  invalid?: boolean;
  /** A fixed-width font, for JSON and prompts. */
  mono?: boolean;
  /** Fit the height to the text: `rows` is the least, `maxRows` the most. */
  autoGrow?: boolean;
  /** The most rows `autoGrow` reaches before the text scrolls. Default 12. */
  maxRows?: number;
}

const HEIGHT_PROPERTY = "--cs-textarea-height";

function fit(element: HTMLTextAreaElement, maxRows: number): void {
  // Measure from the natural height, then pin the result in the part's own custom property.
  element.style.setProperty(HEIGHT_PROPERTY, "auto");
  const style = getComputedStyle(element);
  const lineHeight = Number.parseFloat(style.lineHeight);
  const chrome = element.offsetHeight - element.clientHeight;
  const wanted = element.scrollHeight + chrome;
  const limit = Number.isFinite(lineHeight)
    ? maxRows * lineHeight +
      Number.parseFloat(style.paddingTop) +
      Number.parseFloat(style.paddingBottom) +
      chrome
    : wanted;
  element.style.setProperty(HEIGHT_PROPERTY, `${String(Math.min(wanted, limit))}px`);
}

/**
 * Draw a multi-line input. It takes every native textarea attribute.
 * @param props - the native attributes and the look switches.
 * @param ref - the native textarea.
 * @returns the textarea.
 */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  {
    invalid = false,
    mono = false,
    autoGrow = false,
    maxRows = 12,
    className,
    rows,
    onInput,
    ...rest
  },
  forwarded,
) {
  const inner = useRef<HTMLTextAreaElement | null>(null);
  const setRef = useCallback(
    (element: HTMLTextAreaElement | null) => {
      inner.current = element;
      if (typeof forwarded === "function") forwarded(element);
      else if (forwarded !== null) forwarded.current = element;
    },
    [forwarded],
  );

  useLayoutEffect(() => {
    if (autoGrow && inner.current !== null) fit(inner.current, maxRows);
  }, [autoGrow, maxRows, rows, rest.value]);

  const handleInput = (event: FormEvent<HTMLTextAreaElement>): void => {
    if (autoGrow) fit(event.currentTarget, maxRows);
    onInput?.(event);
  };

  return (
    <textarea
      ref={setRef}
      className={cx(
        styles.textarea,
        mono && styles.mono,
        invalid && styles.invalid,
        autoGrow && styles.grow,
        className,
      )}
      rows={rows ?? 3}
      aria-invalid={invalid ? true : rest["aria-invalid"]}
      onInput={handleInput}
      {...rest}
    />
  );
});
