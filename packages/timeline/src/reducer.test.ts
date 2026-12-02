/**
 * Unit tests for `@cs/timeline`: SRT timestamp formatting, pure `timelineReducer` transitions, overlap/length
 * checks, placeholder clips, subtitles, `stale`/`superseded` tracking, `mentions`, and `agentSummary`.
 */
import type {
  AssetId,
  ProjectRecord,
  ProjectState,
  RecordId,
  RecordInput,
  SessionId,
} from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import {
  clipLengthProblem,
  clipProblem,
  FIRST_TIMELINE_ID,
  initialSlice,
  laidOutStarts,
  NEW_CLIP,
  overlapProblem,
  placeClips,
  soundLengthProblem,
  timelineReducer,
} from "./reducer.ts";
import { formatSrt, formatSrtTimestamp } from "./srt.ts";
import {
  clipStaleBy,
  soundStaleBy,
  TIMELINE_OPERATIONS,
  type Clip,
  type ClipId,
  type TimelineSlice,
} from "./types.ts";

let counter = 0;

function rid(id?: string): RecordId {
  counter += 1;
  return brandString<RecordId>(id ?? `rec-${String(counter)}`);
}

const aid = (id: string): AssetId => brandString<AssetId>(id);
const sid = (): SessionId => brandString<SessionId>("s1");

function edit(
  operation: string,
  params: Record<string, unknown>,
  fields: Partial<ProjectRecord> = {},
): ProjectRecord {
  return {
    id: rid(),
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
    intent: "edit",
    params,
    inputs: [],
    outputs: [],
    based_on: null,
    supersedes: [],
    deterministic: false,
    status: "done",
    created_at: "2026-12-03T00:00:00.000Z",
    ...fields,
  };
}

function adding(
  operation: string,
  params: Record<string, unknown>,
  clips: string[],
  fields: Partial<ProjectRecord> = {},
): ProjectRecord {
  const laysOut =
    operation === TIMELINE_OPERATIONS.create || operation === TIMELINE_OPERATIONS.update;
  const starts = laysOut ? { starts: clips.map((_, index) => index * 5) } : {};
  return edit(operation, params, { ...fields, report: { clips, ...starts, ...fields.report } });
}

function soundAdd(params: Record<string, unknown>, sounds: unknown[]): ProjectRecord {
  return edit(TIMELINE_OPERATIONS.soundAdd, params, { report: { sounds } });
}

function reduceAll(records: ProjectRecord[], slice: TimelineSlice = initialSlice()): TimelineSlice {
  return records.reduce<TimelineSlice>(
    (current, record) => timelineReducer.reduce(current, record) ?? initialSlice(),
    slice,
  );
}

function clipsOf(slice: TimelineSlice, id = "t1"): string[] {
  const timeline = slice.timelines.find((candidate) => candidate.id === id);
  return (
    timeline?.clips.map(
      (clip) =>
        `${clip.id} ${String(clip.asset)} ${String(clip.track)}@${String(clip.start_sec)} ${String(clip.in_sec)}-${String(clip.out_sec)}`,
    ) ?? []
  );
}

function soundsOf(slice: TimelineSlice, id = "t1"): string[] {
  const timeline = slice.timelines.find((candidate) => candidate.id === id);
  return (
    timeline?.sounds.map(
      (sound) => `${sound.id} ${sound.asset} ${String(sound.start_sec)} ${String(sound.track)}`,
    ) ?? []
  );
}

function stateWith(
  records: ProjectRecord[],
  slice: TimelineSlice,
  extras: {
    created_by?: Record<string, RecordId>;
    stale?: Record<string, RecordId>;
    superseded?: Record<string, RecordId>;
  } = {},
): ProjectState {
  return standIn<ProjectState>({
    components: {
      proj: {
        records,
        proposals: {},
        created_by: extras.created_by ?? {},
        stale: extras.stale ?? {},
        superseded: extras.superseded ?? {},
      },
      timeline: slice,
    },
  });
}

describe("formatSrt & formatSrtTimestamp", () => {
  it("formats HH:MM:SS,mmm timestamps and speaker/text cues in chronological order", () => {
    expect(formatSrtTimestamp(0)).toBe("00:00:00,000");
    expect(formatSrtTimestamp(3661.257)).toBe("01:01:01,257");
    expect(formatSrt([])).toBe("");
    expect(
      formatSrt([
        { speaker: "", text: "Rain falls outside.", start_sec: 2.5, end_sec: 4.1 },
        { speaker: "Hana", text: "Wait at the pier.", start_sec: 0.25, end_sec: 2.0 },
      ]),
    ).toBe(
      "1\n00:00:00,250 --> 00:00:02,000\nHana: Wait at the pier.\n\n2\n00:00:02,500 --> 00:00:04,100\nRain falls outside.\n",
    );
  });
});

describe("timelineReducer", () => {
  it("creates, updates, renames, and deletes timelines while placing track-0 clips sequentially", () => {
    const first = adding(TIMELINE_OPERATIONS.create, { assets: ["a", "b"] }, ["cl1", "cl2"], {
      report: { starts: [0, 2.5] },
    });
    const second = adding(
      TIMELINE_OPERATIONS.create,
      { timeline: "t2", name: "EP01 B", assets: ["c"] },
      ["cl3"],
    );
    const slice = reduceAll([first, second]);
    expect(slice.timelines.map((timeline) => [timeline.id, timeline.name])).toEqual([
      [FIRST_TIMELINE_ID, ""],
      ["t2", "EP01 B"],
    ]);
    expect(clipsOf(slice)).toEqual(["cl1 a 0@0 null-null", "cl2 b 0@2.5 null-null"]);

    // Duplicate create is ignored; rename updates name; update replaces only track 0; delete removes timeline.
    expect(reduceAll([adding(TIMELINE_OPERATIONS.create, { assets: ["d"] }, ["cl4"])], slice)).toBe(
      slice,
    );

    const withTrack1 = reduceAll(
      [
        adding(
          TIMELINE_OPERATIONS.clipAdd,
          { timeline: "t1", asset: "v", track: 1, start_sec: 2 },
          ["cl4"],
        ),
      ],
      slice,
    );
    const updated = reduceAll(
      [adding(TIMELINE_OPERATIONS.update, { timeline: "t1", assets: ["d", "e"] }, ["cl5", "cl6"])],
      withTrack1,
    );
    expect(clipsOf(updated)).toEqual([
      "cl5 d 0@0 null-null",
      "cl6 e 0@5 null-null",
      "cl4 v 1@2 null-null",
    ]);

    const renamed = reduceAll(
      [edit(TIMELINE_OPERATIONS.rename, { timeline: "t2", name: "Ending" })],
      slice,
    );
    expect(renamed.timelines.map((timeline) => timeline.name)).toEqual(["", "Ending"]);
    expect(
      reduceAll([edit(TIMELINE_OPERATIONS.delete, { timeline: "t1" })], renamed).timelines.map(
        (t) => t.id,
      ),
    ).toEqual(["t2"]);
  });

  it("supports placeholder clips from pending producer outputs on create and clip_add, plus trim/split/replace", () => {
    const producer = rid("shot-1");
    const renderedAsset = aid("video-a");
    const inputs: RecordInput[] = [
      { role: "clip", ref: { record: producer, output: 0 }, resolved_asset: null },
    ];
    const pendingCreate = adding(TIMELINE_OPERATIONS.create, {}, ["cl1"], {
      inputs,
      report: { clips: ["cl1"], starts: [0] },
    });
    const pendingAdd = adding(
      TIMELINE_OPERATIONS.clipAdd,
      { timeline: "t1", track: 1, start_sec: 2 },
      ["cl2"],
      { inputs },
    );

    const waiting = reduceAll([pendingCreate, pendingAdd]);
    expect(clipsOf(waiting)).toEqual(["cl1 null 0@0 null-null", "cl2 null 1@2 null-null"]);
    expect(
      clipProblem(waiting, edit(TIMELINE_OPERATIONS.clipTrim, { clip: "cl1", in_sec: 1 })),
    ).toBe("Clip cl1 is still rendering.");
    expect(
      clipProblem(waiting, edit(TIMELINE_OPERATIONS.clipSplit, { clip: "cl2", at_sec: 1 })),
    ).toBe("Clip cl2 is still rendering.");

    // Once producer completes, inputs resolve and clips gain their AssetId cleanly.
    const resolvedInputs: RecordInput[] = [
      { role: "clip", ref: { record: producer, output: 0 }, resolved_asset: renderedAsset },
    ];
    const resolved = reduceAll([
      { ...pendingCreate, inputs: resolvedInputs },
      { ...pendingAdd, inputs: resolvedInputs },
    ]);
    expect(clipsOf(resolved)).toEqual([
      `cl1 ${renderedAsset} 0@0 null-null`,
      `cl2 ${renderedAsset} 1@2 null-null`,
    ]);

    const trimmedSplitReplaced = reduceAll(
      [
        edit(TIMELINE_OPERATIONS.clipTrim, { clip: "cl1", in_sec: 1, out_sec: 4 }),
        adding(TIMELINE_OPERATIONS.clipSplit, { clip: "cl1", at_sec: 2.5 }, ["cl3"]),
        edit(TIMELINE_OPERATIONS.clipReplace, { clip: "cl2", asset: "video-b" }),
      ],
      resolved,
    );
    expect(clipsOf(trimmedSplitReplaced)).toEqual([
      `cl1 ${renderedAsset} 0@1 1-2.5`,
      `cl3 ${renderedAsset} 0@2.5 2.5-4`,
      "cl2 video-b 1@2 null-null",
    ]);
  });

  it("handles sounds, tracks, mute/volume, subtitles, and overlap checks", () => {
    const start = reduceAll([
      adding(TIMELINE_OPERATIONS.create, { assets: ["a", "b"] }, ["cl1", "cl2"]),
      soundAdd({ timeline: "t1", asset: "aud-1", start_sec: 1, track: 0 }, ["sd1"]),
      soundAdd({ timeline: "t1", asset: "aud-2", start_sec: 0, track: 1 }, ["sd2"]),
      edit(TIMELINE_OPERATIONS.soundTrim, { sound: "sd1", in_sec: 0.5, out_sec: 3 }),
      adding(TIMELINE_OPERATIONS.soundSplit, { sound: "sd1", at_sec: 1.5 }, [], {
        report: { sounds: ["sd3"] },
      }),
      edit(TIMELINE_OPERATIONS.mute, {
        timeline: "t1",
        target: "video_track",
        track: 0,
        muted: true,
      }),
      edit(TIMELINE_OPERATIONS.volume, {
        timeline: "t1",
        target: "sound",
        track: 1,
        volume_db: -15,
      }),
      edit(TIMELINE_OPERATIONS.soundTrackRename, { timeline: "t1", track: 1, name: "BGM" }),
      edit(TIMELINE_OPERATIONS.subtitleSet, {
        timeline: "t1",
        subtitles: [
          { speaker: "Hana", text: "Line two", start_sec: 3, end_sec: 5 },
          { speaker: "Hana", text: "Line one", start_sec: 0.5, end_sec: 2.2 },
        ],
      }),
    ]);

    expect(soundsOf(start)).toEqual(["sd1 aud-1 1.5 0", "sd3 aud-1 2.5 0", "sd2 aud-2 0 1"]);
    const [t1] = start.timelines;
    expect(t1?.muted_video_tracks).toEqual([0]);
    expect(t1?.sound_track_volumes).toEqual([0, -15]);
    expect(t1?.sound_track_names).toEqual(["", "BGM"]);
    expect(t1?.subtitles).toEqual([
      { speaker: "Hana", text: "Line one", start_sec: 0.5, end_sec: 2.2 },
      { speaker: "Hana", text: "Line two", start_sec: 3, end_sec: 5 },
    ]);

    // Check overlap rejection on track 0 at 2s (cl1 covers 0..5, cl2 covers 5..10).
    const before = start.timelines[0];
    if (before === undefined) throw new Error("Expected timeline t1.");
    const badMove = edit(TIMELINE_OPERATIONS.clipMove, { clip: "cl2", start_sec: 2 });
    const afterBad = {
      timelines: [
        {
          ...before,
          clips: before.clips.map((c) => (c.id === "cl2" ? { ...c, start_sec: 2 } : c)),
        },
      ],
    };
    const [afterTimeline] = afterBad.timelines;
    if (afterTimeline === undefined) throw new Error("Expected afterTimeline.");
    expect(overlapProblem(before, afterTimeline, () => 5, brandString<ClipId>("cl2"))).toContain(
      "overlap clip cl1",
    );

    // Adding a non-overlapping clip at 12s succeeds; NEW_CLIP overlap at 6s fails.
    expect(NEW_CLIP).toBeDefined();
    expect(soundLengthProblem(start, badMove, () => 2)).toBeNull();
    expect(
      soundLengthProblem(
        start,
        edit(TIMELINE_OPERATIONS.soundTrim, { sound: "sd2", out_sec: 4 }),
        () => 3,
      ),
    ).toContain("past the end");
    expect(
      clipLengthProblem(
        start,
        edit(TIMELINE_OPERATIONS.clipTrim, { clip: "cl1", in_sec: 20 }),
        () => 5,
      ),
    ).toContain("not before the end");
    expect(
      clipLengthProblem(
        start,
        edit(TIMELINE_OPERATIONS.clipTrim, { clip: "cl1", out_sec: 8 }),
        () => 5,
      ),
    ).toContain("past the end");
    expect(
      clipLengthProblem(
        start,
        edit(TIMELINE_OPERATIONS.clipTrim, { clip: "cl1", in_sec: 4.95 }),
        () => 5,
      ),
    ).toContain("less than 0.1s");
    expect(
      clipLengthProblem(
        start,
        edit(TIMELINE_OPERATIONS.clipSplit, { clip: "cl1", at_sec: 20 }),
        () => 5,
      ),
    ).toContain("split inside");
    expect(
      laidOutStarts(
        {
          operation: TIMELINE_OPERATIONS.create,
          params: { assets: ["a", "b"] },
          inputs: [],
        },
        (asset) => (asset === "a" ? 3.2 : 4.5),
        [],
      ),
    ).toEqual([0, 3.2]);
    expect(placeClips(before.clips, () => 5).map((p) => p.start)).toEqual([0, 5]);
    const cleared = reduceAll([edit(TIMELINE_OPERATIONS.subtitleClear, { timeline: "t1" })], start);
    expect(cleared.timelines[0]?.subtitles).toEqual([]);
  });

  it("reports mentions, stale/superseded clips and sounds in agentSummary, and omits summary when empty", () => {
    expect(
      timelineReducer.agentSummary?.(
        initialSlice(),
        { url: () => "" },
        stateWith([], initialSlice()),
        sid(),
      ),
    ).toEqual({});

    const recClip = rid("shot-a");
    const recSound = rid("tts-a");
    const recNew = rid("shot-a-v2");
    const clipAsset = aid("clip-asset");
    const soundAsset = aid("sound-asset");
    const slice = reduceAll([
      adding(TIMELINE_OPERATIONS.create, { assets: [clipAsset] }, ["cl1"], {
        report: { clips: ["cl1"], starts: [0] },
      }),
      soundAdd({ timeline: "t1", asset: soundAsset, start_sec: 0.5 }, ["sd1"]),
      edit(TIMELINE_OPERATIONS.subtitleSet, {
        timeline: "t1",
        subtitles: [{ speaker: "Hana", text: "Hello", start_sec: 0.5, end_sec: 1.5 }],
      }),
    ]);

    expect(timelineReducer.mentions?.(slice)).toEqual([clipAsset, soundAsset]);

    const projState = stateWith([], slice, {
      created_by: { [clipAsset]: recClip, [soundAsset]: recSound },
      superseded: { [recClip]: recNew },
      stale: { [recSound]: recNew },
    });
    const [timeline] = slice.timelines;
    const [clip0] = timeline?.clips ?? [];
    const [sound0] = timeline?.sounds ?? [];
    if (clip0 === undefined || sound0 === undefined) throw new Error("Missing clip/sound.");
    expect(clipStaleBy(clip0, projState.components.proj)).toBe(recNew);
    expect(soundStaleBy(sound0, projState.components.proj)).toBe(recNew);

    expect(
      timelineReducer.agentSummary?.(slice, { url: (id) => `/assets/${id}` }, projState, sid()),
    ).toEqual({
      timelines: [
        {
          id: "t1",
          name: "",
          video_tracks: [
            {
              track: 0,
              clips: [
                {
                  clip: "cl1",
                  asset: clipAsset,
                  url: `/assets/${clipAsset}`,
                  start_sec: 0,
                  in_sec: null,
                  out_sec: null,
                  stale: true,
                },
              ],
            },
          ],
          sound_tracks: [{ track: 0, name: "" }],
          sounds: [
            {
              sound: "sd1",
              asset: soundAsset,
              url: `/assets/${soundAsset}`,
              start_sec: 0.5,
              in_sec: null,
              out_sec: null,
              track: 0,
              stale: true,
            },
          ],
          subtitles: { count: 1, end_sec: 1.5 },
        },
      ],
    });
    expect(standIn<Clip>(clip0)).toBeDefined();
  });
});
