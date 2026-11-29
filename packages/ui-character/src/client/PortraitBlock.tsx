// The portrait of one character: the image, a button to change it through the media picker, and
// one to clear it.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { MediaPickerDialog, MediaThumb, Section } from "@cs/ui-kit";
import type { MediaPickerItem } from "@cs/ui-kit";
import type { CharacterItem } from "@cs/character/types";
import { useState } from "react";
import type { AssetView, CharacterActions } from "./contract.ts";
import styles from "./Detail.module.css";
import { strings } from "./strings.ts";

export interface PortraitBlockProps {
  item: CharacterItem;
  /** The portrait's file; null when the character has none or the state does not list it. */
  portrait: AssetView | null;
  /** The images the user can pick from. */
  choices: readonly MediaPickerItem[];
  actions: CharacterActions;
}

/**
 * Draw the portrait section.
 * @param props - the character, its portrait file, the pickable images and the actions.
 * @returns the section.
 */
export function PortraitBlock({ item, portrait, choices, actions }: PortraitBlockProps) {
  const [picking, setPicking] = useState(false);
  const has = item.portrait !== null;
  return (
    <Section
      title={strings.portrait.title}
      data-cs-char-portrait-section=""
      actions={
        <div className={styles.buttons}>
          <Button
            size="sm"
            variant="outline"
            data-cs-char-portrait-change=""
            onClick={() => {
              setPicking(true);
            }}
          >
            {has ? strings.portrait.change : strings.portrait.set}
          </Button>
          {has && (
            <Button
              size="sm"
              variant="outline"
              data-cs-char-portrait-clear=""
              onClick={() => {
                void actions.clearPortrait(item.id, item.name);
              }}
            >
              {strings.portrait.clear}
            </Button>
          )}
        </div>
      }
    >
      {has ? (
        <div className={styles.portrait} data-cs-char-portrait={String(item.portrait)}>
          <MediaThumb
            kind="image"
            src={portrait?.thumbUrl ?? null}
            alt={portrait?.name ?? item.name}
            fit="contain"
          />
        </div>
      ) : (
        <p className={styles.muted} data-cs-char-portrait-none="">
          {strings.portrait.none}
        </p>
      )}
      <MediaPickerDialog
        open={picking}
        title={strings.portrait.pickTitle}
        items={choices}
        onPick={(ids) => {
          setPicking(false);
          const [asset] = ids;
          if (asset !== undefined) void actions.setPortrait(item.id, item.name, asset);
        }}
        onClose={() => {
          setPicking(false);
        }}
      />
    </Section>
  );
}
