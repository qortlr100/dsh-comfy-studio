// Showcase sections of the choice and action parts: Select, IconButton, ConfirmDialog.

import {
  Button,
  IconCopyOutlineRegular,
  IconPinOutlineRegular,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { ConfirmDialog, IconButton, Select } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import { useState } from "react";
import styles from "../Showcase.module.css";
import { SampleValue, ShowcaseSection } from "../ShowcaseSection.tsx";
import { strings } from "../strings.ts";

const text = strings.choice;

const LONG_OPTIONS: SelectOption[] = [
  ...["Juggernaut XL", "RealVis XL", "Pony Diffusion", "Animagine XL"].map((label) => ({
    value: label.toLowerCase().replaceAll(" ", "_"),
    label,
    group: text.longGroupA,
  })),
  ...["Flux Dev", "Flux Schnell", "Flux Kontext", "Flux Fill"].map((label) => ({
    value: label.toLowerCase().replaceAll(" ", "_"),
    label,
    group: text.longGroupB,
  })),
  ...["Qwen Image", "HiDream", "Chroma", "Lumina"].map((label) => ({
    value: label.toLowerCase().replaceAll(" ", "_"),
    label,
    group: text.longGroupC,
  })),
];

type Outcome = "none" | "confirmed" | "cancelled";

function SelectSections() {
  const [short, setShort] = useState<string | null>(null);
  const [long, setLong] = useState<string | null>(null);
  const [small, setSmall] = useState<string | null>("euler");
  return (
    <ShowcaseSection name="select" title="Select">
      <div className={styles.sample} data-cs-kit-sample="select-short">
        <Select
          data-cs-select="short"
          aria-label={text.shortLabel}
          placeholder={text.shortPlaceholder}
          value={short}
          onChange={setShort}
          options={text.shortOptions}
        />
        <SampleValue name="select-short">{short ?? "none"}</SampleValue>
      </div>
      <div className={styles.sample} data-cs-kit-sample="select-long">
        <Select
          data-cs-select="long"
          aria-label={text.longLabel}
          placeholder={text.longPlaceholder}
          value={long}
          onChange={setLong}
          options={LONG_OPTIONS}
        />
        <SampleValue name="select-long">{long ?? "none"}</SampleValue>
      </div>
      <div className={styles.sample} data-cs-kit-sample="select-small">
        <Select
          data-cs-select="small"
          aria-label={text.smallLabel}
          size="sm"
          value={small}
          onChange={setSmall}
          options={text.shortOptions}
        />
      </div>
      <div className={styles.sample} data-cs-kit-sample="select-disabled">
        <Select
          data-cs-select="disabled"
          aria-label={text.disabledLabel}
          disabled
          value={null}
          onChange={() => {}}
          options={text.shortOptions}
        />
      </div>
      <div className={styles.sample} data-cs-kit-sample="select-invalid">
        <Select
          data-cs-select="invalid"
          aria-label={text.invalidLabel}
          invalid
          value={null}
          onChange={() => {}}
          options={text.shortOptions}
        />
      </div>
    </ShowcaseSection>
  );
}

function IconButtonSections() {
  const [pinned, setPinned] = useState(false);
  return (
    <ShowcaseSection name="icon-button" title="IconButton">
      <div className={styles.sample}>
        <IconButton
          data-cs-icon-button="ghost"
          icon={<IconCopyOutlineRegular size={16} />}
          label={text.iconGhost}
        />
      </div>
      <div className={styles.sample}>
        <IconButton
          data-cs-icon-button="outline"
          variant="outline"
          icon={<IconCopyOutlineRegular size={16} />}
          label={text.iconOutline}
        />
      </div>
      <div className={styles.sample}>
        <IconButton
          data-cs-icon-button="toolbar"
          variant="toolbar"
          icon={<IconCopyOutlineRegular size={16} />}
          label={text.iconToolbar}
        />
      </div>
      <div className={styles.sample}>
        <IconButton
          data-cs-icon-button="small"
          size="sm"
          icon={<IconCopyOutlineRegular size={16} />}
          label={text.iconSmall}
        />
      </div>
      <div className={styles.sample} data-cs-kit-sample="icon-button-pressed">
        <IconButton
          data-cs-icon-button="pressed"
          pressed={pinned}
          icon={<IconPinOutlineRegular size={16} />}
          label={text.iconPressed}
          onClick={() => {
            setPinned((current) => !current);
          }}
        />
        <SampleValue name="icon-button-pressed">{String(pinned)}</SampleValue>
      </div>
      <div className={styles.sample}>
        <IconButton
          data-cs-icon-button="disabled"
          disabled
          icon={<IconCopyOutlineRegular size={16} />}
          label={text.iconDisabled}
        />
      </div>
    </ShowcaseSection>
  );
}

function ConfirmDialogSections() {
  const [open, setOpen] = useState<"normal" | "danger" | null>(null);
  const [outcome, setOutcome] = useState<Outcome>("none");
  const [family, setFamily] = useState<string | null>(null);
  const finish = (next: Outcome): void => {
    setOutcome(next);
    setOpen(null);
  };
  return (
    <ShowcaseSection name="confirm-dialog" title="ConfirmDialog">
      <div className={styles.sample} data-cs-kit-sample="confirm-dialog">
        <div>
          <Button
            data-cs-confirm-open="normal"
            onClick={() => {
              setOpen("normal");
            }}
          >
            {text.openConfirm}
          </Button>{" "}
          <Button
            data-cs-confirm-open="danger"
            onClick={() => {
              setOpen("danger");
            }}
          >
            {text.openDanger}
          </Button>
        </div>
        <SampleValue name="confirm-outcome">{outcome}</SampleValue>
        <SampleValue name="select-in-modal">{family ?? "none"}</SampleValue>
      </div>
      <ConfirmDialog
        open={open === "normal"}
        title={text.confirmTitle}
        description={text.confirmDescription}
        confirmLabel={text.confirmAccept}
        onConfirm={() => {
          finish("confirmed");
        }}
        onCancel={() => {
          finish("cancelled");
        }}
      >
        <Select
          data-cs-select="in-modal"
          aria-label={text.modalSelectPlaceholder}
          placeholder={text.modalSelectPlaceholder}
          value={family}
          onChange={setFamily}
          options={text.modalOptions}
          fullWidth
        />
      </ConfirmDialog>
      <ConfirmDialog
        open={open === "danger"}
        title={text.dangerTitle}
        description={text.dangerDescription}
        confirmLabel={text.dangerAccept}
        danger
        onConfirm={() => {
          finish("confirmed");
        }}
        onCancel={() => {
          finish("cancelled");
        }}
      />
    </ShowcaseSection>
  );
}

/**
 * Draw the choice and action parts with their states.
 * @returns the sections.
 */
export function ChoiceSections() {
  return (
    <>
      <SelectSections />
      <IconButtonSections />
      <ConfirmDialogSections />
    </>
  );
}
