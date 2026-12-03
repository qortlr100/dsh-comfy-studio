import type { WireState } from "@cs/api/wire";
import type {} from "@cs/asset/types";
import { CANVAS_NODE_KINDS, type NodeId } from "@cs/canvas/types";
import type {} from "@cs/document/types";
import type { AssetId, ProjectId, ProjectRecord, RecordId } from "@cs/project/types";
import type { ClipId, TimelineId } from "@cs/timeline/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import {
  boxOf,
  buildAddMenuSections,
  buildCanvasCards,
  buildCanvasGraph,
  clampZoom,
  cubicEdgePath,
  fitViewport,
  targetForNode,
  wheelZoomFactor,
} from "./graph.ts";

const assetId = (value: string): AssetId => brandString<AssetId>(value);
const projectId = (value: string): ProjectId => brandString<ProjectId>(value);
const recordId = (value: string): RecordId => brandString<RecordId>(value);
const timelineId = (value: string): TimelineId => brandString<TimelineId>(value);
const clipId = (value: string): ClipId => brandString<ClipId>(value);
const nodeId = (value: string): NodeId => brandString<NodeId>(value);

function baseRecord(fields: Partial<ProjectRecord> & { id: RecordId }): ProjectRecord {
  return {
    parents: [],
    kind: "operation",
    component: "proj",
    operation: null,
    operation_version: "1",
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
    created_at: "2026-12-03T00:00:00.000Z",
    ...fields,
  };
}

function makeState(): WireState {
  const a1 = assetId("1".repeat(64));
  const a2 = assetId("2".repeat(64));
  const b1 = assetId("3".repeat(64));
  const rDoc = recordId("r-doc");
  const rGen1 = recordId("r-gen-1");
  const rGen2 = recordId("r-gen-2");
  const rTl = recordId("r-tl");

  return {
    project: {
      id: projectId("p1"),
      title: "테스트 프로젝트",
      created_at: "2026-12-03T00:00:00.000Z",
      path: "/tmp/p1",
    },
    head: rTl,
    tip: rTl,
    progress: {},
    assets: [
      {
        id: a1,
        name: "scene-v1.png",
        mime: "image/png",
        url: `/api/cs/asset?id=${a1}`,
        thumb_url: `/api/cs/asset/thumb?id=${a1}`,
        made_by: "cs_gen_run",
        width: 512,
        height: 512,
      },
      {
        id: a2,
        name: "scene-v2.png",
        mime: "image/png",
        url: `/api/cs/asset?id=${a2}`,
        thumb_url: `/api/cs/asset/thumb?id=${a2}`,
        made_by: "cs_gen_run",
        width: 512,
        height: 512,
      },
    ],
    components: {
      proj: {
        records: [
          baseRecord({
            id: rDoc,
            component: "doc",
            operation: "doc.create",
            surface: "chat",
            actor: "agent",
            params: { name: "1화 대본" },
            created_at: "2026-12-03T00:01:00.000Z",
            finished_at: "2026-12-03T00:01:00.000Z",
          }),
          baseRecord({
            id: rGen1,
            component: "generation",
            operation: "gen.run",
            surface: "chat",
            actor: "agent",
            params: { workflow: "wf1", label: "오프닝 샷", source_docs: [rDoc] },
            inputs: [
              { role: "reference", ref: { document: rDoc, version: 1 }, resolved_asset: null },
            ],
            outputs: [a1],
            created_at: "2026-12-03T00:02:00.000Z",
            finished_at: "2026-12-03T00:02:30.000Z",
          }),
          baseRecord({
            id: rGen2,
            component: "generation",
            operation: "gen.run",
            params: { workflow: "wf1", label: "오프닝 샷", retake_of: rGen1, source_docs: [rDoc] },
            inputs: [
              { role: "reference", ref: { document: rDoc, version: 1 }, resolved_asset: null },
            ],
            outputs: [a2],
            based_on: rGen1,
            created_at: "2026-12-03T00:03:00.000Z",
            finished_at: "2026-12-03T00:03:30.000Z",
          }),
          baseRecord({
            id: rTl,
            component: "timeline",
            operation: "timeline.create",
            params: { name: "1화 편집" },
            created_at: "2026-12-03T00:04:00.000Z",
            finished_at: "2026-12-03T00:04:10.000Z",
          }),
        ],
        stale: { [rGen2]: rDoc },
        superseded: { [rGen1]: rGen2 },
        created_by: { [a1]: rGen1, [a2]: rGen2 },
        proposals: {},
      },
      doc: {
        items: {
          [rDoc]: {
            id: rDoc,
            kind: "markdown",
            name: "1화 대본",
            content: b1,
            chars: 420,
            url: null,
            versions: [],
            created_at: "2026-12-03T00:01:00.000Z",
            updated_at: "2026-12-03T00:01:00.000Z",
          },
        },
      },
      timeline: {
        timelines: [
          {
            id: timelineId("t1"),
            name: "1화 편집",
            clips: [
              {
                id: clipId("c1"),
                asset: a2,
                source: { record: rGen2, output: 0 },
                in_sec: null,
                out_sec: 3,
                start_sec: 0,
                track: 0,
              },
            ],
            muted_video_tracks: [],
            video_track_volumes: [0],
            track_order: ["video"],
            sounds: [],
            sound_track_names: [],
            muted_sound_tracks: [],
            sound_track_volumes: [],
            subtitles: [],
          },
        ],
      },
      asset: {
        items: {
          [a1]: {
            id: a1,
            review: "pending",
            origin: "output",
            folder: null,
            tags: [],
            added_at: "2026-12-03T00:02:30.000Z",
            record: rGen1,
          },
          [a2]: {
            id: a2,
            review: "adopted",
            origin: "output",
            folder: null,
            tags: [],
            added_at: "2026-12-03T00:03:30.000Z",
            record: rGen2,
          },
        },
        folders: {},
        marks: {},
      },
      canvas: {
        order: [nodeId("n-doc"), nodeId("n-gen"), nodeId("n-tl")],
        assets: {},
        nodes: {
          "n-doc": {
            kind: CANVAS_NODE_KINDS.document,
            name: null,
            versions: [rDoc],
            item_id: rDoc,
            position: { x: 40, y: 20, width: null, height: null },
          },
          "n-gen": {
            kind: CANVAS_NODE_KINDS.generation,
            name: null,
            versions: [rGen1, rGen2],
            position: { x: 560, y: 20, width: null, height: null },
          },
          "n-tl": {
            kind: CANVAS_NODE_KINDS.timeline,
            name: null,
            versions: [rTl],
            item_id: "t1",
            position: { x: 820, y: 20, width: null, height: null },
          },
        },
      },
    },
  };
}

describe("canvas graph builder", () => {
  it("builds nodes, lineage + timeline clip edges, stale propagation, version views, and cards", () => {
    const state = makeState();
    const graph = buildCanvasGraph(state, [{ name: "gen.run", label: "워크플로 실행" }]);

    expect(graph.nodes.map((n) => n.id)).toEqual(["n-doc", "n-gen", "n-tl"]);
    const genNode = graph.byId.get("n-gen");
    const tlNode = graph.byId.get("n-tl");
    expect(genNode?.versions).toEqual(["r-gen-1", "r-gen-2"]);
    expect(genNode?.flags.stale).toBe(true);
    expect(tlNode?.flags.stale).toBe(true);
    expect(tlNode?.acceptStaleIds).toEqual(["r-gen-2"]);
    expect(graph.edges).toEqual([
      { from: "n-doc", to: "n-gen", role: "reference" },
      { from: "n-gen", to: "n-tl", role: "clip" },
    ]);
    expect(graph.usedNodes).toEqual({
      "n-gen": ["n-doc"],
      "n-tl": ["n-gen"],
    });

    if (genNode === undefined) throw new Error("missing gen node");
    const v1 = graph.atVersion(genNode, recordId("r-gen-1"));
    expect(v1.record.id).toBe("r-gen-1");
    expect(v1.flags.superseded).toBe(true);
    expect(v1.preview).toBe("1".repeat(64));

    const cards = buildCanvasCards(graph.nodes, (n) => boxOf(n));
    expect(cards.find((c) => c.id === "n-gen")).toMatchObject({
      versions: 2,
      shown: "r-gen-2",
      x: 560,
      y: 20,
      width: 224,
      height: 140,
      stale: true,
    });
  });

  it("derives AddMenu placement status, jump targets, SVG paths, and viewport helpers", () => {
    const state = makeState();
    const graph = buildCanvasGraph(state, []);
    const sections = buildAddMenuSections(state, graph);
    const docs = sections.find((s) => s.id === "documents");
    expect(docs?.items[0]?.nodeId).toBe("n-doc");
    const assets = sections.find((s) => s.id === "assets");
    expect(assets?.items.every((item) => item.nodeId === "n-gen")).toBe(true);

    const tlNode = graph.byId.get("n-tl");
    const docNode = graph.byId.get("n-doc");
    if (docNode === undefined || tlNode === undefined) throw new Error("missing nodes");
    expect(targetForNode(docNode)).toEqual({
      cite: { kind: "document", id: "r-doc", label: "1화 대본" },
      screen: { viewId: "cs-document", target: { documentId: "r-doc" } },
    });
    expect(targetForNode(tlNode).cite).toEqual({
      kind: "timeline",
      id: "t1",
      label: "1화 편집",
    });

    const path = cubicEdgePath(boxOf(docNode), boxOf(tlNode), 1);
    expect(path.startsWith("M ")).toBe(true);

    const fit = fitViewport([boxOf(docNode), boxOf(tlNode)], { width: 1000, height: 600 });
    expect(clampZoom(fit.zoom)).toBe(fit.zoom);
    expect(wheelZoomFactor({ deltaY: -100, deltaMode: 0, ctrlKey: false })).toBeGreaterThan(1);
  });
});
