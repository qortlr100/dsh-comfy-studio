import type { ProjectAsset, WireState } from "@cs/api/wire";
import type { AssetId, ProjectId, ProjectRecord, RecordId } from "@cs/project/types";
import type { ClipId, SoundId, Timeline, TimelineId } from "@cs/timeline/types";
import { describe, expect, it } from "vitest";
import {
  activeSubtitlesAt,
  clampClipTrimEnd,
  clampClipTrimStart,
  clampSoundTrimEnd,
  clampSoundTrimStart,
  coveredClips,
  exportStatusOf,
  nextTimelineId,
  placeClips,
  placeSounds,
  readTimelineRequest,
  snapStart,
  timecode,
  topClipAt,
  trackGain,
  trackRows,
} from "./timelines.ts";

function isAssetId(value: string): value is AssetId {
  return value !== "";
}
function isRecordId(value: string): value is RecordId {
  return value !== "";
}
function isProjectId(value: string): value is ProjectId {
  return value !== "";
}
function isTimelineId(value: string): value is TimelineId {
  return value !== "";
}
function isClipId(value: string): value is ClipId {
  return value !== "";
}
function isSoundId(value: string): value is SoundId {
  return value !== "";
}
function brandAsset(id: string): AssetId {
  if (!isAssetId(id)) throw new Error("empty");
  return id;
}
function brandRecord(id: string): RecordId {
  if (!isRecordId(id)) throw new Error("empty");
  return id;
}
function brandProject(id: string): ProjectId {
  if (!isProjectId(id)) throw new Error("empty");
  return id;
}
function brandTimeline(id: string): TimelineId {
  if (!isTimelineId(id)) throw new Error("empty");
  return id;
}
function brandClip(id: string): ClipId {
  if (!isClipId(id)) throw new Error("empty");
  return id;
}
function brandSound(id: string): SoundId {
  if (!isSoundId(id)) throw new Error("empty");
  return id;
}

function makeRecord(
  id: string,
  operation: string,
  opts: {
    status?: ProjectRecord["status"];
    params?: Record<string, unknown>;
    outputs?: string[];
    report?: Record<string, unknown>;
    error?: ProjectRecord["error"];
  } = {},
): ProjectRecord {
  return {
    id: brandRecord(id),
    parents: [],
    kind: "operation",
    component: "timeline",
    operation,
    operation_version: "1",
    actor: "user",
    surface: "view",
    turn: null,
    session: null,
    tool_call: null,
    intent: "",
    params: opts.params ?? {},
    inputs: [],
    outputs: (opts.outputs ?? []).map(brandAsset),
    based_on: null,
    supersedes: [],
    deterministic: false,
    status: opts.status ?? "done",
    created_at: "2026-01-01T00:00:00.000Z",
    ...(opts.report === undefined ? {} : { report: opts.report }),
    ...(opts.error === undefined ? {} : { error: opts.error }),
  };
}

function makeAsset(
  id: string,
  mime: string,
  name: string,
  durationSec: number | null,
): ProjectAsset {
  return {
    id: brandAsset(id),
    mime,
    name,
    url: `/api/cs/asset?id=${id}`,
    duration_sec: durationSec,
    made_by: null,
    created_at: "2026-01-01T00:00:00.000Z",
  };
}

function makeState(
  timelines: Timeline[],
  assets: ProjectAsset[],
  records: ProjectRecord[],
  extraProj: {
    created_by?: Record<string, RecordId>;
    stale?: Record<string, RecordId>;
    superseded?: Record<string, RecordId>;
  } = {},
): WireState {
  const assetItems: NonNullable<WireState["components"]["asset"]>["items"] = {};
  for (const a of assets) {
    assetItems[a.id] = {
      id: a.id,
      folder: null,
      tags: [],
      review: "adopted",
      origin: "import",
      added_at: "2026-01-01T00:00:00.000Z",
      record: brandRecord("r0"),
    };
  }
  return {
    project: {
      id: brandProject("p1"),
      title: "Drama",
      created_at: "2026-01-01T00:00:00.000Z",
      path: "/tmp/p1",
    },
    head: brandRecord("r0"),
    tip: brandRecord("r0"),
    components: {
      proj: {
        records,
        created_by: extraProj.created_by ?? {},
        stale: extraProj.stale ?? {},
        superseded: extraProj.superseded ?? {},
        proposals: {},
      },
      asset: { folders: {}, items: assetItems, marks: {} },
      timeline: { timelines },
    },
    progress: {},
    assets,
  };
}

describe("ui-timeline pure model & geometry", () => {
  it("computes clip placement, placeholders, stale vs superseded replacement, and occlusion", () => {
    const v1 = makeAsset("v1", "video/mp4", "shot1.mp4", 3);
    const v1New = makeAsset("v1new", "video/mp4", "shot1_v2.mp4", 3);
    const v2 = makeAsset("v2", "video/mp4", "shot2.mp4", 4);
    const rGenOld = makeRecord("rOld", "gen.run", { outputs: ["v1"] });
    const rGenNew = makeRecord("rNew", "gen.run", { outputs: ["v1new"] });
    const rRender = makeRecord("rWait", "gen.run", {
      status: "running",
      params: { duration_sec: 2.5 },
    });

    const tl: Timeline = {
      id: brandTimeline("t1"),
      name: "1화",
      clips: [
        {
          id: brandClip("cl1"),
          asset: brandAsset("v1"),
          source: null,
          in_sec: null,
          out_sec: 2,
          start_sec: 0,
          track: 0,
        },
        {
          id: brandClip("cl2"),
          asset: null,
          source: { record: brandRecord("rWait"), output: 0 },
          in_sec: null,
          out_sec: null,
          start_sec: 2,
          track: 0,
        },
        {
          id: brandClip("clCovered"),
          asset: brandAsset("v2"),
          source: null,
          in_sec: 0,
          out_sec: 1.5,
          start_sec: 0,
          track: 1,
        },
      ],
      muted_video_tracks: [],
      video_track_volumes: [],
      track_order: ["video", "sound", "video"],
      sounds: [],
      sound_track_names: [],
      muted_sound_tracks: [],
      sound_track_volumes: [],
      subtitles: [],
    };

    const state = makeState([tl], [v1, v1New, v2], [rGenOld, rGenNew, rRender], {
      created_by: {
        v1: brandRecord("rOld"),
        v1new: brandRecord("rNew"),
      },
      superseded: { rOld: brandRecord("rNew") },
    });

    const { clips, tracks, end } = placeClips(state, tl);
    expect(tracks).toBe(2);
    expect(end).toBe(4.5);

    const cl1 = clips.find((c) => c.clip === "cl1");
    const cl2 = clips.find((c) => c.clip === "cl2");
    expect(cl1?.superseded).toBe(true);
    expect(cl1?.stale).toBe(true);
    expect(cl1?.replacementAssetId).toBe("v1new");
    expect(cl1?.acceptStaleRecordId).toBeNull();
    expect(cl2?.status).toBe("rendering");
    expect(cl2?.seconds).toBe(2.5);

    // Track 0 covers Track 1 completely during [0, 1.5].
    expect(topClipAt(clips, 0.5)?.clip).toBe("cl1");
    expect(topClipAt(clips, 2.5)?.clip).toBe("cl2");
    expect(Array.from(coveredClips(clips))).toEqual(["clCovered"]);
    expect(trackRows(tl.track_order, 2, 1)).toEqual([
      { kind: "video", track: 0 },
      { kind: "sound", track: 0 },
      { kind: "video", track: 1 },
    ]);
  });

  it("places sounds, resolves stale marks, and computes dB track gain & subtitles", () => {
    const a1 = makeAsset("a1", "audio/wav", "line1.wav", 2.4);
    const tl: Timeline = {
      id: brandTimeline("t1"),
      name: "",
      clips: [],
      muted_video_tracks: [],
      video_track_volumes: [],
      track_order: ["video", "sound"],
      sounds: [
        {
          id: brandSound("sd1"),
          asset: brandAsset("a1"),
          in_sec: 0.2,
          out_sec: 1.8,
          start_sec: 1,
          track: 0,
        },
      ],
      sound_track_names: ["대사"],
      muted_sound_tracks: [],
      sound_track_volumes: [-6],
      subtitles: [
        { speaker: "민수", text: "안녕", start_sec: 0.5, end_sec: 2 },
        { speaker: "", text: "계속", start_sec: 2.5, end_sec: 4 },
      ],
    };
    const state = makeState([tl], [a1], [], {
      created_by: { a1: brandRecord("rSpeech") },
      stale: { rSpeech: brandRecord("rDocEdit") },
    });

    const { sounds, end } = placeSounds(state, tl);
    expect(end).toBeCloseTo(2.6, 4);
    expect(sounds[0]?.stale).toBe(true);
    expect(sounds[0]?.acceptStaleRecordId).toBe("rSpeech");

    expect(trackGain(0)).toBe(1);
    expect(trackGain(-6)).toBeCloseTo(0.501187, 5);
    expect(trackGain(-40)).toBeCloseTo(0.01, 5);
    expect(trackGain(-60)).toBeCloseTo(0.01, 5);

    expect(activeSubtitlesAt(tl.subtitles, 0.5).map((s) => s.text)).toEqual(["안녕"]);
    expect(activeSubtitlesAt(tl.subtitles, 2.0)).toEqual([]);
    expect(activeSubtitlesAt(tl.subtitles, 3.0).map((s) => s.text)).toEqual(["계속"]);
  });

  it("snaps drags, clamps trims cleanly without overlapping neighbors, and formats timecode", () => {
    expect(snapStart(3.9, 2, [0, 4, 10], 0.2)).toBe(4);
    expect(snapStart(7.9, 2, [0, 10], 0.2)).toBe(8);
    expect(snapStart(0.05, 2, [0, 5], 0.2)).toBe(0);
    expect(timecode(65.4)).toBe("01:05.4");
    expect(timecode(65.4, true)).toBe("01:05");
    expect(nextTimelineId([])).toBe("t1");
    expect(nextTimelineId([{ id: brandTimeline("t1") }, { id: brandTimeline("t2") }])).toBe("t3");

    const v1 = makeAsset("v1", "video/mp4", "a.mp4", 4);
    const placed = placeClips(
      makeState(
        [
          {
            id: brandTimeline("t1"),
            name: "1",
            clips: [
              {
                id: brandClip("cl1"),
                asset: brandAsset("v1"),
                source: null,
                in_sec: 0,
                out_sec: 2,
                start_sec: 0,
                track: 0,
              },
              {
                id: brandClip("cl2"),
                asset: brandAsset("v1"),
                source: null,
                in_sec: 1,
                out_sec: 3,
                start_sec: 3,
                track: 0,
              },
            ],
            muted_video_tracks: [],
            video_track_volumes: [],
            track_order: ["video", "sound"],
            sounds: [],
            sound_track_names: [],
            muted_sound_tracks: [],
            sound_track_volumes: [],
            subtitles: [],
          },
        ],
        [v1],
        [],
      ),
      {
        id: brandTimeline("t1"),
        name: "1",
        clips: [
          {
            id: brandClip("cl1"),
            asset: brandAsset("v1"),
            source: null,
            in_sec: 0,
            out_sec: 2,
            start_sec: 0,
            track: 0,
          },
          {
            id: brandClip("cl2"),
            asset: brandAsset("v1"),
            source: null,
            in_sec: 1,
            out_sec: 3,
            start_sec: 3,
            track: 0,
          },
        ],
        muted_video_tracks: [],
        video_track_volumes: [],
        track_order: ["video", "sound"],
        sounds: [],
        sound_track_names: [],
        muted_sound_tracks: [],
        sound_track_volumes: [],
        subtitles: [],
      },
    ).clips;

    const cl1 = placed[0];
    const cl2 = placed[1];
    if (cl1 === undefined || cl2 === undefined) throw new Error("missing clips");
    // cl1 cannot extend past cl2 start_sec=3.
    expect(clampClipTrimEnd(cl1, 5, placed)).toBe(3);
    // cl2 start_sec=3 cannot extend earlier than cl1 end_sec=2 (in_sec cannot go below 0 either).
    expect(clampClipTrimStart(cl2, -3, placed)).toBe(0);

    const soundItem = {
      sound: "sd1",
      assetId: "a1",
      name: "s",
      assetUrl: null,
      startSec: 0.5,
      endSec: 2.5,
      rawIn: 1,
      rawOut: 3,
      inSec: 1,
      outSec: 3,
      seconds: 2,
      assetSeconds: 4,
      track: 0,
      stale: false,
      acceptStaleRecordId: null,
    };
    expect(clampSoundTrimStart(soundItem, -2)).toBe(0.5);
    expect(clampSoundTrimEnd(soundItem, 5)).toBe(4);
  });

  it("derives live background export state (running, done with MP4+SRT, failed) and request parsing", () => {
    const mp4 = makeAsset("mp4", "video/mp4", "EP01.mp4", 4);
    const srt = makeAsset("srt", "text/srt", "EP01.srt", null);
    const v1 = makeAsset("v1", "video/mp4", "shot1.mp4", 4);
    const tl: Timeline = {
      id: brandTimeline("t1"),
      name: "EP01",
      clips: [
        {
          id: brandClip("cl1"),
          asset: brandAsset("v1"),
          source: null,
          in_sec: null,
          out_sec: null,
          start_sec: 0,
          track: 0,
        },
      ],
      muted_video_tracks: [],
      video_track_volumes: [],
      track_order: ["video", "sound"],
      sounds: [],
      sound_track_names: [],
      muted_sound_tracks: [],
      sound_track_volumes: [],
      subtitles: [],
    };
    const runningRec = makeRecord("rExp1", "timeline.export", {
      status: "running",
      params: { timeline: "t1" },
    });
    const doneRec = makeRecord("rExp2", "timeline.export", {
      status: "done",
      params: { timeline: "t1" },
      outputs: ["mp4", "srt"],
      report: { timeline: "t1" },
    });
    const state = makeState([tl], [v1, mp4, srt], [runningRec]);
    const clips = placeClips(state, tl).clips;
    expect(exportStatusOf("t1", clips, state).state).toBe("running");

    const doneState = makeState([tl], [v1, mp4, srt], [runningRec, doneRec]);
    expect(exportStatusOf("t1", clips, doneState)).toMatchObject({
      state: "done",
      mp4AssetId: "mp4",
      mp4Url: "/api/cs/asset?id=mp4",
      srtAssetId: "srt",
      srtUrl: "/api/cs/asset?id=srt",
    });

    expect(readTimelineRequest({ insertAssetId: "v1", assetKind: "video" })).toEqual({
      kind: "insert",
      assetId: "v1",
      assetKind: "video",
    });
    expect(readTimelineRequest({ timelineId: "t2", clipId: "cl3" })).toEqual({
      kind: "focus",
      timelineId: "t2",
      clipId: "cl3",
      soundId: null,
    });
    expect(readTimelineRequest({})).toBeNull();
  });
});
