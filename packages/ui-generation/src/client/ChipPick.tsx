// A multi-pick of the project's entities by name, drawn as pressable chips: the lineage a request
// cites (characters, locations, styles). Test handles: `data-cs-gen-pick="<group>"` on the box and
// `data-cs-gen-pick-item="<id>"` (with `aria-pressed`) on each chip.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import styles from "./Dialog.module.css";
import type { Named } from "./forms.ts";

export interface ChipPickProps {
  /** The test handle of the group, such as `speech-characters`. */
  group: string;
  label: string;
  hint?: string;
  items: readonly Named[];
  value: readonly string[];
  onChange: (value: string[]) => void;
}

/**
 * Draw the chips.
 * @param props - the entities, the picked ids and the change callback.
 * @returns the pick.
 */
export function ChipPick({ group, label, hint, items, value, onChange }: ChipPickProps) {
  return (
    <div className={styles.pick} data-cs-gen-pick={group}>
      <span className={styles.pickLabel}>{label}</span>
      <div className={styles.chips} role="group" aria-label={label}>
        {items.map((item) => {
          const on = value.includes(item.id);
          return (
            <Button
              key={item.id}
              size="sm"
              variant={on ? "primary" : "outline"}
              aria-pressed={on}
              data-cs-gen-pick-item={item.id}
              onClick={() => {
                onChange(on ? value.filter((id) => id !== item.id) : [...value, item.id]);
              }}
            >
              {item.name}
            </Button>
          );
        })}
      </div>
      {hint !== undefined && <p className={styles.hint}>{hint}</p>}
    </div>
  );
}
