// Pure ShellService operation wrapper for `@cs/ui-timeline` (zero React imports).

import { ASSET_ROUTES } from "@cs/asset/types";
import type { SubtitleCue, TrackKind } from "@cs/timeline/types";
import { FIRST_TIMELINE_ID, TIMELINE_OPERATIONS } from "@cs/timeline/types";
import type { RunCall, ShellService } from "@cs/ui-shell/service";
import type { TimelineActions } from "./contract.ts";
import { GALLERY_VIEW_ID, RIGHT_ASSETS_TAB_KIND } from "./ids.ts";
import { strings } from "./strings.ts";
import { nextTimelineId, roundTime, timecode, timelineTitle } from "./timelines.ts";

/** Subset of `ShellService` consumed by timeline actions. */
export type TimelineShell = Pick<
  ShellService,
  "api" | "project" | "reportFailure" | "reportNotice" | "cite" | "openView" | "showRightTab"
>;

function uploadedAssetId(answer: unknown): string | null {
  if (typeof answer !== "object" || answer === null || !("asset" in answer)) return null;
  const asset: unknown = answer.asset;
  return typeof asset === "string" && asset !== "" ? asset : null;
}

function reportedFirstString(
  recordReport: Record<string, unknown> | undefined,
  key: string,
): string | null {
  const value = recordReport?.[key];
  if (typeof value === "string" && value !== "") return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === "string" && first !== "" ? first : null;
  }
  return null;
}

/**
 * Create all user actions for the timeline editor bound to `shell`.
 */
export function createTimelineActions(shell: TimelineShell): TimelineActions {
  const run = async (
    call: RunCall,
  ): Promise<{ ok: boolean; id: string | null; report?: Record<string, unknown> }> => {
    const project = shell.project.getSnapshot().projectId;
    if (project === null) {
      shell.reportFailure(new Error(strings.failures.noProject));
      return { ok: false, id: null };
    }
    try {
      const record = await shell.api.run(call);
      return { ok: true, id: record.id, report: record.report };
    } catch (error) {
      shell.reportFailure(error);
      return { ok: false, id: null };
    }
  };

  const runBool = async (call: RunCall): Promise<boolean> => (await run(call)).ok;

  /** The open project now, so a chained call can check the user did not switch projects meanwhile. */
  const openProject = (): string | null => shell.project.getSnapshot().projectId;

  const createTimeline: TimelineActions["createTimeline"] = async (name, clipAssets = []) => {
    const project = openProject();
    const state = shell.project.getSnapshot().state;
    const timelines = state?.components.timeline?.timelines ?? [];
    const nextId = nextTimelineId(timelines);
    const displayName =
      name?.trim() !== "" && name !== undefined
        ? name.trim()
        : timelineTitle({ id: nextId, name: "" }, timelines.length + 1);
    const params: Record<string, unknown> = { timeline: nextId };
    if (clipAssets.length > 0) params["assets"] = [...clipAssets];
    else params["assets"] = [];
    const res = await run({
      operation: TIMELINE_OPERATIONS.create,
      params,
      intent: strings.intents.create(displayName),
    });
    if (!res.ok) return null;
    const createdId = reportedFirstString(res.report, "timeline") ?? nextId ?? FIRST_TIMELINE_ID;
    if (name !== undefined && name.trim() !== "" && openProject() === project) {
      await runBool({
        operation: TIMELINE_OPERATIONS.rename,
        params: { timeline: createdId, name: name.trim() },
        intent: strings.intents.rename(name.trim()),
      });
    }
    return createdId;
  };

  const renameTimeline: TimelineActions["renameTimeline"] = (timelineId, name) =>
    runBool({
      operation: TIMELINE_OPERATIONS.rename,
      params: { timeline: timelineId, name },
      intent: strings.intents.rename(name),
    });

  const deleteTimeline: TimelineActions["deleteTimeline"] = (timelineId, name) =>
    runBool({
      operation: TIMELINE_OPERATIONS.delete,
      params: { timeline: timelineId },
      intent: strings.intents.delete(name),
    });

  const addClip: TimelineActions["addClip"] = (timelineId, assetId, track, startSec, trackName) => {
    const start = roundTime(Math.max(0, startSec));
    return runBool({
      operation: TIMELINE_OPERATIONS.clipAdd,
      params: { timeline: timelineId, track, start_sec: start },
      inputs: [{ role: "clip", ref: assetId }],
      intent: strings.intents.clipAdd(trackName, timecode(start)),
    });
  };

  const moveClip: TimelineActions["moveClip"] = (clipId, startSec, trackName, track) => {
    const start = roundTime(Math.max(0, startSec));
    const params: Record<string, unknown> = { clip: clipId, start_sec: start };
    if (track !== undefined) params["track"] = track;
    return runBool({
      operation: TIMELINE_OPERATIONS.clipMove,
      params,
      intent: strings.intents.clipMove(trackName, timecode(start)),
    });
  };

  const removeClip: TimelineActions["removeClip"] = (clipId, trackName) =>
    runBool({
      operation: TIMELINE_OPERATIONS.clipRemove,
      params: { clip: clipId },
      intent: strings.intents.clipRemove(trackName),
    });

  const splitClip: TimelineActions["splitClip"] = (clipId, atSec, trackName, timelineAtSec) =>
    runBool({
      operation: TIMELINE_OPERATIONS.clipSplit,
      params: { clip: clipId, at_sec: roundTime(atSec) },
      intent: strings.intents.clipSplit(trackName, timecode(timelineAtSec)),
    });

  const trimClip: TimelineActions["trimClip"] = (clipId, inSec, outSec, trackName) => {
    const params: Record<string, unknown> = { clip: clipId };
    if (inSec !== null) params["in_sec"] = roundTime(inSec);
    if (outSec !== null) params["out_sec"] = roundTime(outSec);
    return runBool({
      operation: TIMELINE_OPERATIONS.clipTrim,
      params,
      intent: strings.intents.clipTrim(trackName),
    });
  };

  const replaceClip: TimelineActions["replaceClip"] = (clipId, assetId) =>
    runBool({
      operation: TIMELINE_OPERATIONS.clipReplace,
      params: { clip: clipId },
      inputs: [{ role: "clip", ref: assetId }],
      intent: strings.intents.clipReplace,
    });

  const addSound: TimelineActions["addSound"] = async (timelineId, assetId, startSec, track) => {
    const start = roundTime(Math.max(0, startSec));
    const res = await run({
      operation: TIMELINE_OPERATIONS.soundAdd,
      params: { timeline: timelineId, asset: assetId, start_sec: start, track },
      intent: strings.intents.soundAdd(timecode(start)),
    });
    if (!res.ok) return null;
    return reportedFirstString(res.report, "sounds");
  };

  const moveSound: TimelineActions["moveSound"] = (
    soundId,
    startSec,
    soundName,
    trackName,
    track,
  ) => {
    const start = roundTime(Math.max(0, startSec));
    const params: Record<string, unknown> = { sound: soundId, start_sec: start };
    if (track !== undefined) params["track"] = track;
    return runBool({
      operation: TIMELINE_OPERATIONS.soundMove,
      params,
      intent: strings.intents.soundMove(trackName, timecode(start)),
    });
  };

  const removeSound: TimelineActions["removeSound"] = (soundId, soundName) =>
    runBool({
      operation: TIMELINE_OPERATIONS.soundRemove,
      params: { sound: soundId },
      intent: strings.intents.soundRemove(soundName),
    });

  const splitSound: TimelineActions["splitSound"] = (soundId, atSec, soundName, timelineAtSec) =>
    runBool({
      operation: TIMELINE_OPERATIONS.soundSplit,
      params: { sound: soundId, at_sec: roundTime(atSec) },
      intent: strings.intents.soundSplit(soundName, timecode(timelineAtSec)),
    });

  const trimSound: TimelineActions["trimSound"] = (soundId, inSec, outSec, soundName) => {
    const params: Record<string, unknown> = { sound: soundId };
    if (inSec !== null) params["in_sec"] = roundTime(inSec);
    if (outSec !== null) params["out_sec"] = roundTime(outSec);
    return runBool({
      operation: TIMELINE_OPERATIONS.soundTrim,
      params,
      intent: strings.intents.soundTrim(soundName),
    });
  };

  const addTrack: TimelineActions["addTrack"] = (timelineId, kind: TrackKind) =>
    runBool({
      operation: TIMELINE_OPERATIONS.trackAdd,
      params: { timeline: timelineId, kind },
      intent: kind === "video" ? strings.intents.videoTrackAdd : strings.intents.soundTrackAdd,
    });

  const removeVideoTrack: TimelineActions["removeVideoTrack"] = (timelineId, track, trackName) =>
    runBool({
      operation: TIMELINE_OPERATIONS.videoTrackRemove,
      params: { timeline: timelineId, track },
      intent: strings.intents.videoTrackRemove(trackName),
    });

  const moveVideoTrack: TimelineActions["moveVideoTrack"] = (timelineId, track, to, trackName) =>
    runBool({
      operation: TIMELINE_OPERATIONS.videoTrackMove,
      params: { timeline: timelineId, track, to },
      intent:
        to < track
          ? strings.intents.videoTrackUp(trackName)
          : strings.intents.videoTrackDown(trackName),
    });

  const removeSoundTrack: TimelineActions["removeSoundTrack"] = (timelineId, track, trackName) =>
    runBool({
      operation: TIMELINE_OPERATIONS.soundTrackRemove,
      params: { timeline: timelineId, track },
      intent: strings.intents.soundTrackRemove(trackName),
    });

  const renameSoundTrack: TimelineActions["renameSoundTrack"] = (timelineId, track, name) =>
    runBool({
      operation: TIMELINE_OPERATIONS.soundTrackRename,
      params: { timeline: timelineId, track, name },
      intent: strings.intents.soundTrackRename(name),
    });

  const setMute: TimelineActions["setMute"] = (timelineId, target, track, muted, trackName) =>
    runBool({
      operation: TIMELINE_OPERATIONS.mute,
      params: { timeline: timelineId, target, track, muted },
      intent: muted ? strings.intents.muteTrack(trackName) : strings.intents.unmuteTrack(trackName),
    });

  const setVolume: TimelineActions["setVolume"] = (
    timelineId,
    target,
    track,
    volumeDb,
    trackName,
  ) =>
    runBool({
      operation: TIMELINE_OPERATIONS.volume,
      params: { timeline: timelineId, target, track, volume_db: volumeDb },
      intent: strings.intents.volumeTrack(trackName, String(volumeDb)),
    });

  const setSubtitles: TimelineActions["setSubtitles"] = async (
    timelineId,
    subtitles: readonly SubtitleCue[],
  ) => {
    const ok = await runBool({
      operation: TIMELINE_OPERATIONS.subtitleSet,
      params: { timeline: timelineId, subtitles },
      intent: strings.intents.subtitleSet(subtitles.length),
    });
    if (ok) shell.reportNotice(strings.notices.subtitlesSaved);
    return ok;
  };

  const clearSubtitles: TimelineActions["clearSubtitles"] = (timelineId) =>
    runBool({
      operation: TIMELINE_OPERATIONS.subtitleClear,
      params: { timeline: timelineId },
      intent: strings.intents.subtitleClear,
    });

  const exportTimeline: TimelineActions["exportTimeline"] = async (
    timelineId,
    timelineName,
    burnSubtitles,
  ) => {
    const params: Record<string, unknown> = { timeline: timelineId };
    if (burnSubtitles) params["burn_subtitles"] = true;
    const ok = await runBool({
      operation: TIMELINE_OPERATIONS.export,
      params,
      intent: strings.intents.exportTimeline(timelineName),
    });
    if (ok) shell.reportNotice(strings.notices.exportStarted(timelineName));
    return ok;
  };

  const acceptStale: TimelineActions["acceptStale"] = async (recordIds) => {
    const unique = [...new Set(recordIds)];
    if (unique.length === 0) return true;
    const project = shell.project.getSnapshot().projectId;
    if (project === null) {
      shell.reportFailure(new Error(strings.failures.noProject));
      return false;
    }
    try {
      for (const recordId of unique) {
        if (shell.project.getSnapshot().projectId !== project) return false;
        await shell.api.acceptStale(recordId);
      }
      return true;
    } catch (error) {
      shell.reportFailure(error);
      return false;
    }
  };

  const uploadAndAdd: TimelineActions["uploadAndAdd"] = async (file, target) => {
    const { projectId, sessionId } = shell.project.getSnapshot();
    if (projectId === null) {
      shell.reportFailure(new Error(strings.failures.noProject));
      return null;
    }
    try {
      const answer = await shell.api.upload(
        ASSET_ROUTES.upload,
        {
          project: projectId,
          session: sessionId ?? undefined,
          name: file.name,
          mime: file.type === "" ? "application/octet-stream" : file.type,
        },
        file,
      );
      const assetId = uploadedAssetId(answer);
      if (assetId === null) {
        throw new Error(strings.failures.uploadUnknown);
      }
      if (shell.project.getSnapshot().projectId !== projectId) return null;

      if (target.timelineId === null) {
        if (target.kind === "video") {
          return await createTimeline(undefined, [assetId]);
        }
        const createdId = await createTimeline();
        if (createdId === null || openProject() !== projectId) return null;
        await addSound(createdId, assetId, 0, 0);
        return createdId;
      }

      if (target.kind === "video") {
        await addClip(target.timelineId, assetId, target.track, target.startSec, target.trackName);
        return target.timelineId;
      }
      await addSound(target.timelineId, assetId, target.startSec, target.track);
      return target.timelineId;
    } catch (error) {
      shell.reportFailure(error);
      return null;
    }
  };

  const insertAssetFromGallery: TimelineActions["insertAssetFromGallery"] = async (
    timelines,
    activeTimelineId,
    assetId,
    assetName,
    kind,
    _trackCount,
    startSec,
  ) => {
    const targetTimeline =
      timelines.find((entry) => entry.id === activeTimelineId) ?? timelines[0] ?? null;
    const project = openProject();

    if (targetTimeline === null) {
      if (kind === "video") {
        const createdId = await createTimeline(undefined, [assetId]);
        if (createdId !== null) shell.reportNotice(strings.notices.insertedVideo(assetName));
        return createdId;
      }
      const createdId = await createTimeline();
      // The sound goes into the project the timeline was made in, never one opened meanwhile.
      if (createdId === null || openProject() !== project) return null;
      const added = await addSound(createdId, assetId, 0, 0);
      if (added !== null) shell.reportNotice(strings.notices.insertedAudio(assetName));
      return createdId;
    }

    if (kind === "video") {
      const track0Name = strings.tracks.videoSingle;
      const ok = await addClip(targetTimeline.id, assetId, 0, startSec, track0Name);
      if (ok) shell.reportNotice(strings.notices.insertedVideo(assetName));
      return ok ? targetTimeline.id : null;
    }

    const soundId = await addSound(targetTimeline.id, assetId, startSec, 0);
    if (soundId !== null) shell.reportNotice(strings.notices.insertedAudio(assetName));
    return soundId !== null ? targetTimeline.id : null;
  };

  return {
    createTimeline,
    renameTimeline,
    deleteTimeline,
    addClip,
    moveClip,
    removeClip,
    splitClip,
    trimClip,
    replaceClip,
    addSound,
    moveSound,
    removeSound,
    splitSound,
    trimSound,
    addTrack,
    removeVideoTrack,
    moveVideoTrack,
    removeSoundTrack,
    renameSoundTrack,
    setMute,
    setVolume,
    setSubtitles,
    clearSubtitles,
    exportTimeline,
    acceptStale,
    uploadAndAdd,
    citeTimeline: (id, label) => {
      shell.cite({ kind: "timeline", id, label });
    },
    openAssetInGallery: (assetId) => {
      shell.openView(GALLERY_VIEW_ID, { assetId });
    },
    openRightAssets: () => {
      shell.showRightTab(RIGHT_ASSETS_TAB_KIND);
    },
    insertAssetFromGallery,
    reportWarning: (message) => {
      shell.reportFailure(new Error(message));
    },
  };
}
