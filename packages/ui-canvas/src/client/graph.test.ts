import type { WireState } from "@cs/api/wire";
import type {} from "@cs/asset/types";
import { CANVAS_NODE_KINDS, type NodeId } from "@cs/canvas/types";
import type {} from "@cs/character/types";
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
    // Locations and styles open in their sub-tab of the reference view (`cs-character`).
    expect(targetForNode({ ...docNode, kind: "location", itemId: "l1", title: "옥상" })).toEqual({
      cite: { kind: "location", id: "l1", label: "옥상" },
      screen: { viewId: "cs-character", target: { locationId: "l1" } },
    });
    expect(targetForNode({ ...docNode, kind: "style", itemId: "s1", title: "누아르" })).toEqual({
      cite: { kind: "style", id: "s1", label: "누아르" },
      screen: { viewId: "cs-character", target: { styleId: "s1" } },
    });
    expect(targetForNode(tlNode)).toEqual({
      cite: {
        kind: "timeline",
        id: "t1",
        label: "1화 편집",
      },
      screen: {
        viewId: "cs-timeline",
        target: { timelineId: "t1" },
      },
    });

    const path = cubicEdgePath(boxOf(docNode), boxOf(tlNode), 1);
    expect(path.startsWith("M ")).toBe(true);

    const fit = fitViewport([boxOf(docNode), boxOf(tlNode)], { width: 1000, height: 600 });
    expect(clampZoom(fit.zoom)).toBe(fit.zoom);
    expect(wheelZoomFactor({ deltaY: -100, deltaMode: 0, ctrlKey: false })).toBeGreaterThan(1);
  });

  it("resolves historical document snapshots via doc.versions, reports, and revisions", () => {
    const base = makeState();
    const docId = recordId("r-doc");
    const docV2 = recordId("r-doc-v2");
    const docV3 = recordId("r-doc-v3");
    const b1 = assetId("3".repeat(64));
    const b2 = assetId("4".repeat(64));
    const b3 = assetId("5".repeat(64));

    const v1Record = baseRecord({
      id: docId,
      component: "doc",
      operation: "doc.create",
      params: { name: "초안 제목", content: "초안 본문" },
      report: {
        document: {
          kind: "markdown",
          name: "초안 제목",
          content: b1,
          chars: 11,
          url: null,
        },
      },
    });
    const v2Record = baseRecord({
      id: docV2,
      component: "doc",
      operation: "doc.update",
      params: { doc: docId, name: "2차 제목", content: "2차 본문" },
      report: {
        document: docId,
        name: "2차 제목",
        content: b2,
        chars: 22,
      },
    });
    const v3Record = baseRecord({
      id: docV3,
      component: "doc",
      operation: "doc.update",
      params: { doc: docId, name: "최종 제목", content: "최종 본문" },
      report: {
        document: docId,
        name: "최종 제목",
        content: b3,
        chars: 33,
      },
    });

    const baseCanvas = base.components.canvas;
    const baseDocNode = baseCanvas?.nodes["n-doc"];
    if (baseCanvas === undefined || baseDocNode === undefined) {
      throw new Error("missing base canvas doc node");
    }

    const withHistory: WireState = {
      ...base,
      components: {
        ...base.components,
        proj: {
          ...base.components.proj,
          records: [v1Record, v2Record, v3Record],
        },
        doc: {
          items: {
            [docId]: {
              id: docId,
              kind: "markdown",
              name: "최종 제목",
              content: b3,
              chars: 33,
              url: null,
              versions: [
                {
                  content: b2,
                  name: "2차 제목",
                  chars: 22,
                  record: docV3,
                  actor: "user",
                  created_at: "2026-12-03T00:02:00.000Z",
                },
                {
                  content: b1,
                  name: "초안 제목",
                  chars: 11,
                  record: docV2,
                  actor: "user",
                  created_at: "2026-12-03T00:01:00.000Z",
                },
              ],
              created_at: "2026-12-03T00:00:00.000Z",
              updated_at: "2026-12-03T00:02:00.000Z",
            },
          },
          revisions: {
            [docId]: [
              { record: docId, content: b1, sources: [] },
              { record: docV2, content: b2, sources: [] },
              { record: docV3, content: b3, sources: [] },
            ],
          },
        },
        canvas: {
          ...baseCanvas,
          nodes: {
            ...baseCanvas.nodes,
            "n-doc": {
              ...baseDocNode,
              versions: [docId, docV2, docV3],
            },
          },
        },
      },
    };

    const g1 = buildCanvasGraph(withHistory, []);
    const node1 = g1.byId.get("n-doc");
    if (node1 === undefined) throw new Error("missing doc node");
    expect(node1.title).toBe("최종 제목");
    expect(node1.docBlobId).toBe(b3);
    expect(node1.meta).toBe("33자");

    const snap2 = g1.atVersion(node1, docV2);
    expect(snap2.title).toBe("2차 제목");
    expect(snap2.docBlobId).toBe(b2);
    expect(snap2.meta).toBe("22자");

    const snap1 = g1.atVersion(node1, docId);
    expect(snap1.title).toBe("초안 제목");
    expect(snap1.docBlobId).toBe(b1);
    expect(snap1.meta).toBe("11자");

    const docSlice = withHistory.components.doc;
    const currentDoc = docSlice?.items[docId];
    if (docSlice === undefined || currentDoc === undefined) {
      throw new Error("missing doc item");
    }
    const reportAndRevisionOnly: WireState = {
      ...withHistory,
      components: {
        ...withHistory.components,
        doc: {
          ...docSlice,
          items: {
            [docId]: {
              ...currentDoc,
              versions: [],
            },
          },
        },
      },
    };

    const g2 = buildCanvasGraph(reportAndRevisionOnly, []);
    const node2 = g2.byId.get("n-doc");
    if (node2 === undefined) throw new Error("missing doc node");
    const fallbackV1 = g2.atVersion(node2, docId);
    expect(fallbackV1.title).toBe("초안 제목");
    expect(fallbackV1.docBlobId).toBe(b1);
    expect(fallbackV1.meta).toBe("11자");
  });

  it("resolves historical reference-entity previews and keeps derived assets unplaced in AddMenu", () => {
    const base = makeState();
    const charId = recordId("c-char");
    const charV2 = recordId("c-char-v2");
    const charV3 = recordId("c-char-v3");
    const p1 = assetId("7".repeat(64));
    const r1 = assetId("8".repeat(64));
    const p2 = assetId("9".repeat(64));
    const aStill = assetId("a".repeat(64));
    const grabRec = recordId("r-grab-still");

    const charRec1 = baseRecord({
      id: charId,
      component: "char",
      operation: "char.create",
      params: { name: "지훈", summary: "초기 요약" },
      report: {
        character: {
          name: "지훈",
          summary: "초기 요약",
          portrait: p1,
          references: [],
        },
      },
    });
    const charRec2 = baseRecord({
      id: charV2,
      component: "char",
      operation: "char.add_references",
      params: { character: charId },
      report: {
        character: charId,
        added: [r1],
        moved: [],
        kept: [],
      },
    });
    const charRec3 = baseRecord({
      id: charV3,
      component: "char",
      operation: "char.update",
      params: { character: charId, name: "지훈(개정)", summary: "개정 요약" },
      report: {
        character: charId,
        changed: {
          name: "지훈(개정)",
          summary: "개정 요약",
          portrait: p2,
        },
      },
    });
    const stillRecord = baseRecord({
      id: grabRec,
      component: "asset",
      operation: "asset.grab_still",
      inputs: [
        {
          role: "video",
          ref: { asset: assetId("2".repeat(64)) },
          resolved_asset: assetId("2".repeat(64)),
        },
      ],
      outputs: [aStill],
    });

    const baseCanvas = base.components.canvas;
    const baseTlNode = baseCanvas?.nodes["n-tl"];
    const baseTl = base.components.timeline?.timelines[0];
    if (baseCanvas === undefined || baseTlNode === undefined || baseTl === undefined) {
      throw new Error("missing base canvas timeline");
    }

    const withCharAndDerived: WireState = {
      ...base,
      assets: [
        ...base.assets,
        { id: p1, name: "p1.png", mime: "image/png", url: `/api/cs/asset?id=${p1}`, made_by: null },
        { id: r1, name: "r1.png", mime: "image/png", url: `/api/cs/asset?id=${r1}`, made_by: null },
        { id: p2, name: "p2.png", mime: "image/png", url: `/api/cs/asset?id=${p2}`, made_by: null },
        {
          id: aStill,
          name: "still.png",
          mime: "image/png",
          url: `/api/cs/asset?id=${aStill}`,
          made_by: "cs_asset_grab_still",
        },
      ],
      components: {
        ...base.components,
        proj: {
          ...base.components.proj,
          records: [...base.components.proj.records, charRec1, charRec2, charRec3, stillRecord],
          created_by: {
            ...base.components.proj.created_by,
            [aStill]: grabRec,
          },
        },
        asset: {
          folders: {},
          marks: {},
          items: {
            ...base.components.asset?.items,
            [aStill]: {
              id: aStill,
              review: "adopted",
              origin: "output",
              folder: null,
              tags: [],
              added_at: "2026-12-03T00:05:00.000Z",
              record: grabRec,
            },
          },
        },
        char: {
          roles: [],
          items: {
            [charId]: {
              id: charId,
              name: "지훈(개정)",
              summary: "개정 요약",
              appearance: "",
              personality: "",
              background: "",
              speech_style: "",
              voice_hint: "",
              restrictions: "",
              prompt_tags: [],
              negative_tags: [],
              notes: "",
              portrait: p2,
              references: [{ asset: r1, role: "front", note: "" }],
              created_at: "2026-12-03T00:00:00.000Z",
              updated_at: "2026-12-03T00:02:00.000Z",
            },
          },
          revisions: {
            [charId]: [
              { record: charId, assets: [p1] },
              { record: charV2, assets: [p1, r1] },
              { record: charV3, assets: [p2, r1] },
            ],
          },
        },
        timeline: {
          timelines: [
            {
              ...baseTl,
              clips: [
                ...baseTl.clips,
                {
                  id: clipId("c-still"),
                  asset: aStill,
                  source: null,
                  in_sec: null,
                  out_sec: 2,
                  start_sec: 3,
                  track: 0,
                },
              ],
            },
          ],
        },
        canvas: {
          ...baseCanvas,
          order: [...baseCanvas.order, nodeId("n-char")],
          nodes: {
            ...baseCanvas.nodes,
            "n-char": {
              kind: CANVAS_NODE_KINDS.character,
              name: null,
              versions: [charId, charV2, charV3],
              item_id: charId,
              position: { x: 300, y: 20, width: null, height: null },
            },
          },
        },
      },
    };

    const gWithRev = buildCanvasGraph(withCharAndDerived, []);
    const charNode = gWithRev.byId.get("n-char");
    if (charNode === undefined) throw new Error("missing char node");
    expect(charNode.preview).toBe(p2);
    expect(charNode.assets).toEqual([p2, r1]);
    expect(charNode.title).toBe("지훈(개정)");

    const charV1Snap = gWithRev.atVersion(charNode, charId);
    expect(charV1Snap.preview).toBe(p1);
    expect(charV1Snap.assets).toEqual([p1]);
    expect(charV1Snap.title).toBe("지훈");
    expect(charV1Snap.summaryText).toBe("초기 요약");
    expect(charV1Snap.meta).toBeNull();

    const charV2Snap = gWithRev.atVersion(charNode, charV2);
    expect(charV2Snap.preview).toBe(p1);
    expect(charV2Snap.assets).toEqual([p1, r1]);
    expect(charV2Snap.meta).toBe("참조 1개");

    // Verify report-only fallback when char.revisions is omitted.
    const reportOnlyCharSlice = withCharAndDerived.components.char;
    if (reportOnlyCharSlice === undefined) throw new Error("missing char slice");
    const withoutCharRevisions: WireState = {
      ...withCharAndDerived,
      components: {
        ...withCharAndDerived.components,
        char: {
          roles: reportOnlyCharSlice.roles,
          items: reportOnlyCharSlice.items,
        },
      },
    };
    const gNoRev = buildCanvasGraph(withoutCharRevisions, []);
    const charNodeNoRev = gNoRev.byId.get("n-char");
    if (charNodeNoRev === undefined) throw new Error("missing char node without rev");
    expect(gNoRev.atVersion(charNodeNoRev, charId).preview).toBe(p1);
    expect(gNoRev.atVersion(charNodeNoRev, charId).assets).toEqual([p1]);
    expect(gNoRev.atVersion(charNodeNoRev, charV2).assets).toEqual([p1, r1]);

    // Derived still asset has an upstream edge n-gen -> n-tl via nodeOfAsset,
    // yet remains unplaced in assetNodes and AddMenu so it can still be placed independently.
    expect(gWithRev.edges).toContainEqual({ from: "n-gen", to: "n-tl", role: "clip" });
    expect(gWithRev.assetNodes[aStill]).toBeUndefined();
    const sections = buildAddMenuSections(withCharAndDerived, gWithRev);
    const stillMenuItem = sections
      .find((s) => s.id === "assets")
      ?.items.find((item) => item.id === aStill);
    expect(stillMenuItem?.nodeId).toBeNull();
  });
});
