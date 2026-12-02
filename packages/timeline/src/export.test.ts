/**
 * Unit tests for `timelineExporter` (`timelines/<name>.mp4` + `<name>.srt` entries and partial-selection filtering).
 */
import type { AssetId, ProjectRecord, ProjectState, RecordId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { TIMELINE_EXPORT_FOLDER, timelineExporter } from "./export.ts";
import { TIMELINE_OPERATIONS, type Timeline, type TimelineId } from "./types.ts";

function aid(value: string): AssetId {
  return brandString<AssetId>(value);
}

function rid(value: string): RecordId {
  return brandString<RecordId>(value);
}

function makeState(timelines: Timeline[], records: ProjectRecord[]): ProjectState {
  return standIn<ProjectState>({
    project: {
      id: brandString("proj-1"),
      title: "ExportTest",
      created_at: "2026-12-03T00:00:00.000Z",
      path: "/tmp/export-test",
    },
    head: records.at(-1)?.id ?? rid("root"),
    components: {
      proj: {
        records,
        stale: {},
        superseded: {},
        created_by: {},
        proposals: {},
      },
      timeline: { timelines },
    },
  });
}

function makeTimeline(id: string, name: string, subtitles: Timeline["subtitles"] = []): Timeline {
  return {
    id: brandString<TimelineId>(id),
    name,
    clips: [],
    muted_video_tracks: [],
    video_track_volumes: [],
    track_order: ["video", "sound"],
    sounds: [],
    sound_track_names: [],
    muted_sound_tracks: [],
    sound_track_volumes: [],
    subtitles,
  };
}

function makeEditRecord(
  id: string,
  operation: string,
  params: Record<string, unknown>,
): ProjectRecord {
  return standIn<ProjectRecord>({
    id: rid(id),
    parents: [],
    kind: "operation",
    component: "timeline",
    operation,
    operation_version: "3",
    actor: "user",
    surface: "view",
    turn: null,
    session: null,
    tool_call: null,
    intent: operation,
    params,
    inputs: [],
    outputs: [],
    based_on: null,
    supersedes: [],
    deterministic: false,
    status: "done",
    created_at: "2026-12-03T00:00:00.000Z",
    report: operation === TIMELINE_OPERATIONS.create ? { clips: [], starts: [] } : {},
  });
}

function makeExportRecord(
  id: string,
  timelineParam: string | undefined,
  output: AssetId,
  reportTimeline?: string,
): ProjectRecord {
  return standIn<ProjectRecord>({
    id: rid(id),
    parents: [],
    kind: "operation",
    component: "timeline",
    operation: TIMELINE_OPERATIONS.export,
    operation_version: "1",
    actor: "user",
    surface: "view",
    turn: null,
    session: null,
    tool_call: null,
    intent: "export timeline",
    params: timelineParam === undefined ? {} : { timeline: timelineParam },
    inputs: [],
    outputs: [output],
    based_on: null,
    supersedes: [],
    deterministic: false,
    status: "done",
    created_at: "2026-12-03T00:00:00.000Z",
    ...(reportTimeline === undefined ? {} : { report: { timeline: reportTimeline } }),
  });
}

describe("timelineExporter", () => {
  it("exports latest exported MP4 and UTF-8 SRT subtitles per timeline and skips partial asset selections", async () => {
    const exporter = timelineExporter();
    expect(TIMELINE_EXPORT_FOLDER).toBe("timelines");
    expect(exporter.folder).toBe("timelines");

    const ep1 = makeTimeline("t1", "EP01", [
      { speaker: "Hana", text: "Line one", start_sec: 0, end_sec: 1.5 },
    ]);
    const ep2 = makeTimeline("t2", "");

    const oldExport = makeExportRecord("r1", undefined, aid("old-mp4"), "t1");
    const newExport = makeExportRecord("r2", "t1", aid("new-mp4"), "t1");
    const state = makeState([ep1, ep2], [oldExport, newExport]);

    const full = await exporter.entries(state);
    expect(full.entries).toEqual([
      { path: "EP01.mp4", source: { asset: aid("new-mp4") } },
      {
        path: "EP01.srt",
        source: { text: "1\n00:00:00,000 --> 00:00:01,500\nHana: Line one\n" },
      },
    ]);
    expect(full.manifest).toEqual({
      count: 2,
      exported_videos: 1,
      subtitles_files: 1,
    });

    const partial = await exporter.entries(state, { assets: [aid("new-mp4")] });
    expect(partial.entries).toEqual([]);
    expect(partial.manifest).toEqual({ count: 0 });
  });

  it("ignores exports from deleted timeline incarnations even when the same timeline ID is reused", async () => {
    const exporter = timelineExporter();
    const ep1Old = makeEditRecord("c1", TIMELINE_OPERATIONS.create, {
      timeline: "t1",
      name: "EP01 Old",
      assets: [],
    });
    const ep1DefaultExport = makeExportRecord("e1", undefined, aid("old-t1-mp4"));
    const ep2Create = makeEditRecord("c2", TIMELINE_OPERATIONS.create, {
      timeline: "t2",
      name: "EP02",
      assets: [],
    });
    const ep1Delete = makeEditRecord("d1", TIMELINE_OPERATIONS.delete, { timeline: "t1" });
    const ep1Recreated = makeEditRecord("c3", TIMELINE_OPERATIONS.create, {
      timeline: "t1",
      name: "EP01 Remake",
      assets: [],
    });

    const recordsBeforeNewExport = [ep1Old, ep1DefaultExport, ep2Create, ep1Delete, ep1Recreated];
    const currentTimelines = [makeTimeline("t2", "EP02"), makeTimeline("t1", "EP01 Remake")];
    const beforeNewExport = await exporter.entries(
      makeState(currentTimelines, recordsBeforeNewExport),
    );
    expect(beforeNewExport.entries).toEqual([]);
    expect(beforeNewExport.manifest).toEqual({
      count: 2,
      exported_videos: 0,
      subtitles_files: 0,
    });

    const ep1NewExport = makeExportRecord("e2", "t1", aid("remake-mp4"), "t1");
    const afterNewExport = await exporter.entries(
      makeState(currentTimelines, [...recordsBeforeNewExport, ep1NewExport]),
    );
    expect(afterNewExport.entries).toEqual([
      { path: "EP01 Remake.mp4", source: { asset: aid("remake-mp4") } },
    ]);
    expect(afterNewExport.manifest).toEqual({
      count: 2,
      exported_videos: 1,
      subtitles_files: 0,
    });
  });
});
