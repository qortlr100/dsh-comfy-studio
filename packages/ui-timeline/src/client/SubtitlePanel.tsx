// Inline timeline subtitle cue list & editor (`timeline.subtitle_set`, `timeline.subtitle_clear`).

import type { SubtitleCue } from "@cs/timeline/types";
import { ConfirmDialog, IconButton } from "@cs/ui-kit";
import { Button, IconCloseOutlineRegular, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { useRef, useState } from "react";
import { strings } from "./strings.ts";
import styles from "./SubtitlePanel.module.css";
import { roundTime } from "./timelines.ts";

export interface SubtitlePanelProps {
  readonly subtitles: readonly SubtitleCue[];
  readonly playheadSec: number;
  readonly onSave: (cues: readonly SubtitleCue[]) => Promise<boolean>;
  readonly onClear: () => Promise<boolean>;
  readonly onSeek: (seconds: number) => void;
  readonly onClose: () => void;
}

/** A draft row with a key of its own: React keeps the row (and its focused input) while times change. */
type DraftCue = SubtitleCue & { readonly key: number };

let lastCueKey = 0;

function keyed(cue: SubtitleCue): DraftCue {
  lastCueKey += 1;
  return { ...cue, key: lastCueKey };
}

function validateAndNormalizeCues(
  cues: readonly SubtitleCue[],
): { readonly cues: SubtitleCue[] } | { readonly error: string } {
  const normalized: SubtitleCue[] = [];
  for (const cue of cues) {
    const text = cue.text.trim();
    if (text === "") return { error: strings.subtitles.emptyTextError };
    if (
      !Number.isFinite(cue.start_sec) ||
      !Number.isFinite(cue.end_sec) ||
      cue.start_sec < 0 ||
      cue.end_sec <= cue.start_sec
    ) {
      return { error: strings.subtitles.invalidTime };
    }
    normalized.push({
      speaker: cue.speaker.trim(),
      text,
      start_sec: roundTime(cue.start_sec),
      end_sec: roundTime(cue.end_sec),
    });
  }
  normalized.sort((a, b) => a.start_sec - b.start_sec || a.end_sec - b.end_sec);
  return { cues: normalized };
}

export function SubtitlePanel({
  subtitles,
  playheadSec,
  onSave,
  onClear,
  onSeek,
  onClose,
}: SubtitlePanelProps) {
  const serverKey = JSON.stringify(subtitles);
  const [trackedServerKey, setTrackedServerKey] = useState(serverKey);
  const [draft, setDraft] = useState<DraftCue[]>(() => subtitles.map(keyed));
  const [dirty, setDirty] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  // Bumped by every edit, so a save that answers after newer edits does not overwrite them.
  const revisionRef = useRef(0);

  // A new server list replaces a clean draft only: unsaved edits (including ones made while a
  // save was pending) stay until the user saves them.
  if (trackedServerKey !== serverKey) {
    setTrackedServerKey(serverKey);
    if (!dirty) {
      setDraft(subtitles.map(keyed));
      setValidationError(null);
    }
  }

  const addCueAtPlayhead = (): void => {
    revisionRef.current += 1;
    const start = roundTime(Math.max(0, playheadSec));
    const end = roundTime(start + 2);
    setDraft((current) => [
      ...current,
      keyed({ speaker: "", text: "", start_sec: start, end_sec: end }),
    ]);
    setDirty(true);
    setValidationError(null);
  };

  const updateCue = (index: number, patch: Partial<SubtitleCue>): void => {
    revisionRef.current += 1;
    setDraft((current) => current.map((item, at) => (at === index ? { ...item, ...patch } : item)));
    setDirty(true);
    setValidationError(null);
  };

  const removeCue = (index: number): void => {
    revisionRef.current += 1;
    setDraft((current) => current.filter((_, at) => at !== index));
    setDirty(true);
    setValidationError(null);
  };

  const handleSave = (): void => {
    if (draft.length === 0) {
      setConfirmClear(true);
      return;
    }
    const checked = validateAndNormalizeCues(draft);
    if ("error" in checked) {
      setValidationError(checked.error);
      return;
    }
    setSaving(true);
    const submitted = revisionRef.current;
    void onSave(checked.cues)
      .then((ok) => {
        // Edits made while the save was pending stay in the draft, still marked unsaved.
        if (ok && revisionRef.current === submitted) {
          setDraft(checked.cues.map(keyed));
          setDirty(false);
          setValidationError(null);
        }
        return undefined;
      })
      .finally(() => {
        setSaving(false);
      });
  };

  const handleClearConfirmed = (): void => {
    setConfirmClear(false);
    setSaving(true);
    const submitted = revisionRef.current;
    void onClear()
      .then((ok) => {
        if (ok && revisionRef.current === submitted) {
          setDraft([]);
          setDirty(false);
          setValidationError(null);
        }
        return undefined;
      })
      .finally(() => {
        setSaving(false);
      });
  };

  return (
    <section
      className={styles.panel}
      aria-label={strings.subtitles.title}
      data-cs-timeline-subtitle-panel=""
    >
      <div className={styles.header}>
        <h3 className={styles.title}>{strings.subtitles.title}</h3>
        <div className={styles.headerActions}>
          {dirty && <span className={styles.dirtyHint}>{strings.subtitles.unsavedHint}</span>}
          <Button
            variant="outline"
            size="sm"
            data-cs-timeline-subtitle-add=""
            onClick={addCueAtPlayhead}
          >
            {strings.subtitles.addAtPlayhead}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={saving || (!dirty && draft.length === 0)}
            data-cs-timeline-subtitle-save=""
            onClick={handleSave}
          >
            {strings.subtitles.save}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={saving || (subtitles.length === 0 && draft.length === 0)}
            data-cs-timeline-subtitle-clear=""
            onClick={() => {
              setConfirmClear(true);
            }}
          >
            {strings.subtitles.clearAll}
          </Button>
          <IconButton
            icon={<IconCloseOutlineRegular size={16} />}
            label={strings.subtitles.close}
            size="sm"
            data-cs-timeline-subtitle-close=""
            onClick={onClose}
          />
        </div>
      </div>

      {validationError !== null && (
        <p className={styles.error} role="alert" data-cs-timeline-subtitle-error="">
          {validationError}
        </p>
      )}

      <div className={styles.list}>
        {draft.length === 0 ? (
          <p className={styles.empty} data-cs-timeline-subtitle-empty="">
            {strings.subtitles.empty}
          </p>
        ) : (
          draft.map((cue, index) => (
            <div key={cue.key} className={styles.row} data-cs-timeline-subtitle-row={String(index)}>
              <Input
                type="text"
                aria-label={strings.subtitles.speakerLabel}
                placeholder={strings.subtitles.speakerPlaceholder}
                value={cue.speaker}
                data-cs-timeline-subtitle-speaker={String(index)}
                onChange={(event) => {
                  updateCue(index, { speaker: event.currentTarget.value });
                }}
              />
              <input
                type="number"
                step={0.1}
                min={0}
                className={styles.numInput}
                aria-label={strings.subtitles.startLabel}
                value={cue.start_sec}
                data-cs-timeline-subtitle-start={String(index)}
                onChange={(event) => {
                  const val = Number(event.currentTarget.value);
                  if (Number.isFinite(val)) updateCue(index, { start_sec: val });
                }}
              />
              <input
                type="number"
                step={0.1}
                min={0}
                className={styles.numInput}
                aria-label={strings.subtitles.endLabel}
                value={cue.end_sec}
                data-cs-timeline-subtitle-end={String(index)}
                onChange={(event) => {
                  const val = Number(event.currentTarget.value);
                  if (Number.isFinite(val)) updateCue(index, { end_sec: val });
                }}
              />
              <Input
                type="text"
                aria-label={strings.subtitles.textLabel}
                placeholder={strings.subtitles.textPlaceholder}
                value={cue.text}
                data-cs-timeline-subtitle-text={String(index)}
                onChange={(event) => {
                  updateCue(index, { text: event.currentTarget.value });
                }}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  onSeek(cue.start_sec);
                }}
              >
                {strings.subtitles.seekCue}
              </Button>
              <IconButton
                icon={<IconCloseOutlineRegular size={14} />}
                label={strings.subtitles.removeCue}
                size="sm"
                data-cs-timeline-subtitle-remove={String(index)}
                onClick={() => {
                  removeCue(index);
                }}
              />
            </div>
          ))
        )}
      </div>

      <ConfirmDialog
        open={confirmClear}
        danger
        title={strings.subtitles.clearTitle}
        description={strings.subtitles.clearDescription}
        confirmLabel={strings.subtitles.clearConfirm}
        onConfirm={handleClearConfirmed}
        onCancel={() => {
          setConfirmClear(false);
        }}
      />
    </section>
  );
}
