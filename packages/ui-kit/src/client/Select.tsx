// A dropdown that picks one of a list: a trigger button drawn like dsh's Input, and dsh's Menu
// under it. Long lists get a search box. Spec: docs/DESIGN.md "Select".

import {
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  Menu,
  MenuGroup,
  MenuItemButton,
} from "@deepseek-ai/dsh-client-ui-primitives";
import type { MenuEntry } from "@deepseek-ai/dsh-client-ui-primitives";
import { useCallback, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./Select.module.css";
import { filterOptions, menuEntries } from "./select.ts";
import type { SelectOption } from "./select.ts";
import { strings } from "./strings.ts";

export type { SelectOption } from "./select.ts";

/** More options than this switch the search box on when `searchable` is `"auto"`. */
const AUTO_SEARCH_THRESHOLD = 8;

export interface SelectProps<T extends string = string> {
  /** The chosen option's value, or `null` for none. */
  value: T | null;
  onChange: (value: T) => void;
  options: readonly SelectOption<T>[];
  /** Shown while no option is chosen. Default `strings.select.placeholder`. */
  placeholder?: string;
  /** `"auto"` (default) shows the search box when there are more than 8 options. */
  searchable?: boolean | "auto";
  /** `md` is 36px high, `sm` 28px. Default `md`. */
  size?: "md" | "sm";
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
  "aria-label"?: string;
  className?: string | undefined;
  /** Fill the width of the parent. Default: the content's width, at least 120px. */
  fullWidth?: boolean;
  /** Test and tooling handles, put on the trigger button. */
  [dataAttribute: `data-${string}`]: string | undefined;
}

/** One option's text: the label, and under it the description when there is one. */
function optionContent(option: SelectOption, selected: boolean): ReactNode {
  return (
    <span className={styles.optionContent}>
      <span className={styles.optionText}>
        <span className={styles.optionLabel}>{option.label}</span>
        {option.description !== undefined && (
          <span className={styles.optionDescription}>{option.description}</span>
        )}
      </span>
      {selected && <IconCheckOutlineRegular aria-hidden="true" className={styles.check} />}
    </span>
  );
}

interface SearchListProps {
  options: readonly SelectOption[];
  value: string | null;
  onPick: (value: string) => void;
}

/**
 * The search box and the rows it filters, drawn inside the open menu. It lives only while the
 * menu is open, so the query starts empty each time.
 */
function SearchList({ options, value, onPick }: SearchListProps) {
  const [query, setQuery] = useState("");
  const shown = filterOptions(options, query);

  const row = (option: SelectOption): ReactNode => (
    <MenuItemButton
      key={option.value}
      disabled={option.disabled === true}
      onSelect={() => {
        onPick(option.value);
      }}
    >
      {optionContent(option, option.value === value)}
    </MenuItemButton>
  );

  // Rows of one group sit in one MenuGroup; rows without a group sit directly in the list.
  const body: ReactNode[] = [];
  let heading: { id: string; text: string } | null = null;
  let members: ReactNode[] = [];
  const closeGroup = (): void => {
    if (heading !== null) {
      body.push(
        <MenuGroup key={heading.id} label={heading.text}>
          {members}
        </MenuGroup>,
      );
    }
    heading = null;
    members = [];
  };
  for (const entry of menuEntries(shown)) {
    if (entry.kind === "group") {
      closeGroup();
      heading = { id: entry.id, text: entry.text };
    } else if (entry.option.group === undefined) {
      closeGroup();
      body.push(row(entry.option));
    } else {
      members.push(row(entry.option));
    }
  }
  closeGroup();

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // Enter picks the first enabled match; ArrowDown and ArrowUp are the menu's, which walks the rows.
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    const first = shown.find((option) => option.disabled !== true);
    if (first !== undefined) onPick(first.value);
  };

  return (
    <>
      <div className={styles.searchBox}>
        <input
          autoFocus
          className={styles.searchInput}
          type="text"
          role="searchbox"
          aria-label={strings.select.searchPlaceholder}
          placeholder={strings.select.searchPlaceholder}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          onKeyDown={onKeyDown}
          data-cs-select-search=""
        />
      </div>
      {body}
      {shown.length === 0 && (
        <div className={styles.noMatches} role="status" data-cs-select-empty="">
          {strings.select.noMatches}
        </div>
      )}
    </>
  );
}

/**
 * Draw a dropdown that picks one option.
 * @param props - the value, the options and how to draw the trigger.
 * @returns the trigger and, while open, its menu.
 */
export function Select<T extends string>({
  value,
  onChange,
  options,
  placeholder = strings.select.placeholder,
  searchable = "auto",
  size = "md",
  disabled = false,
  invalid = false,
  id,
  "aria-label": ariaLabel,
  className,
  fullWidth = false,
  ...rest
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setOpen(false);
  }, []);

  const showSearch = searchable === "auto" ? options.length > AUTO_SEARCH_THRESHOLD : searchable;
  const chosen = options.find((option) => option.value === value);

  const pick = (picked: string): void => {
    const option = options.find((candidate) => candidate.value === picked);
    if (option === undefined || option.disabled === true) return;
    setOpen(false);
    onChange(option.value);
  };

  // Without search the rows are plain data entries; dsh's Menu marks the selected one itself.
  const items: MenuEntry[] = showSearch
    ? []
    : menuEntries(options).map((entry): MenuEntry => {
        if (entry.kind === "group") return { type: "label", id: entry.id, text: entry.text };
        return {
          id: entry.option.value,
          label: optionContent(entry.option, false),
          disabled: entry.option.disabled === true,
        };
      });

  const trigger = (
    <button
      {...rest}
      ref={triggerRef}
      id={id}
      type="button"
      className={cx(
        styles.trigger,
        size === "sm" ? styles.sm : styles.md,
        invalid && styles.invalid,
        fullWidth && styles.fullWidth,
        className,
      )}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-invalid={invalid || undefined}
      onClick={() => {
        setOpen((current) => !current);
      }}
    >
      <span className={cx(styles.value, chosen === undefined && styles.placeholder)}>
        {chosen === undefined ? placeholder : chosen.label}
      </span>
      <IconChevronDownOutlineRegular aria-hidden="true" className={styles.chevron} size={16} />
    </button>
  );

  return (
    <Menu
      open={open}
      anchor={trigger}
      anchorRef={triggerRef}
      items={items}
      selectedId={value ?? undefined}
      onSelect={pick}
      onClose={close}
      portal
      minWidthFromAnchor
      className={cx(styles.root, fullWidth && styles.rootFull)}
      listClassName={styles.list}
    >
      {showSearch ? <SearchList options={options} value={value} onPick={pick} /> : null}
    </Menu>
  );
}
