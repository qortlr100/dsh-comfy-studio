import { describe, expect, it } from "vitest";
import { MAX_LINES, MAX_VALUE_CHARS, oneLine, summarize, valueText } from "./summary.ts";

describe("oneLine", () => {
  it("trims and flattens whitespace", () => {
    expect(oneLine("  a\n\n b\t c  ")).toBe("a b c");
  });
  it("cuts a long text with an ellipsis at the limit", () => {
    const out = oneLine("가".repeat(300));
    expect(Array.from(out)).toHaveLength(MAX_VALUE_CHARS);
    expect(out.endsWith("…")).toBe(true);
  });
  it("keeps a text that fits", () => {
    expect(oneLine("x".repeat(MAX_VALUE_CHARS))).toBe("x".repeat(MAX_VALUE_CHARS));
  });
});

describe("valueText", () => {
  it("shows strings, numbers and booleans", () => {
    expect(valueText(" hi ")).toBe("hi");
    expect(valueText(3)).toBe("3");
    expect(valueText(true)).toBe("예");
    expect(valueText(false)).toBe("아니오");
  });
  it("skips nothing-values", () => {
    expect(valueText(null)).toBeNull();
    expect(valueText(undefined)).toBeNull();
    expect(valueText("   ")).toBeNull();
    expect(valueText(Number.NaN)).toBeNull();
    expect(valueText(() => 1)).toBeNull();
    expect(valueText(Symbol("x"))).toBeNull();
    expect(valueText(10n)).toBeNull();
  });
  it("shows an array as a count with a preview of simple items", () => {
    expect(valueText([])).toBe("0개");
    expect(valueText(["a", "b"])).toBe("2개 (a, b)");
    expect(valueText(["a", "b", "c", "d"])).toBe("4개 (a, b, c…)");
    expect(valueText([{ x: 1 }, [1]])).toBe("2개");
    expect(valueText([1, true])).toBe("2개 (1, true)");
  });
  it("shows an object as its key count", () => {
    expect(valueText({ a: 1, b: 2 })).toBe("{키 2개}");
    expect(valueText({})).toBe("{키 0개}");
  });
});

describe("summarize: per operation", () => {
  it("asset.delete has nothing beyond the inputs", () => {
    expect(summarize("asset.delete", {})).toEqual([]);
  });
  it("asset.folder_delete names the folder", () => {
    expect(summarize("asset.folder_delete", { folder: "r12" })).toEqual([
      { label: "폴더", value: "r12" },
    ]);
  });
  it("gen.run shows the workflow, count, label and sizes", () => {
    const lines = summarize("gen.run", {
      workflow: "w1",
      count: 2,
      label: "fox",
      values: { "6.text": "a fox", "3.seed": 1 },
      ops: [{ op: "set" }],
      media_fields: ["10.image"],
      target: { provider: "comfy", target: "main" },
    });
    expect(lines).toEqual([
      { label: "워크플로", value: "w1" },
      { label: "개수", value: "2" },
      { label: "이름표", value: "fox" },
      { label: "바꾼 필드", value: "2개" },
      { label: "그래프 패치", value: "1개" },
      { label: "미디어 필드", value: "1개" },
      { label: "실행 위치", value: "comfy / main" },
    ]);
  });
  it("gen.run leaves out what is not there", () => {
    expect(summarize("gen.run", { workflow: "w1", values: {}, ops: [] })).toEqual([
      { label: "워크플로", value: "w1" },
    ]);
  });
  it("blender.render shows frames and resolution", () => {
    const lines = summarize("blender.render", {
      script: "import bpy\nbpy.ops.mesh.primitive_cube_add()",
      frame_start: 1,
      frame_end: 24,
      width: 1280,
      height: 720,
      output: "mp4",
    });
    expect(lines).toEqual([
      { label: "스크립트", value: "import bpy bpy.ops.mesh.primitive_cube_add()" },
      { label: "프레임", value: "1–24" },
      { label: "해상도", value: "1280×720" },
      { label: "출력 형식", value: "mp4" },
    ]);
    expect(summarize("blender.render", { frame_start: 5, frame_end: 5 })).toEqual([
      { label: "프레임", value: "5" },
    ]);
  });
  it("speech.synthesize shows label, voice, text, speed, format, and target", () => {
    expect(
      summarize("speech.synthesize", {
        label: "Hana line 1",
        voice: "nova",
        text: "Hold the lantern steady.",
        speed: 1.1,
        format: "wav",
        target: { provider: "tts", target: "default" },
      }),
    ).toEqual([
      { label: "이름표", value: "Hana line 1" },
      { label: "보이스", value: "nova" },
      { label: "대사", value: "Hold the lantern steady." },
      { label: "배속", value: "1.1" },
      { label: "형식", value: "wav" },
      { label: "실행 위치", value: "tts / default" },
    ]);
  });
  it("image.generate shows the external image generation fields and target", () => {
    expect(
      summarize("image.generate", {
        label: "Harbor Key",
        model: "gpt-image-1",
        prompt: "Misty harbor pier at dusk",
        size: "1024x1024",
        quality: "high",
        output_format: "png",
        count: 2,
        target: { provider: "image-api", target: "default" },
      }),
    ).toEqual([
      { label: "이름표", value: "Harbor Key" },
      { label: "모델", value: "gpt-image-1" },
      { label: "프롬프트", value: "Misty harbor pier at dusk" },
      { label: "크기", value: "1024x1024" },
      { label: "품질", value: "high" },
      { label: "형식", value: "png" },
      { label: "개수", value: "2" },
      { label: "실행 위치", value: "image-api / default" },
    ]);
  });
  it("char.create gives one line per profile field, values cut", () => {
    const lines = summarize("char.create", {
      name: "Mina",
      appearance: "x".repeat(500),
      prompt_tags: ["red hair", "green eyes"],
      unknown_key: "v",
    });
    expect(lines.map((line) => line.label)).toEqual([
      "이름",
      "외형",
      "프롬프트 태그",
      "unknown_key",
    ]);
    expect(Array.from(lines[1]?.value ?? "")).toHaveLength(MAX_VALUE_CHARS);
    expect(lines[2]?.value).toBe("2개 (red hair, green eyes)");
  });
  it("char.update shows the character and the changed fields", () => {
    const lines = summarize("char.update", {
      character: "Mina",
      changes: { personality: "calm", notes: "" },
      clear_portrait: true,
      base: { personality: "old" },
    });
    expect(lines).toEqual([
      { label: "캐릭터", value: "Mina" },
      { label: "성격", value: "calm" },
      { label: "메모", value: "—" },
      { label: "대표 이미지", value: "지움" },
    ]);
  });
  it("char.update survives a changes that is not an object", () => {
    expect(summarize("char.update", { character: "Mina", changes: "oops" })).toEqual([
      { label: "캐릭터", value: "Mina" },
    ]);
  });
  it("names the target of the delete operations", () => {
    expect(summarize("doc.delete", { doc: "d1" })).toEqual([{ label: "문서", value: "d1" }]);
    expect(summarize("canvas.node_remove", { nodes: ["n1", "n2"] })).toEqual([
      { label: "노드", value: "2개 (n1, n2)" },
    ]);
    expect(summarize("workflow.delete", { workflow: "w1" })).toEqual([
      { label: "워크플로", value: "w1" },
    ]);
    expect(summarize("char.remove_reference", { character: "c1" })).toEqual([
      { label: "캐릭터", value: "c1" },
    ]);
    expect(summarize("loc.delete", { location: "l1" })).toEqual([{ label: "장소", value: "l1" }]);
    expect(summarize("loc.remove_reference", { location: "l1" })).toEqual([
      { label: "장소", value: "l1" },
    ]);
    expect(summarize("style.delete", { style: "s1" })).toEqual([{ label: "화풍", value: "s1" }]);
    expect(summarize("style.remove_reference", { style: "s1" })).toEqual([
      { label: "화풍", value: "s1" },
    ]);
    expect(summarize("sched.delete", { schedule: "s1", title: "Nightly" })).toEqual([
      { label: "예약", value: "Nightly (s1)" },
    ]);
    expect(summarize("sched.delete", { schedule: "s1" })).toEqual([{ label: "예약", value: "s1" }]);
  });
  it("loc.create, loc.update, style.create, and style.update format Korean field labels", () => {
    expect(
      summarize("loc.create", { name: "Alley", space: "Brick wall", lighting: "Neon" }),
    ).toEqual([
      { label: "이름", value: "Alley" },
      { label: "공간", value: "Brick wall" },
      { label: "조명", value: "Neon" },
    ]);
    expect(
      summarize("loc.update", {
        location: "Alley",
        changes: { era_time: "Midnight" },
        clear_portrait: true,
      }),
    ).toEqual([
      { label: "장소", value: "Alley" },
      { label: "시대·시간대", value: "Midnight" },
      { label: "대표 이미지", value: "지움" },
    ]);
    expect(
      summarize("style.create", {
        name: "Noir",
        visual_style: "35mm",
        color_palette: "Cyan and amber",
      }),
    ).toEqual([
      { label: "이름", value: "Noir" },
      { label: "시각 스타일", value: "35mm" },
      { label: "색채 팔레트", value: "Cyan and amber" },
    ]);
    expect(
      summarize("style.update", {
        style: "Noir",
        changes: { camera_lens: "40mm anamorphic", texture_grain: "250D" },
      }),
    ).toEqual([
      { label: "화풍", value: "Noir" },
      { label: "카메라·렌즈", value: "40mm anamorphic" },
      { label: "질감·그레인", value: "250D" },
    ]);
  });
  it("formats shared library import and sync operations in Korean", () => {
    expect(
      summarize("char.import_shared", {
        shared_id: "lib-c1",
        shared_name: "Hero",
        name: "EP02 Hero",
      }),
    ).toEqual([
      { label: "공용 항목", value: "Hero (lib-c1)" },
      { label: "이름", value: "EP02 Hero" },
    ]);
    expect(
      summarize("workflow.import_shared", {
        shared_id: "lib-w1",
        shared_name: "Flux Shot",
        target: { provider: "comfy", target: "local" },
      }),
    ).toEqual([
      { label: "공용 항목", value: "Flux Shot (lib-w1)" },
      { label: "실행 위치", value: "comfy / local" },
    ]);
    expect(
      summarize("loc.sync_shared", {
        location: "l1",
        shared_name: "Harbor",
        keep_local_name: true,
      }),
    ).toEqual([
      { label: "장소", value: "l1" },
      { label: "공용 항목", value: "Harbor" },
      { label: "이름 유지", value: "예" },
    ]);
    expect(summarize("style.sync_shared", { style: "s1" })).toEqual([
      { label: "화풍", value: "s1" },
    ]);
    expect(summarize("review.resolve", { targets: ["Shot 2", "cs:asset/a1"], note: "ok" })).toEqual(
      [
        { label: "검수 대상", value: "Shot 2, cs:asset/a1" },
        { label: "메모", value: "ok" },
      ],
    );
    expect(summarize("review.resolve", { targets: [] })).toEqual([]);
    expect(summarize("timeline.delete", { timeline: "t1" })).toEqual([
      { label: "타임라인", value: "t1" },
    ]);
    expect(summarize("timeline.clip_remove", { clip: "cl2" })).toEqual([
      { label: "클립", value: "cl2" },
    ]);
    expect(summarize("timeline.sound_remove", { sound: "sd1" })).toEqual([
      { label: "사운드", value: "sd1" },
    ]);
    expect(summarize("timeline.video_track_remove", { timeline: "t1", track: 1 })).toEqual([
      { label: "타임라인", value: "t1" },
      { label: "비디오 트랙", value: "1" },
    ]);
    expect(summarize("timeline.sound_track_remove", { timeline: "t1", track: 0 })).toEqual([
      { label: "타임라인", value: "t1" },
      { label: "사운드 트랙", value: "0" },
    ]);
  });
});

describe("summarize: generic", () => {
  it("gives one line per key by kind", () => {
    expect(
      summarize("doc.create", {
        name: "  Notes\n  ",
        pages: 3,
        draft: false,
        tags: ["a", "b"],
        meta: { x: 1 },
        gone: null,
        missing: undefined,
      }),
    ).toEqual([
      { label: "name", value: "Notes" },
      { label: "pages", value: "3" },
      { label: "draft", value: "아니오" },
      { label: "tags", value: "2개 (a, b)" },
      { label: "meta", value: "{키 1개}" },
    ]);
  });
  it("never shows keys that are not params", () => {
    expect(
      summarize("x.y", { reason: "r", inputs: ["a"], supersedes: ["b"], based_on: "c", keep: 1 }),
    ).toEqual([{ label: "keep", value: "1" }]);
  });
  it("truncates a long string", () => {
    const [line] = summarize("x.y", { text: "word ".repeat(100) });
    expect(Array.from(line?.value ?? "")).toHaveLength(MAX_VALUE_CHARS);
    expect(line?.value.endsWith("…")).toBe(true);
  });
  it("caps the lines and says how many more", () => {
    const params: Record<string, unknown> = {};
    for (let i = 0; i < 12; i += 1) params[`k${String(i)}`] = i;
    const lines = summarize("x.y", params);
    expect(lines).toHaveLength(MAX_LINES);
    expect(lines[0]?.label).toBe("k0");
    expect(lines[MAX_LINES - 2]?.label).toBe(`k${String(MAX_LINES - 2)}`);
    expect(lines[MAX_LINES - 1]).toEqual({ label: "", value: "… 외 5개" });
  });
  it("does not cap exactly eight lines", () => {
    const params: Record<string, unknown> = {};
    for (let i = 0; i < MAX_LINES; i += 1) params[`k${String(i)}`] = i;
    expect(summarize("x.y", params)).toHaveLength(MAX_LINES);
  });
  it("does not use a prototype name as an operation", () => {
    expect(summarize("constructor", { a: 1 })).toEqual([{ label: "a", value: "1" }]);
    expect(summarize("toString", {})).toEqual([]);
  });
  it("never throws on odd values", () => {
    const hostile = {
      get boom(): string {
        throw new Error("boom");
      },
    };
    expect(summarize("x.y", hostile)).toEqual([]);
    expect(summarize("gen.run", hostile)).toEqual([]);
    expect(summarize("x.y", { a: [undefined, null, {}], b: Symbol("s"), c: 1n })).toEqual([
      { label: "a", value: "3개" },
    ]);
  });
});
