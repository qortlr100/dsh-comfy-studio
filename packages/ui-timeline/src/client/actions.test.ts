import type { ProjectAsset, WireState } from "@cs/api/wire";
import type { AssetId, ProjectId, ProjectRecord, RecordId } from "@cs/project/types";
import type { Timeline, TimelineId } from "@cs/timeline/types";
import type { ProjectFeed, RunCall } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import { createTimelineActions, type TimelineShell } from "./actions.ts";

function isRecordId(value: string): value is RecordId {
  return value !== "";
}
function isProjectId(value: string): value is ProjectId {
  return value !== "";
}
function isTimelineId(value: string): value is TimelineId {
  return value !== "";
}
function isAssetId(value: string): value is AssetId {
  return value !== "";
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
function brandAsset(id: string): AssetId {
  if (!isAssetId(id)) throw new Error("empty");
  return id;
}

const dummyRecord: ProjectRecord = {
  id: brandRecord("r1"),
  parents: [],
  kind: "operation",
  component: "timeline",
  operation: null,
  operation_version: null,
  actor: "user",
  surface: "view",
  turn: null,
  session: null,
  tool_call: null,
  intent: "",
  params: {},
  inputs: [],
  outputs: [],
  based_on: null,
  supersedes: [],
  deterministic: false,
  status: "done",
  created_at: "2026-01-01T00:00:00.000Z",
};

function fakeShell(timelines: Timeline[] = [], assets: ProjectAsset[] = []) {
  const runs: RunCall[] = [];
  const acceptedStale: string[] = [];
  const uploads: Array<{ path: string; name: string | undefined }> = [];
  const failures: unknown[] = [];
  const notices: string[] = [];
  const cites: Array<{ kind: string; id: string; label: string }> = [];
  const views: Array<{ viewId: string; target?: Readonly<Record<string, unknown>> }> = [];
  const rightTabs: string[] = [];
  let onCreate: (() => void) | null = null;

  const state: WireState = {
    project: {
      id: brandProject("p1"),
      title: "P1",
      created_at: "2026-01-01T00:00:00.000Z",
      path: "/tmp/p1",
    },
    head: brandRecord("r0"),
    tip: brandRecord("r0"),
    components: {
      proj: {
        records: [],
        created_by: {},
        stale: {},
        superseded: {},
        proposals: {},
      },
      timeline: { timelines },
    },
    progress: {},
    assets,
  };

  let feed: ProjectFeed = {
    projectId: "p1",
    sessionId: "s1",
    phase: "ready",
    state,
    error: null,
    revision: 1,
  };

  const shell: TimelineShell = {
    project: {
      getSnapshot: () => feed,
      subscribe: () => () => undefined,
    },
    api: {
      run: async (call) => {
        runs.push(call);
        if (call.operation === "timeline.create") {
          onCreate?.();
          return {
            ...dummyRecord,
            operation: call.operation,
            report: { timeline: call.params?.["timeline"] ?? "t1" },
          };
        }
        if (call.operation === "timeline.sound_add") {
          return {
            ...dummyRecord,
            operation: call.operation,
            report: { sounds: ["sd1"] },
          };
        }
        return { ...dummyRecord, operation: call.operation ?? null };
      },
      check: () => Promise.resolve([]),
      undo: () => Promise.resolve(),
      redo: () => Promise.resolve(),
      cancelRecord: () => Promise.resolve(dummyRecord),
      acceptStale: (recordId) => {
        acceptedStale.push(recordId);
        return Promise.resolve(dummyRecord);
      },
      decideProposal: () => Promise.reject(new Error("unused")),
      history: () => Promise.reject(new Error("unused")),
      get: () => Promise.reject(new Error("unused")),
      text: () => Promise.reject(new Error("unused")),
      post: () => Promise.reject(new Error("unused")),
      upload: (_path, query) => {
        uploads.push({ path: _path, name: query["name"] });
        return Promise.resolve({ asset: "uploaded-asset" });
      },
    },
    reportFailure: (err) => {
      failures.push(err);
    },
    reportNotice: (msg) => {
      notices.push(msg);
    },
    cite: (citation) => {
      cites.push(citation);
    },
    openView: (viewId, target) => {
      views.push({ viewId, target });
    },
    showRightTab: (kind) => {
      rightTabs.push(kind);
    },
  };

  const closeProject = (): void => {
    feed = { ...feed, projectId: null, state: null, phase: "none" };
  };
  const switchProject = (id: string): void => {
    feed = { ...feed, projectId: brandProject(id) };
  };
  const whenCreating = (hook: () => void): void => {
    onCreate = hook;
  };

  return {
    shell,
    runs,
    acceptedStale,
    uploads,
    failures,
    notices,
    cites,
    views,
    rightTabs,
    closeProject,
    switchProject,
    whenCreating,
  };
}

describe("ui-timeline actions", () => {
  it("stops a chained insert when the user switches projects while the timeline is made", async () => {
    const { shell, runs, notices, switchProject, whenCreating } = fakeShell();
    whenCreating(() => {
      switchProject("p2");
    });
    const actions = createTimelineActions(shell);
    await expect(
      actions.insertAssetFromGallery([], null, "a1", "line.wav", "audio", 1, 0),
    ).resolves.toBeNull();
    expect(runs.map((call) => call.operation)).toEqual(["timeline.create"]);
    expect(notices).toEqual([]);
  });

  it("dispatches clip, sound, track, mute, volume, subtitle, and export operations cleanly", async () => {
    const { shell, runs, notices } = fakeShell();
    const actions = createTimelineActions(shell);

    await expect(actions.createTimeline()).resolves.toBe("t1");
    await actions.addClip("t1", "v1", 0, 1.25, "비디오");
    await actions.trimClip("cl1", 0.5, null, "비디오");
    await actions.trimSound("sd1", null, 2.25, "voice.wav");
    await actions.splitClip("cl1", 1.1, "비디오", 1.1);
    await actions.setVolume("t1", "sound", 0, -6, "사운드 1");
    await actions.setSubtitles("t1", [
      { speaker: "민수", text: "안녕", start_sec: 0, end_sec: 1.5 },
    ]);
    await actions.exportTimeline("t1", "타임라인 1", true);

    expect(runs).toEqual([
      {
        operation: "timeline.create",
        params: { timeline: "t1", assets: [] },
        intent: "타임라인 ‘타임라인 1’ 만들기",
      },
      {
        operation: "timeline.clip_add",
        params: { timeline: "t1", track: 0, start_sec: 1.25 },
        inputs: [{ role: "clip", ref: "v1" }],
        intent: "비디오 00:01.3에 클립 추가",
      },
      {
        operation: "timeline.clip_trim",
        params: { clip: "cl1", in_sec: 0.5 },
        intent: "비디오 클립 길이 자르기",
      },
      {
        operation: "timeline.sound_trim",
        params: { sound: "sd1", out_sec: 2.25 },
        intent: "사운드 ‘voice.wav’ 길이 자르기",
      },
      {
        operation: "timeline.clip_split",
        params: { clip: "cl1", at_sec: 1.1 },
        intent: "비디오 00:01.1에서 클립 분할",
      },
      {
        operation: "timeline.volume",
        params: { timeline: "t1", target: "sound", track: 0, volume_db: -6 },
        intent: "사운드 1 음량 -6 dB로 설정",
      },
      {
        operation: "timeline.subtitle_set",
        params: {
          timeline: "t1",
          subtitles: [{ speaker: "민수", text: "안녕", start_sec: 0, end_sec: 1.5 }],
        },
        intent: "자막 1줄 저장",
      },
      {
        operation: "timeline.export",
        params: { timeline: "t1", burn_subtitles: true },
        intent: "타임라인 ‘타임라인 1’ 내보내기",
      },
    ]);
    expect(notices).toEqual(["자막을 저장했습니다.", "‘타임라인 1’ 내보내기를 시작했습니다."]);
  });

  it("handles Gallery insertion when project has no timelines vs existing timeline, upload, cite, and stale", async () => {
    const empty = fakeShell();
    const emptyActions = createTimelineActions(empty.shell);
    await expect(
      emptyActions.insertAssetFromGallery([], null, "v1", "shot.mp4", "video", 1, 0),
    ).resolves.toBe("t1");
    expect(empty.runs[0]).toMatchObject({
      operation: "timeline.create",
      params: { timeline: "t1", assets: ["v1"] },
    });
    expect(empty.notices).toEqual(["‘shot.mp4’을(를) 타임라인에 넣었습니다."]);

    const existingTimeline: Timeline = {
      id: brandTimeline("t1"),
      name: "EP01",
      clips: [],
      muted_video_tracks: [],
      video_track_volumes: [],
      track_order: ["video", "sound"],
      sounds: [],
      sound_track_names: [],
      muted_sound_tracks: [],
      sound_track_volumes: [],
      subtitles: [],
    };
    const withTl = fakeShell([existingTimeline]);
    const tlActions = createTimelineActions(withTl.shell);

    await expect(
      tlActions.insertAssetFromGallery([existingTimeline], "t1", "a1", "voice.wav", "audio", 1, 2),
    ).resolves.toBe("t1");
    expect(withTl.runs[0]).toMatchObject({
      operation: "timeline.sound_add",
      params: { timeline: "t1", asset: "a1", start_sec: 2, track: 0 },
    });

    await tlActions.uploadAndAdd(new File(["v"], "up.mp4", { type: "video/mp4" }), {
      timelineId: "t1",
      timelineName: "EP01",
      kind: "video",
      track: 0,
      trackName: "비디오",
      startSec: 0,
    });
    expect(withTl.uploads).toEqual([{ path: "/api/cs/asset/upload", name: "up.mp4" }]);
    expect(withTl.runs[1]).toMatchObject({
      operation: "timeline.clip_add",
      inputs: [{ role: "clip", ref: "uploaded-asset" }],
    });

    await tlActions.acceptStale(["r1", "r1", "r2"]);
    expect(withTl.acceptedStale).toEqual(["r1", "r2"]);

    tlActions.citeTimeline("t1", "EP01");
    expect(withTl.cites).toEqual([{ kind: "timeline", id: "t1", label: "EP01" }]);
    tlActions.openAssetInGallery("mp4");
    expect(withTl.views).toEqual([{ viewId: "cs-gallery", target: { assetId: "mp4" } }]);
    tlActions.openRightAssets();
    expect(withTl.rightTabs).toEqual(["cs-right-assets"]);

    withTl.closeProject();
    await expect(withTl.shell.api.run({ operation: "noop" })).resolves.toBeTruthy();
    await tlActions.createTimeline();
    expect(withTl.failures).toHaveLength(1);
    expect(brandAsset("a1")).toBe("a1");
  });
});
