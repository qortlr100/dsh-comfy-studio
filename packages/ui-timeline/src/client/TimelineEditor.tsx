// Multi-track timeline editor UI: synchronized top video/audio/subtitle viewer and bottom NLE track workspace.

import type { WireState } from "@cs/api/wire";
import { kindOfMime } from "@cs/asset/types";
import type { ProgressMap } from "@cs/ui-shell/service";
import { MIN_CLIP_SEC, MIN_VOLUME_DB, type Timeline } from "@cs/timeline/types";
import { ConfirmDialog, IconButton, MediaPickerDialog, Slider, cx } from "@cs/ui-kit";
import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CSSProperties,
  DragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";
import { AudioWaveform } from "./AudioWaveform.tsx";
import type { PlacedSoundClip, PlacedVideoClip, TimelineActions } from "./contract.ts";
import { useFilmstrips } from "./filmstrip.ts";
import {
  CS_ASSET_DRAG_MIME,
  CS_ASSET_KIND_DRAG_MIME,
  PLAYBACK_RATE_STORAGE_KEY,
  TRACK_HEIGHT_STORAGE_KEY,
} from "./ids.ts";
import { useTimelinePlayer } from "./player.ts";
import { useSoundPlayback } from "./sound-playback.ts";
import { strings } from "./strings.ts";
import { SubtitlePanel } from "./SubtitlePanel.tsx";
import styles from "./TimelineEditor.module.css";
import {
  activeSubtitlesAt,
  assetsById,
  candidateAssetsOfKind,
  clampClipTrimEnd,
  clampClipTrimStart,
  clampSoundTrimEnd,
  clampSoundTrimStart,
  coveredClips,
  exportStatusOf,
  placeClips,
  placeSounds,
  roundTime,
  rulerSteps,
  skipTarget,
  snapStart,
  soundTrackLabel,
  timecode,
  timelineTitle,
  topClipAt,
  trackGain,
  trackRows,
  videoTrackLabel,
} from "./timelines.ts";
import { clipStalled, trackClipPreload, useTrackClipPlayback } from "./track-clip-playback.ts";

export interface TimelineEditorProps {
  readonly projectId: string;
  readonly timeline: Timeline;
  readonly state: WireState;
  readonly progress: ProgressMap;
  readonly actions: TimelineActions;
  readonly focusRequest: {
    readonly seq: number;
    readonly clipId: string | null;
    readonly soundId: string | null;
  } | null;
  readonly onClearFocusRequest: () => void;
}

const GUTTER_PX = 168;
const NARROW_GUTTER_PX = 124;
const ROW_STEP_PX = 64;
const SNAP_PX = 8;
const DRAG_PX = 3;
const SKIP_SEC = 5;
const MIN_ZOOM_PX = 5;
const MAX_ZOOM_PX = 200;
const DEFAULT_ZOOM_PX = 40;
const MIN_VIEWER_HEIGHT = 150;
const MIN_TRACK_HEIGHT = 180;
const MAX_TRACK_HEIGHT = 560;
const RESIZE_STEP_PX = 16;
const PLAYBACK_RATES = [0.5, 1, 1.5, 2] as const;

type SelectedTarget =
  | { readonly kind: "clip"; readonly id: string }
  | { readonly kind: "sound"; readonly id: string }
  | null;

interface BlockDrag {
  readonly targetKind: "clip" | "sound";
  readonly mode: "move" | "trimStart" | "trimEnd";
  readonly id: string;
  readonly startX: number;
  readonly startY: number;
  readonly dx: number;
  readonly dy: number;
}

interface FloatingBox {
  readonly x: number;
  readonly y: number;
}

interface VolumePopoverState extends FloatingBox {
  readonly kind: "video" | "sound";
  readonly track: number;
  readonly db: number;
  readonly written: number;
}

/**
 * Record a volume popover's value through `timeline.volume`.
 * @param pending - the popover; nothing is written when it is null.
 * @param onlyUnwritten - write only a value the debounce has not written yet.
 */
function writeVolume(
  pending: VolumePopoverState | null,
  onlyUnwritten: boolean,
  timeline: Pick<Timeline, "id" | "sound_track_names">,
  videoTrackCount: number,
  actions: Pick<TimelineActions, "setVolume">,
): void {
  if (pending === null || (onlyUnwritten && pending.db === pending.written)) return;
  const label =
    pending.kind === "video"
      ? videoTrackLabel(pending.track, videoTrackCount)
      : soundTrackLabel(pending.track, timeline.sound_track_names);
  const target = pending.kind === "video" ? "video_track" : "sound";
  void actions.setVolume(timeline.id, target, pending.track, pending.db, label);
}

interface PickerPopoverState extends FloatingBox {
  readonly kind: "video" | "sound";
  readonly track: number;
  readonly atSec: number | null;
}

type TrackContextTarget =
  | { readonly kind: "clip"; readonly clip: PlacedVideoClip }
  | { readonly kind: "sound"; readonly sound: PlacedSoundClip }
  | { readonly kind: "videoTrack"; readonly track: number }
  | { readonly kind: "soundTrack"; readonly track: number }
  | { readonly kind: "videoLane"; readonly track: number; readonly atSec: number }
  | { readonly kind: "soundLane"; readonly track: number; readonly atSec: number };

const ICON_PATHS = {
  split:
    "M9 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12",
  delete: "M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14",
  replace: "M3 12a9 9 0 0 1 15.3-6.4L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.3 6.4L3 16M3 21v-5h5",
  fullscreen: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  skipBack: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5",
  skipForward: "M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5",
  add: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6 6 18",
  sound: "M11 5 6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14",
  soundOff: "M11 5 6 9H2v6h4l5 4zM22 9l-6 6M16 9l6 6",
  layers: "M12 3 2 8l10 5 10-5zM2 16l10 5 10-5M2 12l10 5 10-5",
  volume: "M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4",
  subtitles:
    "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm3 9h4m4 0h2m-10-4h2m4 0h4",
  export: "M12 3v12M7 10l5 5 5-5M5 21h14",
  up: "m18 15-6-6-6 6",
  down: "m6 9 6 6 6-6",
} as const;

function TimelineIcon({ name }: { readonly name: keyof typeof ICON_PATHS }) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

function readLocalNumber(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeLocalNumber(key: string, value: number): void {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Ignore storage denial in private mode.
  }
}

function readPlaybackRate(): number {
  try {
    const raw = window.sessionStorage.getItem(PLAYBACK_RATE_STORAGE_KEY);
    if (raw === null) return 1;
    const num = Number(raw);
    return PLAYBACK_RATES.find((rate) => rate === num) ?? 1;
  } catch {
    return 1;
  }
}

function writePlaybackRate(rate: number): void {
  try {
    window.sessionStorage.setItem(PLAYBACK_RATE_STORAGE_KEY, String(rate));
  } catch {
    // Ignore storage denial.
  }
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

function capturePointer(event: ReactPointerEvent<HTMLElement>): void {
  try {
    event.currentTarget.setPointerCapture(event.pointerId);
  } catch {
    // Some headless/virtual tests dispatch pointer events without active pointer ids.
  }
}

function releasePointer(event: ReactPointerEvent<HTMLElement>): void {
  try {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  } catch {
    // Ignore release error.
  }
}

function nearestRowTrack(
  tops: readonly { readonly track: number; readonly top: number }[],
  fromTrack: number,
  dy: number,
): number {
  const origin = tops.find((row) => row.track === fromTrack)?.top ?? 0;
  const targetTop = origin + dy;
  let bestTrack = fromTrack;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const row of tops) {
    const dist = Math.abs(row.top - targetTop);
    const better = dy > 0 ? dist <= bestDist : dist < bestDist;
    if (better) {
      bestDist = dist;
      bestTrack = row.track;
    }
  }
  return bestTrack;
}

function clampFloatingPosition(
  clientX: number,
  clientY: number,
  width = 240,
  height = 260,
): FloatingBox {
  if (typeof window === "undefined") return { x: clientX, y: clientY };
  const x = Math.max(8, Math.min(clientX, window.innerWidth - width - 8));
  const y = Math.max(8, Math.min(clientY, window.innerHeight - height - 8));
  return { x, y };
}

function cssVars(vars: Readonly<Record<`--cs-${string}`, string>>): CSSProperties {
  return vars;
}

function assetKindFromTransfer(
  transfer: DataTransfer,
  assetId: string,
  state: WireState,
): "video" | "audio" | "other" {
  const rawKind = transfer.getData(CS_ASSET_KIND_DRAG_MIME).trim().toLowerCase();
  if (rawKind === "video" || rawKind.startsWith("video/")) return "video";
  if (rawKind === "audio" || rawKind.startsWith("audio/")) return "audio";
  const asset = assetsById(state).get(assetId);
  if (asset === undefined) return "other";
  const kind = kindOfMime(asset.mime);
  return kind === "video" || kind === "audio" ? kind : "other";
}

export function TimelineEditor({
  timeline,
  state,
  progress,
  actions,
  focusRequest,
  onClearFocusRequest,
}: TimelineEditorProps) {
  const [measuredVideo, setMeasuredVideo] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [measuredAudio, setMeasuredAudio] = useState<ReadonlyMap<string, number>>(() => new Map());

  const placedClips = useMemo(
    () => placeClips(state, timeline, measuredVideo),
    [state, timeline, measuredVideo],
  );
  const placedSounds = useMemo(
    () => placeSounds(state, timeline, measuredAudio),
    [state, timeline, measuredAudio],
  );
  const { clips, tracks: videoTrackCount, end: videoEnd } = placedClips;
  const { sounds, tracks: soundTrackCount, end: soundEnd } = placedSounds;
  // The lanes show every block, sounds past the last clip included.
  const span = Math.max(videoEnd, soundEnd);
  // Playback ends where the export does: `timeline.export` cuts the mix at the video's end
  // (`mixSounds` in @cs/timeline's ffmpeg-export.ts), so a longer sound is not previewed past it.
  // A timeline with sounds only (which cannot be exported yet) still plays through its sounds.
  const playEnd = videoEnd > 0 ? videoEnd : soundEnd;
  const covered = useMemo(() => coveredClips(clips), [clips]);
  const videoCandidates = useMemo(() => candidateAssetsOfKind(state, "video"), [state]);
  const audioCandidates = useMemo(() => candidateAssetsOfKind(state, "audio"), [state]);

  const videoUrls = useMemo(
    () =>
      Array.from(new Set(clips.flatMap((clip) => (clip.assetUrl === null ? [] : [clip.assetUrl])))),
    [clips],
  );
  const strips = useFilmstrips(videoUrls);

  const [playbackRate, setPlaybackRate] = useState<number>(readPlaybackRate);
  const [selected, setSelected] = useState<SelectedTarget>(null);
  const [handledFocusSeq, setHandledFocusSeq] = useState<number | null>(null);
  const [dropNotice, setDropNotice] = useState<string | null>(null);

  const frameRef = useRef<HTMLDivElement>(null);
  const soundBoxRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const editPanelRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const shownClipRef = useRef<string | null>(null);
  const gutterWidthRef = useRef(GUTTER_PX);

  const player = useTimelinePlayer(timeline.id, playEnd, playbackRate, () => {
    const activeClip = shownClipRef.current;
    if (activeClip === null) return false;
    const element = frameRef.current?.querySelector<HTMLVideoElement>(
      `video[data-cs-track-clip="${activeClip}"]`,
    );
    return clipStalled(element);
  });

  const topClip = topClipAt(clips, player.position);
  useEffect(() => {
    shownClipRef.current = topClip?.clip ?? null;
  }, [topClip]);

  // Apply one-shot clip/sound focus when opened from canvas/chat/history cards.
  const requestAppliesHere = focusRequest !== null && handledFocusSeq !== focusRequest.seq;
  if (requestAppliesHere) {
    setHandledFocusSeq(focusRequest.seq);
    if (focusRequest.clipId !== null && clips.some((c) => c.clip === focusRequest.clipId)) {
      setSelected({ kind: "clip", id: focusRequest.clipId });
    } else if (
      focusRequest.soundId !== null &&
      sounds.some((s) => s.sound === focusRequest.soundId)
    ) {
      setSelected({ kind: "sound", id: focusRequest.soundId });
    }
  }

  const seekPlayer = player.seek;
  useEffect(() => {
    if (focusRequest === null || handledFocusSeq !== focusRequest.seq) return undefined;
    const rafId = requestAnimationFrame(() => {
      if (focusRequest.clipId !== null) {
        const target = clips.find((c) => c.clip === focusRequest.clipId);
        if (target !== undefined) seekPlayer(target.startSec);
      } else if (focusRequest.soundId !== null) {
        const target = sounds.find((s) => s.sound === focusRequest.soundId);
        if (target !== undefined) seekPlayer(target.startSec);
      }
      onClearFocusRequest();
    });
    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [focusRequest, handledFocusSeq, clips, sounds, seekPlayer, onClearFocusRequest]);

  // Selection clears cleanly if the underlying item was deleted or undone.
  const selectedClip =
    selected?.kind === "clip" ? clips.find((c) => c.clip === selected.id) : undefined;
  const selectedSound =
    selected?.kind === "sound" ? sounds.find((s) => s.sound === selected.id) : undefined;

  const [volumePopover, setVolumePopover] = useState<VolumePopoverState | null>(null);
  const [pickerPopover, setPickerPopover] = useState<PickerPopoverState | null>(null);
  const [toolPopover, setToolPopover] = useState<"add" | "layers" | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    readonly target: TrackContextTarget;
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const [renamingSoundTrack, setRenamingSoundTrack] = useState<{
    readonly track: number;
    readonly name: string;
  } | null>(null);
  const [subtitlesOpen, setSubtitlesOpen] = useState(false);
  const [replacingClipId, setReplacingClipId] = useState<string | null>(null);
  const [burnSubtitles, setBurnSubtitles] = useState(false);
  const [exportSubmitting, setExportSubmitting] = useState(false);
  const [confirmTrackRemove, setConfirmTrackRemove] = useState<{
    readonly kind: "video" | "sound";
    readonly track: number;
    readonly name: string;
  } | null>(null);

  const [blockDrag, setBlockDrag] = useState<BlockDrag | null>(null);
  const [dragHoverTarget, setDragHoverTarget] = useState<string | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [userZoomPx, setUserZoomPx] = useState<number | null>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [trackHeight, setTrackHeight] = useState<number | null>(() =>
    readLocalNumber(TRACK_HEIGHT_STORAGE_KEY),
  );
  const [resizeDrag, setResizeDrag] = useState<{
    readonly startY: number;
    readonly startHeight: number;
  } | null>(null);

  const volumeRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const toolMenuRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null || typeof ResizeObserver !== "function") return undefined;
    const measure = (): void => {
      gutterWidthRef.current = window.innerWidth <= 767 ? NARROW_GUTTER_PX : GUTTER_PX;
      setViewportWidth(Math.max(0, scroller.clientWidth - gutterWidthRef.current - 40));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => {
      observer.disconnect();
    };
  }, []);

  const px = useMemo(() => {
    if (userZoomPx !== null) return userZoomPx;
    if (viewportWidth <= 0 || span <= 0) return DEFAULT_ZOOM_PX;
    return Math.round(Math.max(MIN_ZOOM_PX, Math.min(MAX_ZOOM_PX, viewportWidth / span)));
  }, [userZoomPx, viewportWidth, span]);

  const laneWidth = Math.max(span * px + 100, 320);

  const mutedVideoTracks = timeline.muted_video_tracks;
  const mutedSoundTracks = timeline.muted_sound_tracks;

  const volumeDbOf = (kind: "video" | "sound", track: number): number => {
    if (volumePopover?.kind === kind && volumePopover.track === track) {
      return volumePopover.db;
    }
    const list = kind === "video" ? timeline.video_track_volumes : timeline.sound_track_volumes;
    return list[track] ?? 0;
  };

  useTrackClipPlayback(
    frameRef,
    clips,
    player.position,
    player.playing,
    playbackRate,
    topClip?.clip ?? null,
    (track) => trackGain(volumeDbOf("video", track)),
  );

  const soundGains = useMemo(
    () =>
      Array.from({ length: soundTrackCount }, (_, track) => {
        const db =
          volumePopover?.kind === "sound" && volumePopover.track === track
            ? volumePopover.db
            : (timeline.sound_track_volumes[track] ?? 0);
        return trackGain(db);
      }),
    [soundTrackCount, timeline.sound_track_volumes, volumePopover],
  );

  // Sounds hold with the picture while the visible video buffers, then resume in step with it.
  useSoundPlayback(
    soundBoxRef,
    sounds,
    player.position,
    player.playing && !player.stalled,
    playbackRate,
    soundGains,
  );

  // Debounce / auto-commit volume slider writes (covers range `.fill()` as well as pointer/key drag).
  useEffect(() => {
    if (volumePopover === null || volumePopover.db === volumePopover.written) return undefined;
    const snapshot = volumePopover;
    const timer = setTimeout(() => {
      setVolumePopover((current) =>
        current !== null &&
        current.kind === snapshot.kind &&
        current.track === snapshot.track &&
        current.db === snapshot.db
          ? { ...current, written: snapshot.db }
          : current,
      );
      writeVolume(snapshot, false, timeline, videoTrackCount, actions);
    }, 180);
    return () => {
      clearTimeout(timer);
    };
  }, [volumePopover, actions, timeline, videoTrackCount]);

  // Dismiss open floating popovers / context menu on outside pointer press or Escape.
  useEffect(() => {
    if (
      volumePopover === null &&
      pickerPopover === null &&
      toolPopover === null &&
      contextMenu === null
    ) {
      return undefined;
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (volumePopover !== null && !volumeRef.current?.contains(target)) {
        // Dismissal cancels the debounce, so the last value is written here.
        writeVolume(volumePopover, true, timeline, videoTrackCount, actions);
        setVolumePopover(null);
      }
      if (pickerPopover !== null && !pickerRef.current?.contains(target)) {
        setPickerPopover(null);
      }
      if (toolPopover !== null && !toolMenuRef.current?.contains(target)) {
        setToolPopover(null);
      }
      if (contextMenu !== null && !contextMenuRef.current?.contains(target)) {
        setContextMenu(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      writeVolume(volumePopover, true, timeline, videoTrackCount, actions);
      setVolumePopover(null);
      setPickerPopover(null);
      setToolPopover(null);
      setContextMenu(null);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [volumePopover, pickerPopover, toolPopover, contextMenu, timeline, videoTrackCount, actions]);

  useEffect(() => {
    if (dropNotice === null) return undefined;
    const timer = setTimeout(() => {
      setDropNotice(null);
    }, 4000);
    return () => {
      clearTimeout(timer);
    };
  }, [dropNotice]);

  const orderedRows = useMemo(
    () => trackRows(timeline.track_order, videoTrackCount, soundTrackCount),
    [timeline.track_order, videoTrackCount, soundTrackCount],
  );
  const rowTops = useMemo(
    () => orderedRows.map((row, index) => ({ ...row, top: index * ROW_STEP_PX })),
    [orderedRows],
  );
  const videoRowTops = useMemo(() => rowTops.filter((row) => row.kind === "video"), [rowTops]);
  const soundRowTops = useMemo(() => rowTops.filter((row) => row.kind === "sound"), [rowTops]);

  const exportStatus = useMemo(
    () => exportStatusOf(timeline.id, clips, state, exportSubmitting),
    [timeline.id, clips, state, exportSubmitting],
  );
  const runningProgress =
    exportStatus.recordId !== null ? progress[exportStatus.recordId] : undefined;

  const activeSubtitles = useMemo(
    () => activeSubtitlesAt(timeline.subtitles, player.position),
    [timeline.subtitles, player.position],
  );

  // Compute snap targets & live drag offsets.
  const snapToleranceSec = SNAP_PX / px;
  const movedStartOf = (
    block: { readonly startSec: number; readonly seconds: number },
    id: string,
    dxPx: number,
  ): number => {
    if (Math.abs(dxPx) <= DRAG_PX) return block.startSec;
    const edges: number[] = [0, player.position];
    for (const otherClip of clips) {
      if (otherClip.clip === id) continue;
      edges.push(otherClip.startSec, otherClip.endSec);
    }
    for (const otherSound of sounds) {
      if (otherSound.sound === id) continue;
      edges.push(otherSound.startSec, otherSound.endSec);
    }
    const raw = Math.max(0, block.startSec + dxPx / px);
    return snapStart(raw, block.seconds, edges, snapToleranceSec);
  };

  // Splittable check for toolbar & shortcut.
  const canSplitClip = (clip: PlacedVideoClip | undefined): clip is PlacedVideoClip => {
    if (clip === undefined || clip.status !== "ready") return false;
    if (
      player.position <= clip.startSec + MIN_CLIP_SEC ||
      player.position >= clip.endSec - MIN_CLIP_SEC
    ) {
      return false;
    }
    const atSec = roundTime(clip.inSec + (player.position - clip.startSec));
    return atSec > clip.inSec + 0.05 && atSec < clip.outSec - 0.05;
  };

  const canSplitSound = (sound: PlacedSoundClip | undefined): sound is PlacedSoundClip => {
    if (sound === undefined) return false;
    if (
      player.position <= sound.startSec + MIN_CLIP_SEC ||
      player.position >= sound.endSec - MIN_CLIP_SEC
    ) {
      return false;
    }
    const atSec = roundTime(sound.inSec + (player.position - sound.startSec));
    return atSec > sound.inSec + 0.05 && atSec < sound.outSec - 0.05;
  };

  const splitTargetSound = canSplitSound(selectedSound) ? selectedSound : undefined;
  const splitTargetClip =
    selectedSound !== undefined
      ? undefined
      : canSplitClip(selectedClip ?? topClip)
        ? (selectedClip ?? topClip)
        : undefined;

  const triggerSplit = (): void => {
    if (splitTargetSound !== undefined) {
      const atSec = roundTime(
        splitTargetSound.inSec + (player.position - splitTargetSound.startSec),
      );
      void actions.splitSound(
        splitTargetSound.sound,
        atSec,
        splitTargetSound.name,
        player.position,
      );
      return;
    }
    if (splitTargetClip !== undefined) {
      const atSec = roundTime(splitTargetClip.inSec + (player.position - splitTargetClip.startSec));
      void actions.splitClip(
        splitTargetClip.clip,
        atSec,
        videoTrackLabel(splitTargetClip.track, videoTrackCount),
        player.position,
      );
    }
  };

  const triggerDeleteSelected = (): void => {
    if (selectedSound !== undefined) {
      void actions.removeSound(selectedSound.sound, selectedSound.name).then((ok) => {
        if (ok) setSelected(null);
        return undefined;
      });
      return;
    }
    if (selectedClip !== undefined) {
      void actions
        .removeClip(selectedClip.clip, videoTrackLabel(selectedClip.track, videoTrackCount))
        .then((ok) => {
          if (ok) setSelected(null);
          return undefined;
        });
    }
  };

  // Stale records & replacement candidates across selection or timeline.
  const staleAcceptIds = useMemo(() => {
    const ids = new Set<string>();
    if (
      selectedClip?.acceptStaleRecordId !== undefined &&
      selectedClip.acceptStaleRecordId !== null
    ) {
      ids.add(selectedClip.acceptStaleRecordId);
    } else if (
      selectedSound?.acceptStaleRecordId !== undefined &&
      selectedSound.acceptStaleRecordId !== null
    ) {
      ids.add(selectedSound.acceptStaleRecordId);
    } else {
      for (const clip of clips) {
        if (clip.acceptStaleRecordId !== null) ids.add(clip.acceptStaleRecordId);
      }
      for (const sound of sounds) {
        if (sound.acceptStaleRecordId !== null) ids.add(sound.acceptStaleRecordId);
      }
    }
    return Array.from(ids);
  }, [selectedClip, selectedSound, clips, sounds]);

  const anySuperseded = selectedClip?.superseded === true || clips.some((clip) => clip.superseded);

  const cycleRate = (): void => {
    const next = PLAYBACK_RATES.find((rate) => rate > playbackRate) ?? PLAYBACK_RATES[0];
    setPlaybackRate(next);
    writePlaybackRate(next);
  };

  const toggleFullscreen = (): void => {
    const element = frameRef.current;
    if (element === null) return;
    const change =
      document.fullscreenElement === element
        ? document.exitFullscreen()
        : element.requestFullscreen();
    void change.catch(() => undefined);
  };

  const seekFromRulerPointer = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect();
    const nextSec = Math.max(0, (event.clientX - rect.left) / px);
    player.seek(Math.min(playEnd, nextSec));
  };

  const commitClipDrag = (clip: PlacedVideoClip, drag: BlockDrag): void => {
    const moved = Math.abs(drag.dx) > DRAG_PX || Math.abs(drag.dy) > DRAG_PX;
    if (!moved) {
      if (drag.mode === "move") {
        setSelected({ kind: "clip", id: clip.clip });
        rootRef.current?.focus();
      }
      return;
    }
    if (drag.mode === "move") {
      const startSec = roundTime(movedStartOf(clip, clip.clip, drag.dx));
      const targetTrack = nearestRowTrack(videoRowTops, clip.track, drag.dy);
      if (targetTrack === clip.track && startSec === roundTime(clip.startSec)) return;
      void actions
        .moveClip(
          clip.clip,
          startSec,
          videoTrackLabel(targetTrack, videoTrackCount),
          targetTrack === clip.track ? undefined : targetTrack,
        )
        .then((ok) => {
          if (ok) setSelected({ kind: "clip", id: clip.clip });
          return undefined;
        });
      return;
    }

    const trackClips = clips.filter((other) => other.track === clip.track);
    const deltaSec = drag.dx / px;
    const inSec =
      drag.mode === "trimStart" ? clampClipTrimStart(clip, deltaSec, trackClips) : clip.rawIn;
    const outSec =
      drag.mode === "trimEnd" ? clampClipTrimEnd(clip, deltaSec, trackClips) : clip.rawOut;
    void actions.trimClip(clip.clip, inSec, outSec, videoTrackLabel(clip.track, videoTrackCount));
  };

  const commitSoundDrag = (sound: PlacedSoundClip, drag: BlockDrag): void => {
    const moved = Math.abs(drag.dx) > DRAG_PX || Math.abs(drag.dy) > DRAG_PX;
    if (!moved) {
      if (drag.mode === "move") {
        setSelected({ kind: "sound", id: sound.sound });
        rootRef.current?.focus();
      }
      return;
    }
    if (drag.mode === "move") {
      const startSec = roundTime(movedStartOf(sound, sound.sound, drag.dx));
      const targetTrack = nearestRowTrack(soundRowTops, sound.track, drag.dy);
      if (targetTrack === sound.track && startSec === roundTime(sound.startSec)) return;
      void actions
        .moveSound(
          sound.sound,
          startSec,
          sound.name,
          soundTrackLabel(targetTrack, timeline.sound_track_names),
          targetTrack === sound.track ? undefined : targetTrack,
        )
        .then((ok) => {
          if (ok) setSelected({ kind: "sound", id: sound.sound });
          return undefined;
        });
      return;
    }

    const deltaSec = drag.dx / px;
    const inSec = drag.mode === "trimStart" ? clampSoundTrimStart(sound, deltaSec) : sound.rawIn;
    const outSec = drag.mode === "trimEnd" ? clampSoundTrimEnd(sound, deltaSec) : sound.rawOut;
    void actions.trimSound(sound.sound, inSec, outSec, sound.name);
  };

  const liveVideoGeometry = (
    clip: PlacedVideoClip,
    activeDrag: BlockDrag | null,
  ): {
    readonly leftPx: number;
    readonly widthPx: number;
    readonly dxPx: number;
    readonly dyPx: number;
  } => {
    let leftPx = clip.startSec * px;
    let widthPx = clip.seconds * px;
    let dxPx = 0;
    let dyPx = 0;
    if (activeDrag?.mode === "move") {
      dxPx = (movedStartOf(clip, clip.clip, activeDrag.dx) - clip.startSec) * px;
      dyPx = activeDrag.dy;
    } else if (activeDrag?.mode === "trimStart") {
      const trackClips = clips.filter((other) => other.track === clip.track);
      const nextIn = clampClipTrimStart(clip, activeDrag.dx / px, trackClips);
      const shiftSec = nextIn - clip.inSec;
      leftPx += shiftSec * px;
      widthPx = Math.max(4, (clip.outSec - nextIn) * px);
    } else if (activeDrag?.mode === "trimEnd") {
      const trackClips = clips.filter((other) => other.track === clip.track);
      const nextOut = clampClipTrimEnd(clip, activeDrag.dx / px, trackClips);
      widthPx = Math.max(4, (nextOut - clip.inSec) * px);
    }
    return { leftPx, widthPx, dxPx, dyPx };
  };

  const liveSoundGeometry = (
    sound: PlacedSoundClip,
    activeDrag: BlockDrag | null,
  ): {
    readonly leftPx: number;
    readonly widthPx: number;
    readonly dxPx: number;
    readonly dyPx: number;
  } => {
    let leftPx = sound.startSec * px;
    let widthPx = sound.seconds * px;
    let dxPx = 0;
    let dyPx = 0;
    if (activeDrag?.mode === "move") {
      dxPx = (movedStartOf(sound, sound.sound, activeDrag.dx) - sound.startSec) * px;
      dyPx = activeDrag.dy;
    } else if (activeDrag?.mode === "trimStart") {
      const nextIn = clampSoundTrimStart(sound, activeDrag.dx / px);
      const shiftSec = nextIn - sound.inSec;
      leftPx += shiftSec * px;
      widthPx = Math.max(4, (sound.outSec - nextIn) * px);
    } else if (activeDrag?.mode === "trimEnd") {
      const nextOut = clampSoundTrimEnd(sound, activeDrag.dx / px);
      widthPx = Math.max(4, (nextOut - sound.inSec) * px);
    }
    return { leftPx, widthPx, dxPx, dyPx };
  };

  const onEditorKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (isEditableEventTarget(event.target)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (event.key === " " && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      if (player.playing) player.pause();
      else player.play();
      return;
    }
    const lower = event.key.toLowerCase();
    if (lower === "j") {
      event.preventDefault();
      player.skip(-SKIP_SEC);
      return;
    }
    if (lower === "l") {
      event.preventDefault();
      player.skip(SKIP_SEC);
      return;
    }
    if (
      (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
      !(event.target instanceof HTMLButtonElement)
    ) {
      event.preventDefault();
      const step = event.shiftKey ? 1 : 0.1;
      player.seek(skipTarget(player.position, event.key === "ArrowLeft" ? -step : step, playEnd));
      return;
    }
    if (lower === "s" && !event.shiftKey) {
      if (splitTargetSound !== undefined || splitTargetClip !== undefined) {
        event.preventDefault();
        triggerSplit();
      }
      return;
    }
    if (
      (event.key === "Delete" || event.key === "Backspace") &&
      (selectedSound !== undefined || selectedClip !== undefined)
    ) {
      event.preventDefault();
      triggerDeleteSelected();
    }
  };

  const dropOnVideoLane = (event: DragEvent<HTMLDivElement>, track: number): void => {
    setDragHoverTarget(null);
    const rect = event.currentTarget.getBoundingClientRect();
    const atSec = roundTime(Math.max(0, (event.clientX - rect.left) / px));
    const trackName = videoTrackLabel(track, videoTrackCount);

    const draggedId = event.dataTransfer.getData(CS_ASSET_DRAG_MIME);
    if (draggedId !== "") {
      event.preventDefault();
      event.stopPropagation();
      const kind = assetKindFromTransfer(event.dataTransfer, draggedId, state);
      if (kind !== "video") {
        setDropNotice(strings.tracks.dropVideoOnly);
        return;
      }
      void actions.addClip(timeline.id, draggedId, track, atSec, trackName);
      return;
    }

    const droppedFile = event.dataTransfer.files[0];
    if (droppedFile !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      if (!droppedFile.type.toLowerCase().startsWith("video/")) {
        setDropNotice(strings.tracks.dropVideoOnly);
        return;
      }
      void actions.uploadAndAdd(droppedFile, {
        timelineId: timeline.id,
        timelineName: timelineTitle(timeline),
        kind: "video",
        track,
        trackName,
        startSec: atSec,
      });
    }
  };

  const dropOnSoundLane = (event: DragEvent<HTMLDivElement>, track: number): void => {
    setDragHoverTarget(null);
    const rect = event.currentTarget.getBoundingClientRect();
    const atSec = roundTime(Math.max(0, (event.clientX - rect.left) / px));
    const trackName = soundTrackLabel(track, timeline.sound_track_names);

    const draggedId = event.dataTransfer.getData(CS_ASSET_DRAG_MIME);
    if (draggedId !== "") {
      event.preventDefault();
      event.stopPropagation();
      const kind = assetKindFromTransfer(event.dataTransfer, draggedId, state);
      if (kind !== "audio") {
        setDropNotice(strings.tracks.dropAudioOnly);
        return;
      }
      void actions.addSound(timeline.id, draggedId, atSec, track);
      return;
    }

    const droppedFile = event.dataTransfer.files[0];
    if (droppedFile !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      if (!droppedFile.type.toLowerCase().startsWith("audio/")) {
        setDropNotice(strings.tracks.dropAudioOnly);
        return;
      }
      void actions.uploadAndAdd(droppedFile, {
        timelineId: timeline.id,
        timelineName: timelineTitle(timeline),
        kind: "sound",
        track,
        trackName,
        startSec: atSec,
      });
    }
  };

  const requestVideoTrackDelete = (track: number): void => {
    const trackName = videoTrackLabel(track, videoTrackCount);
    const hasClips = clips.some((clip) => clip.track === track);
    if (!hasClips) {
      void actions.removeVideoTrack(timeline.id, track, trackName);
      return;
    }
    setConfirmTrackRemove({ kind: "video", track, name: trackName });
  };

  const requestSoundTrackDelete = (track: number): void => {
    const trackName = soundTrackLabel(track, timeline.sound_track_names);
    const hasSounds = sounds.some((sound) => sound.track === track);
    if (!hasSounds) {
      void actions.removeSoundTrack(timeline.id, track, trackName);
      return;
    }
    setConfirmTrackRemove({ kind: "sound", track, name: trackName });
  };

  const openPickerFor = (
    kind: "video" | "sound",
    track: number,
    anchorEvent: ReactMouseEvent<HTMLElement>,
    atSec: number | null,
  ): void => {
    const rect = anchorEvent.currentTarget.getBoundingClientRect();
    const pos = clampFloatingPosition(rect.right + 6, rect.top, 240, 260);
    writeVolume(volumePopover, true, timeline, videoTrackCount, actions);
    setVolumePopover(null);
    setToolPopover(null);
    setContextMenu(null);
    setPickerPopover({ kind, track, atSec, x: pos.x, y: pos.y });
  };

  const openVolumeFor = (
    kind: "video" | "sound",
    track: number,
    anchorEvent: ReactMouseEvent<HTMLElement>,
  ): void => {
    const rect = anchorEvent.currentTarget.getBoundingClientRect();
    const pos = clampFloatingPosition(rect.right + 6, rect.top, 230, 120);
    const currentDb =
      (kind === "video" ? timeline.video_track_volumes : timeline.sound_track_volumes)[track] ?? 0;
    setPickerPopover(null);
    setToolPopover(null);
    setContextMenu(null);
    writeVolume(volumePopover, true, timeline, videoTrackCount, actions);
    setVolumePopover({ kind, track, db: currentDb, written: currentDb, x: pos.x, y: pos.y });
  };

  const nextTrackAddAt = (kind: "video" | "sound", track: number): number => {
    if (pickerPopover?.atSec !== null && pickerPopover?.atSec !== undefined) {
      return pickerPopover.atSec;
    }
    const items =
      kind === "video"
        ? clips.filter((clip) => clip.track === track)
        : sounds.filter((sound) => sound.track === track);
    if (items.length === 0) return roundTime(player.position);
    return roundTime(Math.max(...items.map((item) => item.endSec)));
  };

  const steps = rulerSteps(px);
  const tickCount = Math.floor(laneWidth / px / steps.tick) + 1;
  const tickTimes = Array.from({ length: tickCount }, (_, index) => index * steps.tick);

  const editPanelStyle =
    trackHeight === null
      ? undefined
      : cssVars({ "--cs-tl-track-height": `${String(trackHeight)}px` });
  const gridStyle = cssVars({ "--cs-tl-lane-width": `${String(laneWidth)}px` });
  const currentGutter =
    typeof window !== "undefined" && window.innerWidth <= 767 ? NARROW_GUTTER_PX : GUTTER_PX;
  const playheadStyle = cssVars({
    "--cs-tl-playhead-left": `${String(currentGutter + player.position * px)}px`,
  });

  const canPlay = clips.some((clip) => clip.status === "ready") || sounds.length > 0;
  const exportButtonDisabled =
    exportStatus.disabledReason !== null || exportStatus.state === "running";

  const renderContextMenuItems = (target: TrackContextTarget): ReactNode[] => {
    if (target.kind === "clip") {
      const { clip } = target;
      return [
        <button
          key="split"
          type="button"
          className={styles.menuItem}
          disabled={!canSplitClip(clip)}
          onClick={() => {
            setContextMenu(null);
            const atSec = roundTime(clip.inSec + (player.position - clip.startSec));
            void actions.splitClip(
              clip.clip,
              atSec,
              videoTrackLabel(clip.track, videoTrackCount),
              player.position,
            );
          }}
        >
          {strings.tracks.menuSplit}
        </button>,
        <button
          key="replace"
          type="button"
          className={styles.menuItem}
          onClick={() => {
            setContextMenu(null);
            setReplacingClipId(clip.clip);
          }}
        >
          {strings.tracks.menuReplace}
        </button>,
        <button
          key="delete"
          type="button"
          className={cx(styles.menuItem, styles.menuDanger)}
          onClick={() => {
            setContextMenu(null);
            void actions
              .removeClip(clip.clip, videoTrackLabel(clip.track, videoTrackCount))
              .then((ok) => {
                if (ok && selected?.id === clip.clip) setSelected(null);
                return undefined;
              });
          }}
        >
          {strings.tracks.menuDelete}
        </button>,
      ];
    }
    if (target.kind === "sound") {
      const { sound } = target;
      return [
        <button
          key="split"
          type="button"
          className={styles.menuItem}
          disabled={!canSplitSound(sound)}
          onClick={() => {
            setContextMenu(null);
            const atSec = roundTime(sound.inSec + (player.position - sound.startSec));
            void actions.splitSound(sound.sound, atSec, sound.name, player.position);
          }}
        >
          {strings.tracks.menuSplit}
        </button>,
        <button
          key="delete"
          type="button"
          className={cx(styles.menuItem, styles.menuDanger)}
          onClick={() => {
            setContextMenu(null);
            void actions.removeSound(sound.sound, sound.name).then((ok) => {
              if (ok && selected?.id === sound.sound) setSelected(null);
              return undefined;
            });
          }}
        >
          {strings.tracks.menuDelete}
        </button>,
      ];
    }
    if (target.kind === "videoTrack") {
      const { track } = target;
      const muted = mutedVideoTracks.includes(track);
      const trackName = videoTrackLabel(track, videoTrackCount);
      return [
        <button
          key="mute"
          type="button"
          className={styles.menuItem}
          onClick={() => {
            setContextMenu(null);
            void actions.setMute(timeline.id, "video_track", track, !muted, trackName);
          }}
        >
          {muted ? strings.tracks.menuUnmute : strings.tracks.menuMute}
        </button>,
        <button
          key="up"
          type="button"
          className={styles.menuItem}
          disabled={track <= 0}
          onClick={() => {
            setContextMenu(null);
            void actions.moveVideoTrack(timeline.id, track, track - 1, trackName);
          }}
        >
          {strings.tracks.menuMoveUp}
        </button>,
        <button
          key="down"
          type="button"
          className={styles.menuItem}
          disabled={track >= videoTrackCount - 1}
          onClick={() => {
            setContextMenu(null);
            void actions.moveVideoTrack(timeline.id, track, track + 1, trackName);
          }}
        >
          {strings.tracks.menuMoveDown}
        </button>,
        <button
          key="delete"
          type="button"
          className={cx(styles.menuItem, styles.menuDanger)}
          onClick={() => {
            setContextMenu(null);
            requestVideoTrackDelete(track);
          }}
        >
          {strings.tracks.menuDeleteTrack}
        </button>,
      ];
    }
    if (target.kind === "soundTrack") {
      const { track } = target;
      const muted = mutedSoundTracks.includes(track);
      const trackName = soundTrackLabel(track, timeline.sound_track_names);
      return [
        <button
          key="mute"
          type="button"
          className={styles.menuItem}
          onClick={() => {
            setContextMenu(null);
            void actions.setMute(timeline.id, "sound", track, !muted, trackName);
          }}
        >
          {muted ? strings.tracks.menuUnmute : strings.tracks.menuMute}
        </button>,
        <button
          key="rename"
          type="button"
          className={styles.menuItem}
          onClick={() => {
            setContextMenu(null);
            setRenamingSoundTrack({ track, name: trackName });
          }}
        >
          {strings.tracks.menuRenameTrack}
        </button>,
        <button
          key="delete"
          type="button"
          className={cx(styles.menuItem, styles.menuDanger)}
          onClick={() => {
            setContextMenu(null);
            requestSoundTrackDelete(track);
          }}
        >
          {strings.tracks.menuDeleteTrack}
        </button>,
      ];
    }
    if (target.kind === "videoLane") {
      const { track, atSec } = target;
      return [
        <button
          key="addHere"
          type="button"
          className={styles.menuItem}
          onClick={() => {
            const pos = clampFloatingPosition(
              contextMenu?.x ?? 120,
              contextMenu?.y ?? 120,
              240,
              260,
            );
            setContextMenu(null);
            setPickerPopover({ kind: "video", track, atSec, x: pos.x, y: pos.y });
          }}
        >
          {strings.tracks.menuAddHere}
        </button>,
        <button
          key="addVideoTrack"
          type="button"
          className={styles.menuItem}
          onClick={() => {
            setContextMenu(null);
            void actions.addTrack(timeline.id, "video");
          }}
        >
          {strings.toolbar.addVideoTrack}
        </button>,
      ];
    }
    const { track, atSec } = target;
    return [
      <button
        key="addHere"
        type="button"
        className={styles.menuItem}
        onClick={() => {
          const pos = clampFloatingPosition(contextMenu?.x ?? 120, contextMenu?.y ?? 120, 240, 260);
          setContextMenu(null);
          setPickerPopover({ kind: "sound", track, atSec, x: pos.x, y: pos.y });
        }}
      >
        {strings.tracks.menuAddHere}
      </button>,
      <button
        key="addSoundTrack"
        type="button"
        className={styles.menuItem}
        onClick={() => {
          setContextMenu(null);
          void actions.addTrack(timeline.id, "sound");
        }}
      >
        {strings.toolbar.addSoundTrack}
      </button>,
    ];
  };

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      className={styles.root}
      data-cs-timeline-editor={timeline.id}
      onKeyDown={onEditorKeyDown}
    >
      {dropNotice !== null && (
        <div className={styles.notice} role="status" data-cs-timeline-drop-notice="">
          <span>{dropNotice}</span>
          <IconButton
            icon={<TimelineIcon name="close" />}
            label={strings.tracks.closePicker}
            size="sm"
            onClick={() => {
              setDropNotice(null);
            }}
          />
        </div>
      )}

      <section
        className={styles.viewer}
        aria-label={strings.viewer.aria}
        data-cs-timeline-viewer=""
      >
        <div className={styles.viewerStage}>
          <div ref={frameRef} className={styles.viewerFrame} data-cs-timeline-frame="">
            {clips.flatMap((clip) =>
              clip.assetId === null || clip.assetUrl === null
                ? []
                : [
                    <video
                      key={clip.clip}
                      data-cs-track-clip={clip.clip}
                      src={clip.assetUrl}
                      preload={trackClipPreload(clip, player.position, covered)}
                      playsInline
                      muted={clip.clip !== topClip?.clip || mutedVideoTracks.includes(clip.track)}
                      className={cx(
                        styles.clipVideo,
                        clip.clip !== topClip?.clip && styles.hiddenClip,
                      )}
                      onLoadedMetadata={(event) => {
                        const sec = event.currentTarget.duration;
                        if (Number.isFinite(sec) && sec > 0 && clip.assetId !== null) {
                          const key = clip.assetId;
                          setMeasuredVideo((prev) => new Map(prev).set(key, sec));
                        }
                      }}
                    />,
                  ],
            )}

            {clips.length === 0 && (
              <p className={styles.viewerMessage} data-cs-timeline-viewer-empty="">
                {strings.viewer.empty}
              </p>
            )}

            {topClip !== undefined && topClip.status !== "ready" && (
              <p className={styles.viewerMessage} data-cs-timeline-viewer-placeholder="">
                {strings.viewer.placeholder(
                  videoTrackLabel(topClip.track, videoTrackCount),
                  topClip.status === "failed"
                    ? strings.tracks.renderFailed
                    : strings.tracks.rendering,
                )}
              </p>
            )}

            {activeSubtitles.length > 0 && (
              <div
                className={styles.subtitleOverlay}
                data-cs-timeline-subtitle-overlay=""
                aria-live="polite"
              >
                {activeSubtitles.map((cue, index) => (
                  <p
                    key={`${String(index)}-${String(cue.start_sec)}`}
                    className={styles.subtitleLine}
                  >
                    {cue.speaker !== "" ? `${cue.speaker}: ${cue.text}` : cue.text}
                  </p>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className={styles.transport}>
          <span className={styles.timecode} data-cs-timeline-time="">
            {timecode(player.position)}{" "}
            <span className={styles.timecodeMuted}>/ {timecode(playEnd)}</span>
          </span>
          <div className={styles.transportMain}>
            <IconButton
              icon={<TimelineIcon name="skipBack" />}
              label={strings.viewer.skipBack}
              size="sm"
              disabled={playEnd <= 0}
              data-cs-timeline-skip-back=""
              onClick={() => {
                player.skip(-SKIP_SEC);
              }}
            />
            <button
              type="button"
              className={styles.playBtn}
              disabled={!canPlay}
              aria-label={player.playing ? strings.viewer.pause : strings.viewer.play}
              title={player.playing ? strings.viewer.pause : strings.viewer.play}
              data-cs-timeline-play=""
              onClick={() => {
                if (player.playing) player.pause();
                else player.play();
              }}
            >
              <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <path
                  d={
                    player.playing
                      ? "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"
                      : "M7 5.5v13a1 1 0 0 0 1.5.9l10.4-6.5a1 1 0 0 0 0-1.8L8.5 4.6A1 1 0 0 0 7 5.5z"
                  }
                />
              </svg>
            </button>
            <IconButton
              icon={<TimelineIcon name="skipForward" />}
              label={strings.viewer.skipForward}
              size="sm"
              disabled={playEnd <= 0}
              data-cs-timeline-skip-forward=""
              onClick={() => {
                player.skip(SKIP_SEC);
              }}
            />
          </div>
          <div className={styles.transportEnd}>
            <button
              type="button"
              className={styles.speedBtn}
              aria-label={strings.viewer.speedLabel(playbackRate)}
              title={strings.viewer.speedLabel(playbackRate)}
              data-cs-timeline-speed=""
              onClick={cycleRate}
            >
              {strings.viewer.speedValue(playbackRate)}
            </button>
            <IconButton
              icon={<TimelineIcon name="fullscreen" />}
              label={strings.viewer.fullscreen}
              size="sm"
              data-cs-timeline-fullscreen=""
              onClick={toggleFullscreen}
            />
          </div>
        </div>
      </section>

      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={strings.tracks.resizeAria}
        aria-valuenow={trackHeight ?? undefined}
        tabIndex={0}
        className={styles.resizeHandle}
        data-dragging={resizeDrag !== null ? "true" : "false"}
        data-cs-timeline-resize=""
        onPointerDown={(event) => {
          event.preventDefault();
          capturePointer(event);
          const currentHeight = editPanelRef.current?.offsetHeight ?? 300;
          setResizeDrag({ startY: event.clientY, startHeight: currentHeight });
        }}
        onPointerMove={(event) => {
          if (resizeDrag === null) return;
          const rootHeight = rootRef.current?.offsetHeight ?? 700;
          const maxHeight = Math.min(
            MAX_TRACK_HEIGHT,
            Math.max(MIN_TRACK_HEIGHT, rootHeight - MIN_VIEWER_HEIGHT),
          );
          const requested = resizeDrag.startHeight - (event.clientY - resizeDrag.startY);
          setTrackHeight(Math.round(Math.max(MIN_TRACK_HEIGHT, Math.min(requested, maxHeight))));
        }}
        onPointerUp={(event) => {
          if (resizeDrag === null) return;
          releasePointer(event);
          const rootHeight = rootRef.current?.offsetHeight ?? 700;
          const maxHeight = Math.min(
            MAX_TRACK_HEIGHT,
            Math.max(MIN_TRACK_HEIGHT, rootHeight - MIN_VIEWER_HEIGHT),
          );
          const next = Math.round(
            Math.max(
              MIN_TRACK_HEIGHT,
              Math.min(resizeDrag.startHeight - (event.clientY - resizeDrag.startY), maxHeight),
            ),
          );
          setResizeDrag(null);
          setTrackHeight(next);
          writeLocalNumber(TRACK_HEIGHT_STORAGE_KEY, next);
        }}
        onPointerCancel={() => {
          setResizeDrag(null);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          event.stopPropagation();
          const base = trackHeight ?? editPanelRef.current?.offsetHeight ?? 300;
          const rootHeight = rootRef.current?.offsetHeight ?? 700;
          const maxHeight = Math.min(
            MAX_TRACK_HEIGHT,
            Math.max(MIN_TRACK_HEIGHT, rootHeight - MIN_VIEWER_HEIGHT),
          );
          const delta = event.key === "ArrowUp" ? RESIZE_STEP_PX : -RESIZE_STEP_PX;
          const next = Math.round(Math.max(MIN_TRACK_HEIGHT, Math.min(base + delta, maxHeight)));
          setTrackHeight(next);
          writeLocalNumber(TRACK_HEIGHT_STORAGE_KEY, next);
        }}
      />

      <div ref={editPanelRef} className={styles.editPanel} style={editPanelStyle}>
        <div role="toolbar" aria-label={strings.toolbar.aria} className={styles.toolbar}>
          <IconButton
            icon={<TimelineIcon name="split" />}
            label={strings.toolbar.split}
            size="sm"
            disabled={splitTargetSound === undefined && splitTargetClip === undefined}
            data-cs-timeline-split=""
            onClick={triggerSplit}
          />
          <IconButton
            icon={<TimelineIcon name="delete" />}
            label={
              selectedSound !== undefined
                ? strings.toolbar.deleteSound
                : selectedClip !== undefined
                  ? strings.toolbar.deleteClip
                  : strings.toolbar.deleteNone
            }
            size="sm"
            disabled={selectedSound === undefined && selectedClip === undefined}
            data-cs-timeline-delete-item=""
            onClick={triggerDeleteSelected}
          />
          {selectedClip !== undefined && (
            <IconButton
              icon={<TimelineIcon name="replace" />}
              label={strings.toolbar.replaceClip}
              size="sm"
              data-cs-timeline-replace=""
              onClick={() => {
                setReplacingClipId(selectedClip.clip);
              }}
            />
          )}

          <span className={styles.sep} aria-hidden />

          <div ref={toolMenuRef} className={styles.popoverAnchor}>
            <IconButton
              icon={<TimelineIcon name="add" />}
              label={strings.toolbar.addTrack}
              size="sm"
              pressed={toolPopover === "add"}
              data-cs-timeline-add-track=""
              onClick={() => {
                setToolPopover((cur) => (cur === "add" ? null : "add"));
              }}
            />
            <IconButton
              icon={<TimelineIcon name="layers" />}
              label={strings.toolbar.layers}
              size="sm"
              pressed={toolPopover === "layers"}
              data-cs-timeline-layers=""
              onClick={() => {
                setToolPopover((cur) => (cur === "layers" ? null : "layers"));
              }}
            />

            {toolPopover === "add" && (
              <div role="menu" aria-label={strings.toolbar.addTrack} className={styles.popover}>
                <button
                  type="button"
                  role="menuitem"
                  className={styles.menuItem}
                  data-cs-timeline-add-video-track=""
                  onClick={() => {
                    setToolPopover(null);
                    void actions.addTrack(timeline.id, "video");
                  }}
                >
                  {strings.toolbar.addVideoTrack}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={styles.menuItem}
                  data-cs-timeline-add-sound-track=""
                  onClick={() => {
                    setToolPopover(null);
                    void actions.addTrack(timeline.id, "sound");
                  }}
                >
                  {strings.toolbar.addSoundTrack}
                </button>
              </div>
            )}

            {toolPopover === "layers" && (
              <div role="dialog" aria-label={strings.toolbar.layers} className={styles.popover}>
                <p className={styles.popoverTitle}>{strings.toolbar.layers}</p>
                <ol className={styles.layerList}>
                  {Array.from({ length: videoTrackCount }, (_, track) => {
                    const name = videoTrackLabel(track, videoTrackCount);
                    const summary = clips
                      .filter((c) => c.track === track && c.assetId !== null)
                      .toSorted((a, b) => a.startSec - b.startSec)
                      .map((c) => c.label)
                      .join(strings.toolbar.layerJoin);
                    return (
                      <li key={track} className={styles.layerItem}>
                        <span className={styles.layerMeta}>
                          <span>{name}</span>
                          <span className={styles.layerContents}>
                            {summary === "" ? strings.toolbar.layerEmpty : summary}
                          </span>
                        </span>
                        <IconButton
                          icon={<TimelineIcon name="up" />}
                          label={strings.toolbar.layerUp(name)}
                          size="sm"
                          disabled={track <= 0}
                          onClick={() => {
                            void actions.moveVideoTrack(timeline.id, track, track - 1, name);
                          }}
                        />
                        <IconButton
                          icon={<TimelineIcon name="down" />}
                          label={strings.toolbar.layerDown(name)}
                          size="sm"
                          disabled={track >= videoTrackCount - 1}
                          onClick={() => {
                            void actions.moveVideoTrack(timeline.id, track, track + 1, name);
                          }}
                        />
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}
          </div>

          <IconButton
            icon={<TimelineIcon name="subtitles" />}
            label={strings.toolbar.subtitles}
            size="sm"
            pressed={subtitlesOpen}
            data-cs-timeline-subtitles-toggle=""
            onClick={() => {
              setSubtitlesOpen((open) => !open);
            }}
          />

          {(staleAcceptIds.length > 0 ||
            selectedClip?.replacementAssetId != null ||
            anySuperseded) && (
            <div className={styles.staleGroup} data-cs-timeline-stale-banner="">
              <span className={styles.staleText}>
                {selectedClip?.superseded === true
                  ? strings.toolbar.supersededNotice
                  : strings.toolbar.staleNotice}
              </span>
              {selectedClip !== undefined && selectedClip.replacementAssetId !== null && (
                <Button
                  size="sm"
                  variant="outline"
                  data-cs-timeline-replace-latest=""
                  onClick={() => {
                    if (selectedClip.replacementAssetId !== null) {
                      void actions.replaceClip(selectedClip.clip, selectedClip.replacementAssetId);
                    }
                  }}
                >
                  {strings.toolbar.replaceWithLatest}
                </Button>
              )}
              {staleAcceptIds.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  data-cs-timeline-accept-stale=""
                  onClick={() => {
                    void actions.acceptStale(staleAcceptIds);
                  }}
                >
                  {strings.toolbar.keepStale}
                </Button>
              )}
            </div>
          )}

          <span className={styles.spacer} />

          {exportStatus.waitingCount > 0 && (
            <span className={styles.exportNote} data-cs-timeline-export-waiting="">
              {strings.toolbar.exportWaitingBadge(exportStatus.waitingCount)}
            </span>
          )}
          {exportStatus.failedCount > 0 && (
            <span className={styles.exportError} data-cs-timeline-export-failed="">
              {strings.toolbar.exportFailedBadge(exportStatus.failedCount)}
            </span>
          )}
          {exportStatus.state === "failed" && exportStatus.errorMessage !== null && (
            <span className={styles.exportError} data-cs-timeline-export-error="">
              {strings.toolbar.exportFailedNote(exportStatus.errorMessage)}
            </span>
          )}

          {timeline.subtitles.length > 0 && (
            <label className={styles.burnCheck}>
              <input
                type="checkbox"
                checked={burnSubtitles}
                data-cs-timeline-burn-subtitles=""
                onChange={(event) => {
                  setBurnSubtitles(event.currentTarget.checked);
                }}
              />
              <span>{strings.toolbar.burnSubtitles}</span>
            </label>
          )}

          <Button
            size="sm"
            variant="primary"
            disabled={exportButtonDisabled}
            title={exportStatus.disabledReason ?? undefined}
            data-cs-timeline-export=""
            onClick={() => {
              setExportSubmitting(true);
              void actions
                .exportTimeline(timeline.id, timelineTitle(timeline), burnSubtitles)
                .finally(() => {
                  setExportSubmitting(false);
                });
            }}
          >
            {exportStatus.state === "running"
              ? `${strings.toolbar.exportingButton}${
                  runningProgress?.step != null && runningProgress.step.max > 0
                    ? ` (${String(runningProgress.step.value)}/${String(runningProgress.step.max)})`
                    : ""
                }`
              : strings.toolbar.exportButton}
          </Button>

          {exportButtonDisabled && exportStatus.disabledReason !== null && (
            <span className={styles.exportNote} data-cs-timeline-export-reason="">
              {exportStatus.disabledReason}
            </span>
          )}

          {exportStatus.mp4Url !== null && exportStatus.mp4AssetId !== null && (
            <span className={styles.exportLinks}>
              <a
                className={styles.exportLink}
                href={exportStatus.mp4Url}
                download={exportStatus.mp4Name ?? undefined}
                data-cs-timeline-exported-mp4=""
              >
                {strings.toolbar.exportedMp4}
              </a>
              <Button
                size="sm"
                variant="outline"
                data-cs-timeline-exported-gallery=""
                onClick={() => {
                  if (exportStatus.mp4AssetId !== null) {
                    actions.openAssetInGallery(exportStatus.mp4AssetId);
                  }
                }}
              >
                {strings.toolbar.exportedGallery}
              </Button>
            </span>
          )}
          {exportStatus.srtUrl !== null && (
            <a
              className={styles.exportLink}
              href={exportStatus.srtUrl}
              download={exportStatus.srtName ?? undefined}
              data-cs-timeline-exported-srt=""
            >
              {strings.toolbar.exportedSrt}
            </a>
          )}

          <span className={styles.sep} aria-hidden />

          <div className={styles.zoomBox}>
            <span>{strings.toolbar.zoom}</span>
            <Slider
              min={MIN_ZOOM_PX}
              max={MAX_ZOOM_PX}
              step={1}
              value={px}
              aria-label={strings.toolbar.zoom}
              data-cs-timeline-zoom=""
              onChange={(value) => {
                setUserZoomPx(value);
              }}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            data-cs-timeline-fit=""
            onClick={() => {
              setUserZoomPx(null);
            }}
          >
            {strings.toolbar.fit}
          </Button>
        </div>

        <div className={styles.trackArea} data-cs-timeline-tracks="">
          <div ref={scrollerRef} className={styles.scroller}>
            <div className={styles.grid} style={gridStyle}>
              <div className={styles.gutterCorner} />
              <div
                className={styles.ruler}
                aria-label={strings.tracks.rulerAria}
                data-cs-timeline-ruler=""
                onPointerDown={(event) => {
                  capturePointer(event);
                  setScrubbing(true);
                  seekFromRulerPointer(event);
                }}
                onPointerMove={(event) => {
                  if (scrubbing) seekFromRulerPointer(event);
                }}
                onPointerUp={(event) => {
                  releasePointer(event);
                  setScrubbing(false);
                }}
                onPointerCancel={() => {
                  setScrubbing(false);
                }}
              >
                {tickTimes.map((sec) => {
                  const major = sec % steps.label === 0;
                  const leftStyle = cssVars({ "--cs-tl-tick-left": `${String(sec * px)}px` });
                  return (
                    <span key={sec}>
                      <span
                        className={cx(styles.tick, major && styles.tickMajor)}
                        style={leftStyle}
                      />
                      {major && (
                        <span className={styles.tickLabel} style={leftStyle}>
                          {timecode(sec, true)}
                        </span>
                      )}
                    </span>
                  );
                })}
              </div>

              {orderedRows.flatMap((row) => {
                if (row.kind === "video") {
                  const track = row.track;
                  const name = videoTrackLabel(track, videoTrackCount);
                  const muted = mutedVideoTracks.includes(track);
                  const currentDb = volumeDbOf("video", track);
                  const trackClips = clips.filter((c) => c.track === track);
                  const dropKey = `video:${String(track)}`;
                  return [
                    <div
                      key={`vh-${String(track)}`}
                      className={styles.trackHeader}
                      data-cs-video-track-head={String(track)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setContextMenu({
                          target: { kind: "videoTrack", track },
                          x: event.clientX,
                          y: event.clientY,
                        });
                      }}
                    >
                      <div className={styles.trackNameRow}>
                        <span className={cx(styles.trackDot, styles.dotVideo)} />
                        <span className={styles.trackTitle} title={name}>
                          {name}
                        </span>
                      </div>
                      <div className={styles.trackControls}>
                        <IconButton
                          icon={<TimelineIcon name={muted ? "soundOff" : "sound"} />}
                          label={muted ? strings.tracks.unmute(name) : strings.tracks.mute(name)}
                          size="sm"
                          pressed={muted}
                          data-cs-video-track-mute={String(track)}
                          onClick={() => {
                            void actions.setMute(timeline.id, "video_track", track, !muted, name);
                          }}
                        />
                        <IconButton
                          icon={<TimelineIcon name="volume" />}
                          label={strings.tracks.volume(name, String(currentDb))}
                          size="sm"
                          pressed={volumePopover?.kind === "video" && volumePopover.track === track}
                          data-cs-video-track-volume={String(track)}
                          onClick={(event) => {
                            openVolumeFor("video", track, event);
                          }}
                        />
                        <IconButton
                          icon={<TimelineIcon name="delete" />}
                          label={strings.tracks.deleteTrack(name)}
                          size="sm"
                          data-cs-video-track-delete={String(track)}
                          onClick={() => {
                            requestVideoTrackDelete(track);
                          }}
                        />
                        <IconButton
                          icon={<TimelineIcon name="add" />}
                          label={strings.tracks.addToTrack(name)}
                          size="sm"
                          pressed={pickerPopover?.kind === "video" && pickerPopover.track === track}
                          data-cs-video-track-add={String(track)}
                          onClick={(event) => {
                            openPickerFor("video", track, event, null);
                          }}
                        />
                      </div>
                    </div>,
                    <div
                      key={`vl-${String(track)}`}
                      role="list"
                      aria-label={strings.tracks.videoAria(name)}
                      className={cx(
                        styles.lane,
                        dragHoverTarget === dropKey && styles.laneDropTarget,
                      )}
                      data-cs-video-track={String(track)}
                      onDragOver={(event) => {
                        if (
                          event.dataTransfer.types.includes(CS_ASSET_DRAG_MIME) ||
                          event.dataTransfer.types.includes("Files")
                        ) {
                          event.preventDefault();
                          setDragHoverTarget(dropKey);
                        }
                      }}
                      onDragLeave={() => {
                        if (dragHoverTarget === dropKey) setDragHoverTarget(null);
                      }}
                      onDrop={(event) => {
                        dropOnVideoLane(event, track);
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        const rect = event.currentTarget.getBoundingClientRect();
                        const atSec = roundTime(Math.max(0, (event.clientX - rect.left) / px));
                        setContextMenu({
                          target: { kind: "videoLane", track, atSec },
                          x: event.clientX,
                          y: event.clientY,
                        });
                      }}
                    >
                      {trackClips.map((clip) => {
                        const isSelected = selected?.kind === "clip" && selected.id === clip.clip;
                        const activeDrag =
                          blockDrag?.targetKind === "clip" && blockDrag.id === clip.clip
                            ? blockDrag
                            : null;
                        const geom = liveVideoGeometry(clip, activeDrag);
                        const strip =
                          clip.assetUrl !== null ? strips.get(clip.assetUrl) : undefined;
                        const tileWidth = strip !== undefined ? Math.max(20, 54 * strip.aspect) : 0;
                        const tileCount =
                          strip !== undefined && strip.complete && tileWidth > 0
                            ? Math.max(1, Math.ceil(geom.widthPx / tileWidth))
                            : 0;
                        const blockStyle = cssVars({
                          "--cs-tl-left": `${String(geom.leftPx)}px`,
                          "--cs-tl-width": `${String(geom.widthPx)}px`,
                          "--cs-tl-drag-x": `${String(geom.dxPx)}px`,
                          "--cs-tl-drag-y": `${String(geom.dyPx)}px`,
                        });
                        const labelText = [
                          clip.shortLabel,
                          clip.superseded
                            ? strings.tracks.superseded
                            : clip.stale
                              ? strings.tracks.stale
                              : null,
                        ]
                          .filter((s) => s !== null)
                          .join(" · ");

                        return (
                          <div
                            key={clip.clip}
                            role="listitem"
                            aria-label={strings.tracks.clipAria(name, clip.label)}
                            aria-pressed={isSelected}
                            data-cs-clip={clip.clip}
                            data-cs-clip-status={clip.status}
                            data-cs-clip-stale={clip.stale ? "true" : undefined}
                            title={`${clip.label} · ${clip.seconds.toFixed(1)}s`}
                            className={cx(
                              styles.clipBlock,
                              muted && styles.blockMuted,
                              activeDrag !== null && styles.blockDragging,
                              isSelected && styles.blockSelected,
                              clip.stale && styles.blockStale,
                              clip.status === "rendering" && styles.blockRendering,
                              clip.status === "failed" && styles.blockFailed,
                            )}
                            style={blockStyle}
                            onPointerDown={(event) => {
                              if (event.button !== 0) return;
                              event.stopPropagation();
                              capturePointer(event);
                              setBlockDrag({
                                targetKind: "clip",
                                mode: "move",
                                id: clip.clip,
                                startX: event.clientX,
                                startY: event.clientY,
                                dx: 0,
                                dy: 0,
                              });
                            }}
                            onPointerMove={(event) => {
                              if (
                                blockDrag?.targetKind === "clip" &&
                                blockDrag.id === clip.clip &&
                                blockDrag.mode === "move"
                              ) {
                                setBlockDrag({
                                  ...blockDrag,
                                  dx: event.clientX - blockDrag.startX,
                                  dy: event.clientY - blockDrag.startY,
                                });
                              }
                            }}
                            onPointerUp={(event) => {
                              if (
                                blockDrag?.targetKind === "clip" &&
                                blockDrag.id === clip.clip &&
                                blockDrag.mode === "move"
                              ) {
                                event.stopPropagation();
                                releasePointer(event);
                                const finalized: BlockDrag = {
                                  ...blockDrag,
                                  dx: event.clientX - blockDrag.startX,
                                  dy: event.clientY - blockDrag.startY,
                                };
                                setBlockDrag(null);
                                commitClipDrag(clip, finalized);
                              }
                            }}
                            onPointerCancel={() => {
                              setBlockDrag(null);
                            }}
                            onContextMenu={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              setSelected({ kind: "clip", id: clip.clip });
                              setContextMenu({
                                target: { kind: "clip", clip },
                                x: event.clientX,
                                y: event.clientY,
                              });
                            }}
                          >
                            <span
                              className={cx(
                                styles.clipTopBar,
                                clip.status === "failed" && styles.clipTopBarFailed,
                              )}
                            />
                            {strip !== undefined && strip.complete && tileCount > 0 ? (
                              <span className={styles.clipTiles}>
                                {Array.from({ length: tileCount }, (_, idx) => {
                                  const at = Math.min(
                                    clip.inSec + ((idx + 0.5) * tileWidth) / px,
                                    clip.outSec,
                                  );
                                  const frameIndex = Math.min(
                                    strip.frames.length - 1,
                                    Math.max(0, Math.round(at / strip.step)),
                                  );
                                  const src = strip.frames[frameIndex];
                                  if (src === undefined) return null;
                                  return (
                                    <img
                                      key={idx}
                                      src={src}
                                      alt=""
                                      draggable={false}
                                      className={styles.tileImg}
                                      style={cssVars({
                                        "--cs-tl-tile-left": `${String(idx * tileWidth)}px`,
                                        "--cs-tl-tile-width": `${String(tileWidth)}px`,
                                      })}
                                    />
                                  );
                                })}
                              </span>
                            ) : clip.thumbUrl !== null ? (
                              <img
                                src={clip.thumbUrl}
                                alt=""
                                draggable={false}
                                className={styles.thumbFill}
                              />
                            ) : null}
                            <span className={styles.clipLabel}>{labelText}</span>
                            {clip.status === "ready" && (
                              <>
                                <span
                                  aria-label={strings.tracks.trimStart(clip.label)}
                                  data-trim="start"
                                  data-cs-clip-trim-start={clip.clip}
                                  className={styles.trimHandleStart}
                                  onPointerDown={(event) => {
                                    if (event.button !== 0) return;
                                    event.stopPropagation();
                                    capturePointer(event);
                                    setBlockDrag({
                                      targetKind: "clip",
                                      mode: "trimStart",
                                      id: clip.clip,
                                      startX: event.clientX,
                                      startY: event.clientY,
                                      dx: 0,
                                      dy: 0,
                                    });
                                  }}
                                  onPointerMove={(event) => {
                                    if (
                                      blockDrag?.targetKind === "clip" &&
                                      blockDrag.id === clip.clip &&
                                      blockDrag.mode === "trimStart"
                                    ) {
                                      setBlockDrag({
                                        ...blockDrag,
                                        dx: event.clientX - blockDrag.startX,
                                        dy: 0,
                                      });
                                    }
                                  }}
                                  onPointerUp={(event) => {
                                    if (
                                      blockDrag?.targetKind === "clip" &&
                                      blockDrag.id === clip.clip &&
                                      blockDrag.mode === "trimStart"
                                    ) {
                                      event.stopPropagation();
                                      releasePointer(event);
                                      const finalized: BlockDrag = {
                                        ...blockDrag,
                                        dx: event.clientX - blockDrag.startX,
                                        dy: 0,
                                      };
                                      setBlockDrag(null);
                                      commitClipDrag(clip, finalized);
                                    }
                                  }}
                                  onPointerCancel={() => {
                                    setBlockDrag(null);
                                  }}
                                />
                                <span
                                  aria-label={strings.tracks.trimEnd(clip.label)}
                                  data-trim="end"
                                  data-cs-clip-trim-end={clip.clip}
                                  className={styles.trimHandleEnd}
                                  onPointerDown={(event) => {
                                    if (event.button !== 0) return;
                                    event.stopPropagation();
                                    capturePointer(event);
                                    setBlockDrag({
                                      targetKind: "clip",
                                      mode: "trimEnd",
                                      id: clip.clip,
                                      startX: event.clientX,
                                      startY: event.clientY,
                                      dx: 0,
                                      dy: 0,
                                    });
                                  }}
                                  onPointerMove={(event) => {
                                    if (
                                      blockDrag?.targetKind === "clip" &&
                                      blockDrag.id === clip.clip &&
                                      blockDrag.mode === "trimEnd"
                                    ) {
                                      setBlockDrag({
                                        ...blockDrag,
                                        dx: event.clientX - blockDrag.startX,
                                        dy: 0,
                                      });
                                    }
                                  }}
                                  onPointerUp={(event) => {
                                    if (
                                      blockDrag?.targetKind === "clip" &&
                                      blockDrag.id === clip.clip &&
                                      blockDrag.mode === "trimEnd"
                                    ) {
                                      event.stopPropagation();
                                      releasePointer(event);
                                      const finalized: BlockDrag = {
                                        ...blockDrag,
                                        dx: event.clientX - blockDrag.startX,
                                        dy: 0,
                                      };
                                      setBlockDrag(null);
                                      commitClipDrag(clip, finalized);
                                    }
                                  }}
                                  onPointerCancel={() => {
                                    setBlockDrag(null);
                                  }}
                                />
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>,
                  ];
                }

                const track = row.track;
                const name = soundTrackLabel(track, timeline.sound_track_names);
                const muted = mutedSoundTracks.includes(track);
                const currentDb = volumeDbOf("sound", track);
                const trackSounds = sounds.filter((s) => s.track === track);
                const dropKey = `sound:${String(track)}`;
                return [
                  <div
                    key={`sh-${String(track)}`}
                    className={styles.trackHeader}
                    data-cs-sound-track-head={String(track)}
                    onDoubleClick={() => {
                      setRenamingSoundTrack({ track, name });
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      setContextMenu({
                        target: { kind: "soundTrack", track },
                        x: event.clientX,
                        y: event.clientY,
                      });
                    }}
                  >
                    {renamingSoundTrack?.track === track ? (
                      <Input
                        autoFocus
                        aria-label={strings.tracks.renameTrackAria}
                        value={renamingSoundTrack.name}
                        onChange={(event) => {
                          setRenamingSoundTrack({ track, name: event.currentTarget.value });
                        }}
                        onKeyDown={(event) => {
                          event.stopPropagation();
                          if (event.key === "Enter") {
                            const nextName = renamingSoundTrack.name.trim();
                            setRenamingSoundTrack(null);
                            if (nextName !== "" && nextName !== name) {
                              void actions.renameSoundTrack(timeline.id, track, nextName);
                            }
                          }
                          if (event.key === "Escape") setRenamingSoundTrack(null);
                        }}
                        onBlur={() => {
                          const nextName = renamingSoundTrack.name.trim();
                          setRenamingSoundTrack(null);
                          if (nextName !== "" && nextName !== name) {
                            void actions.renameSoundTrack(timeline.id, track, nextName);
                          }
                        }}
                      />
                    ) : (
                      <>
                        <div className={styles.trackNameRow}>
                          <span className={cx(styles.trackDot, styles.dotSound)} />
                          <span className={styles.trackTitle} title={name}>
                            {name}
                          </span>
                        </div>
                        <div className={styles.trackControls}>
                          <IconButton
                            icon={<TimelineIcon name={muted ? "soundOff" : "sound"} />}
                            label={muted ? strings.tracks.unmute(name) : strings.tracks.mute(name)}
                            size="sm"
                            pressed={muted}
                            data-cs-sound-track-mute={String(track)}
                            onClick={() => {
                              void actions.setMute(timeline.id, "sound", track, !muted, name);
                            }}
                          />
                          <IconButton
                            icon={<TimelineIcon name="volume" />}
                            label={strings.tracks.volume(name, String(currentDb))}
                            size="sm"
                            pressed={
                              volumePopover?.kind === "sound" && volumePopover.track === track
                            }
                            data-cs-sound-track-volume={String(track)}
                            onClick={(event) => {
                              openVolumeFor("sound", track, event);
                            }}
                          />
                          <IconButton
                            icon={<TimelineIcon name="delete" />}
                            label={strings.tracks.deleteTrack(name)}
                            size="sm"
                            data-cs-sound-track-delete={String(track)}
                            onClick={() => {
                              requestSoundTrackDelete(track);
                            }}
                          />
                          <IconButton
                            icon={<TimelineIcon name="add" />}
                            label={strings.tracks.addToTrack(name)}
                            size="sm"
                            pressed={
                              pickerPopover?.kind === "sound" && pickerPopover.track === track
                            }
                            data-cs-sound-track-add={String(track)}
                            onClick={(event) => {
                              openPickerFor("sound", track, event, null);
                            }}
                          />
                        </div>
                      </>
                    )}
                  </div>,
                  <div
                    key={`sl-${String(track)}`}
                    role="list"
                    aria-label={strings.tracks.soundAria(name)}
                    className={cx(
                      styles.lane,
                      dragHoverTarget === dropKey && styles.laneDropTarget,
                    )}
                    data-cs-sound-track={String(track)}
                    onDragOver={(event) => {
                      if (
                        event.dataTransfer.types.includes(CS_ASSET_DRAG_MIME) ||
                        event.dataTransfer.types.includes("Files")
                      ) {
                        event.preventDefault();
                        setDragHoverTarget(dropKey);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragHoverTarget === dropKey) setDragHoverTarget(null);
                    }}
                    onDrop={(event) => {
                      dropOnSoundLane(event, track);
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      const rect = event.currentTarget.getBoundingClientRect();
                      const atSec = roundTime(Math.max(0, (event.clientX - rect.left) / px));
                      setContextMenu({
                        target: { kind: "soundLane", track, atSec },
                        x: event.clientX,
                        y: event.clientY,
                      });
                    }}
                  >
                    {trackSounds.map((sound) => {
                      const isSelected = selected?.kind === "sound" && selected.id === sound.sound;
                      const activeDrag =
                        blockDrag?.targetKind === "sound" && blockDrag.id === sound.sound
                          ? blockDrag
                          : null;
                      const geom = liveSoundGeometry(sound, activeDrag);
                      const blockStyle = cssVars({
                        "--cs-tl-left": `${String(geom.leftPx)}px`,
                        "--cs-tl-width": `${String(geom.widthPx)}px`,
                        "--cs-tl-drag-x": `${String(geom.dxPx)}px`,
                        "--cs-tl-drag-y": `${String(geom.dyPx)}px`,
                      });
                      return (
                        <div
                          key={sound.sound}
                          role="listitem"
                          aria-label={strings.tracks.soundAriaItem(name, sound.name)}
                          aria-pressed={isSelected}
                          data-cs-sound={sound.sound}
                          title={`${sound.name} · ${sound.seconds.toFixed(1)}s`}
                          className={cx(
                            styles.soundBlock,
                            muted && styles.blockMuted,
                            activeDrag !== null && styles.blockDragging,
                            isSelected && styles.blockSelected,
                            sound.stale && styles.blockStale,
                          )}
                          style={blockStyle}
                          onPointerDown={(event) => {
                            if (event.button !== 0) return;
                            event.stopPropagation();
                            capturePointer(event);
                            setBlockDrag({
                              targetKind: "sound",
                              mode: "move",
                              id: sound.sound,
                              startX: event.clientX,
                              startY: event.clientY,
                              dx: 0,
                              dy: 0,
                            });
                          }}
                          onPointerMove={(event) => {
                            if (
                              blockDrag?.targetKind === "sound" &&
                              blockDrag.id === sound.sound &&
                              blockDrag.mode === "move"
                            ) {
                              setBlockDrag({
                                ...blockDrag,
                                dx: event.clientX - blockDrag.startX,
                                dy: event.clientY - blockDrag.startY,
                              });
                            }
                          }}
                          onPointerUp={(event) => {
                            if (
                              blockDrag?.targetKind === "sound" &&
                              blockDrag.id === sound.sound &&
                              blockDrag.mode === "move"
                            ) {
                              event.stopPropagation();
                              releasePointer(event);
                              const finalized: BlockDrag = {
                                ...blockDrag,
                                dx: event.clientX - blockDrag.startX,
                                dy: event.clientY - blockDrag.startY,
                              };
                              setBlockDrag(null);
                              commitSoundDrag(sound, finalized);
                            }
                          }}
                          onPointerCancel={() => {
                            setBlockDrag(null);
                          }}
                          onContextMenu={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            setSelected({ kind: "sound", id: sound.sound });
                            setContextMenu({
                              target: { kind: "sound", sound },
                              x: event.clientX,
                              y: event.clientY,
                            });
                          }}
                        >
                          <span className={styles.soundHeader}>{sound.name}</span>
                          <span className={styles.waveformWrap}>
                            <AudioWaveform
                              url={sound.assetUrl}
                              inSec={sound.inSec}
                              outSec={sound.outSec}
                              width={geom.widthPx}
                              height={40}
                            />
                          </span>
                          <span
                            aria-label={strings.tracks.trimStart(sound.name)}
                            data-trim="start"
                            data-cs-sound-trim-start={sound.sound}
                            className={styles.trimHandleStart}
                            onPointerDown={(event) => {
                              if (event.button !== 0) return;
                              event.stopPropagation();
                              capturePointer(event);
                              setBlockDrag({
                                targetKind: "sound",
                                mode: "trimStart",
                                id: sound.sound,
                                startX: event.clientX,
                                startY: event.clientY,
                                dx: 0,
                                dy: 0,
                              });
                            }}
                            onPointerMove={(event) => {
                              if (
                                blockDrag?.targetKind === "sound" &&
                                blockDrag.id === sound.sound &&
                                blockDrag.mode === "trimStart"
                              ) {
                                setBlockDrag({
                                  ...blockDrag,
                                  dx: event.clientX - blockDrag.startX,
                                  dy: 0,
                                });
                              }
                            }}
                            onPointerUp={(event) => {
                              if (
                                blockDrag?.targetKind === "sound" &&
                                blockDrag.id === sound.sound &&
                                blockDrag.mode === "trimStart"
                              ) {
                                event.stopPropagation();
                                releasePointer(event);
                                const finalized: BlockDrag = {
                                  ...blockDrag,
                                  dx: event.clientX - blockDrag.startX,
                                  dy: 0,
                                };
                                setBlockDrag(null);
                                commitSoundDrag(sound, finalized);
                              }
                            }}
                            onPointerCancel={() => {
                              setBlockDrag(null);
                            }}
                          />
                          <span
                            aria-label={strings.tracks.trimEnd(sound.name)}
                            data-trim="end"
                            data-cs-sound-trim-end={sound.sound}
                            className={styles.trimHandleEnd}
                            onPointerDown={(event) => {
                              if (event.button !== 0) return;
                              event.stopPropagation();
                              capturePointer(event);
                              setBlockDrag({
                                targetKind: "sound",
                                mode: "trimEnd",
                                id: sound.sound,
                                startX: event.clientX,
                                startY: event.clientY,
                                dx: 0,
                                dy: 0,
                              });
                            }}
                            onPointerMove={(event) => {
                              if (
                                blockDrag?.targetKind === "sound" &&
                                blockDrag.id === sound.sound &&
                                blockDrag.mode === "trimEnd"
                              ) {
                                setBlockDrag({
                                  ...blockDrag,
                                  dx: event.clientX - blockDrag.startX,
                                  dy: 0,
                                });
                              }
                            }}
                            onPointerUp={(event) => {
                              if (
                                blockDrag?.targetKind === "sound" &&
                                blockDrag.id === sound.sound &&
                                blockDrag.mode === "trimEnd"
                              ) {
                                event.stopPropagation();
                                releasePointer(event);
                                const finalized: BlockDrag = {
                                  ...blockDrag,
                                  dx: event.clientX - blockDrag.startX,
                                  dy: 0,
                                };
                                setBlockDrag(null);
                                commitSoundDrag(sound, finalized);
                              }
                            }}
                            onPointerCancel={() => {
                              setBlockDrag(null);
                            }}
                          />
                        </div>
                      );
                    })}
                  </div>,
                ];
              })}

              <div
                className={cx(styles.trackHeader, styles.subtitleHeader)}
                data-cs-timeline-subtitle-head=""
              >
                <div className={styles.trackNameRow}>
                  <span className={cx(styles.trackDot, styles.dotSubtitle)} />
                  <span className={styles.trackTitle}>{strings.tracks.subtitleLabel}</span>
                  <span className={styles.layerContents}>
                    {strings.tracks.subtitleCount(timeline.subtitles.length)}
                  </span>
                </div>
              </div>
              <div
                className={styles.subtitleLane}
                aria-label={strings.tracks.subtitleAria}
                data-cs-timeline-subtitle-lane=""
              >
                {timeline.subtitles.map((cue, index) => (
                  <button
                    key={`${String(index)}-${String(cue.start_sec)}`}
                    type="button"
                    className={styles.subtitleChip}
                    data-cs-timeline-subtitle-chip={String(index)}
                    style={cssVars({
                      "--cs-tl-left": `${String(cue.start_sec * px)}px`,
                      "--cs-tl-width": `${String(Math.max(24, (cue.end_sec - cue.start_sec) * px))}px`,
                    })}
                    title={`${cue.speaker !== "" ? `${cue.speaker}: ` : ""}${cue.text}`}
                    onClick={() => {
                      player.seek(cue.start_sec);
                      setSubtitlesOpen(true);
                    }}
                  >
                    {cue.speaker !== "" ? `${cue.speaker}: ${cue.text}` : cue.text}
                  </button>
                ))}
              </div>
            </div>

            <div
              className={styles.playhead}
              aria-label={strings.tracks.playhead}
              data-cs-timeline-playhead=""
              style={playheadStyle}
            >
              <span className={styles.playheadCap} />
            </div>
          </div>
        </div>
      </div>

      {subtitlesOpen && (
        <SubtitlePanel
          subtitles={timeline.subtitles}
          playheadSec={player.position}
          onSave={(cues) => actions.setSubtitles(timeline.id, cues)}
          onClear={() => actions.clearSubtitles(timeline.id)}
          onSeek={(sec) => {
            player.seek(sec);
          }}
          onClose={() => {
            setSubtitlesOpen(false);
          }}
        />
      )}

      <div ref={soundBoxRef} hidden>
        {sounds.map((sound) =>
          sound.assetUrl === null ? null : (
            <audio
              key={sound.sound}
              data-cs-sound-player={sound.sound}
              src={sound.assetUrl}
              preload="metadata"
              muted={mutedSoundTracks.includes(sound.track)}
              onLoadedMetadata={(event) => {
                const sec = event.currentTarget.duration;
                if (Number.isFinite(sec) && sec > 0) {
                  setMeasuredAudio((prev) => new Map(prev).set(sound.assetId, sec));
                }
              }}
            />
          ),
        )}
      </div>

      {volumePopover !== null && (
        <div
          ref={volumeRef}
          role="dialog"
          aria-label={strings.tracks.volumeSlider(
            volumePopover.kind === "video"
              ? videoTrackLabel(volumePopover.track, videoTrackCount)
              : soundTrackLabel(volumePopover.track, timeline.sound_track_names),
          )}
          data-cs-timeline-volume-popover=""
          className={styles.floatingCard}
          style={cssVars({
            "--cs-tl-float-x": `${String(volumePopover.x)}px`,
            "--cs-tl-float-y": `${String(volumePopover.y)}px`,
          })}
        >
          <div className={styles.floatingHeader}>
            <p className={styles.floatingTitle}>
              {volumePopover.kind === "video"
                ? videoTrackLabel(volumePopover.track, videoTrackCount)
                : soundTrackLabel(volumePopover.track, timeline.sound_track_names)}
            </p>
            <span data-cs-timeline-volume-value="">
              {strings.tracks.volumeDb(String(volumePopover.db))}
            </span>
          </div>
          <Slider
            min={MIN_VOLUME_DB}
            max={0}
            step={1}
            value={volumePopover.db}
            aria-label={strings.tracks.volumeSlider(
              volumePopover.kind === "video"
                ? videoTrackLabel(volumePopover.track, videoTrackCount)
                : soundTrackLabel(volumePopover.track, timeline.sound_track_names),
            )}
            data-cs-timeline-volume-slider=""
            onChange={(nextDb) => {
              setVolumePopover((current) => (current === null ? null : { ...current, db: nextDb }));
            }}
          />
          <div className={styles.volumeScale}>
            <span>{strings.tracks.volumeMin}</span>
            <span>{strings.tracks.volumeMax}</span>
          </div>
        </div>
      )}

      {pickerPopover !== null && (
        <div
          ref={pickerRef}
          role="dialog"
          aria-label={
            pickerPopover.kind === "video"
              ? strings.tracks.pickVideoTitle
              : strings.tracks.pickSoundTitle
          }
          data-cs-timeline-asset-picker=""
          className={styles.floatingCard}
          style={cssVars({
            "--cs-tl-float-x": `${String(pickerPopover.x)}px`,
            "--cs-tl-float-y": `${String(pickerPopover.y)}px`,
          })}
        >
          <div className={styles.floatingHeader}>
            <p className={styles.floatingTitle}>
              {pickerPopover.kind === "video"
                ? pickerPopover.atSec === null
                  ? strings.tracks.pickVideoTitle
                  : strings.tracks.pickVideoAt(timecode(pickerPopover.atSec))
                : pickerPopover.atSec === null
                  ? strings.tracks.pickSoundTitle
                  : strings.tracks.pickSoundAt(timecode(pickerPopover.atSec))}
            </p>
            <IconButton
              icon={<TimelineIcon name="close" />}
              label={strings.tracks.closePicker}
              size="sm"
              onClick={() => {
                setPickerPopover(null);
              }}
            />
          </div>
          <div className={styles.pickerList}>
            <button
              type="button"
              className={styles.pickerItem}
              data-cs-timeline-picker-upload=""
              onClick={() => {
                uploadInputRef.current?.click();
              }}
            >
              {pickerPopover.kind === "video"
                ? strings.tracks.uploadVideo
                : strings.tracks.uploadAudio}
            </button>
            <input
              ref={uploadInputRef}
              type="file"
              hidden
              accept={pickerPopover.kind === "video" ? "video/*" : "audio/*"}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file === undefined) return;
                const snap = pickerPopover;
                const startAt = nextTrackAddAt(snap.kind, snap.track);
                setPickerPopover(null);
                const tName =
                  snap.kind === "video"
                    ? videoTrackLabel(snap.track, videoTrackCount)
                    : soundTrackLabel(snap.track, timeline.sound_track_names);
                void actions.uploadAndAdd(file, {
                  timelineId: timeline.id,
                  timelineName: timelineTitle(timeline),
                  kind: snap.kind === "video" ? "video" : "sound",
                  track: snap.track,
                  trackName: tName,
                  startSec: startAt,
                });
              }}
            />
            {pickerPopover.kind === "video" ? (
              videoCandidates.length === 0 ? (
                <p className={styles.exportNote}>{strings.tracks.noVideoAssets}</p>
              ) : (
                videoCandidates.map((asset) => (
                  <button
                    key={asset.id}
                    type="button"
                    className={styles.pickerItem}
                    data-cs-timeline-pick-asset={asset.id}
                    onClick={() => {
                      const snap = pickerPopover;
                      const atSec = nextTrackAddAt("video", snap.track);
                      setPickerPopover(null);
                      void actions.addClip(
                        timeline.id,
                        asset.id,
                        snap.track,
                        atSec,
                        videoTrackLabel(snap.track, videoTrackCount),
                      );
                    }}
                  >
                    {asset.name}
                  </button>
                ))
              )
            ) : audioCandidates.length === 0 ? (
              <p className={styles.exportNote}>{strings.tracks.noAudioAssets}</p>
            ) : (
              audioCandidates.map((asset) => (
                <button
                  key={asset.id}
                  type="button"
                  className={styles.pickerItem}
                  data-cs-timeline-pick-asset={asset.id}
                  onClick={() => {
                    const snap = pickerPopover;
                    const atSec = nextTrackAddAt("sound", snap.track);
                    setPickerPopover(null);
                    void actions.addSound(timeline.id, asset.id, atSec, snap.track);
                  }}
                >
                  {asset.name}
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {contextMenu !== null && (
        <div
          ref={contextMenuRef}
          role="menu"
          className={styles.contextMenu}
          data-cs-timeline-context-menu=""
          style={cssVars({
            "--cs-tl-menu-x": `${String(clampFloatingPosition(contextMenu.x, contextMenu.y, 180, 200).x)}px`,
            "--cs-tl-menu-y": `${String(clampFloatingPosition(contextMenu.x, contextMenu.y, 180, 200).y)}px`,
          })}
        >
          {renderContextMenuItems(contextMenu.target)}
        </div>
      )}

      <MediaPickerDialog
        open={replacingClipId !== null}
        title={strings.tracks.replaceClipTitle}
        confirmLabel={strings.tracks.replaceConfirm}
        items={videoCandidates.map((asset) => ({
          id: asset.id,
          name: asset.name,
          kind: "video",
          thumbUrl: asset.thumb_url ?? null,
          durationSec: asset.duration_sec ?? null,
        }))}
        onPick={(pickedIds) => {
          const targetClipId = replacingClipId;
          const nextAssetId = pickedIds[0];
          setReplacingClipId(null);
          if (targetClipId !== null && nextAssetId !== undefined) {
            void actions.replaceClip(targetClipId, nextAssetId);
          }
        }}
        onClose={() => {
          setReplacingClipId(null);
        }}
      />

      <ConfirmDialog
        open={confirmTrackRemove !== null}
        danger
        title={
          confirmTrackRemove === null
            ? ""
            : confirmTrackRemove.kind === "video"
              ? strings.tracks.deleteVideoTrackTitle(confirmTrackRemove.name)
              : strings.tracks.deleteSoundTrackTitle(confirmTrackRemove.name)
        }
        description={
          confirmTrackRemove?.kind === "video"
            ? strings.tracks.deleteVideoTrackDescription
            : strings.tracks.deleteSoundTrackDescription
        }
        confirmLabel={strings.tracks.deleteTrackConfirm}
        onConfirm={() => {
          const pending = confirmTrackRemove;
          setConfirmTrackRemove(null);
          if (pending === null) return;
          if (pending.kind === "video") {
            void actions.removeVideoTrack(timeline.id, pending.track, pending.name);
          } else {
            void actions.removeSoundTrack(timeline.id, pending.track, pending.name);
          }
        }}
        onCancel={() => {
          setConfirmTrackRemove(null);
        }}
      />
    </div>
  );
}
