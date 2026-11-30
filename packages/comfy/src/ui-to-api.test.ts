import { describe, expect, it } from "vitest";
import {
  UI_WORKFLOW_LIMITS,
  UiWorkflowError,
  convertUiWorkflow,
  isUiWorkflow,
  type UiWorkflowErrorCode,
} from "./ui-to-api.ts";
import type { ObjectInfo } from "./workflow.ts";

/** The node classes of the invented server these documents are converted for. */
const CATALOG: ObjectInfo = {
  Loader: {
    input: { required: { ckpt_name: [["a.safetensors", "b.safetensors"], {}] } },
    output: ["MODEL", "CLIP"],
    display_name: "Load Checkpoint",
  },
  Lora: {
    input: {
      required: {
        model: ["MODEL", {}],
        clip: ["CLIP", {}],
        lora_name: [["x.safetensors"], {}],
        strength: ["FLOAT", { default: 1 }],
      },
    },
    output: ["MODEL", "CLIP"],
  },
  Encode: {
    input: {
      required: { text: ["STRING", { multiline: true, dynamicPrompts: true }], clip: ["CLIP", {}] },
    },
    output: ["CONDITIONING"],
  },
  Sampler: {
    input: {
      required: {
        model: ["MODEL", {}],
        positive: ["CONDITIONING", {}],
        seed: ["INT", { control_after_generate: true }],
        steps: ["INT", { default: 20 }],
      },
    },
    output: ["LATENT"],
  },
  Save: {
    input: {
      required: { images: ["LATENT", {}], filename_prefix: ["STRING", { default: "out" }] },
    },
    output_node: true,
  },
  LoadImage: {
    input: { required: { image: [["a.png"], { image_upload: true }] } },
    output: ["IMAGE", "MASK"],
  },
  Mask: {
    input: { required: { image: ["IMAGE", {}], points: ["POINTS", {}] } },
    output: ["MASK"],
  },
};

type Json = Record<string, unknown>;

/** An input slot as the frontend saves it. */
function slot(name: string, type: string, link: number | null = null, widget = false): Json {
  return { name, type, link, ...(widget ? { widget: { name } } : {}) };
}

/** A node as the frontend saves it; `named` also fills the positional list. */
function node(id: number, type: string, more: Json = {}, named?: Json): Json {
  return {
    id,
    type,
    mode: 0,
    inputs: [],
    outputs: [],
    ...(named === undefined
      ? {}
      : { widgets_values: Object.values(named), widgets_values_named: named }),
    ...more,
  };
}

const out = (...types: string[]) => types.map((type) => ({ name: type, type, links: [] }));

/** A link of the root graph: `[id, origin, origin slot, target, target slot, type]`. */
type RootLink = [number, number, number, number, number, string];

function workflow(nodes: Json[], links: RootLink[] = [], subgraphs: Json[] = []): Json {
  return {
    version: 0.4,
    nodes,
    links,
    ...(subgraphs.length > 0 ? { definitions: { subgraphs } } : {}),
  };
}

/** Loader → Encode → Sampler → Save, the smallest workflow that runs. */
function chain(more: { sampler?: Json; encode?: Json } = {}): Json {
  return workflow(
    [
      node(1, "Loader", { outputs: out("MODEL", "CLIP") }, { ckpt_name: "a.safetensors" }),
      node(
        2,
        "Encode",
        {
          inputs: [slot("clip", "CLIP", 11), slot("text", "STRING", null, true)],
          outputs: out("CONDITIONING"),
          ...more.encode,
        },
        { text: "a cat" },
      ),
      node(
        3,
        "Sampler",
        {
          inputs: [slot("model", "MODEL", 10), slot("positive", "CONDITIONING", 12)],
          outputs: out("LATENT"),
          title: "My sampler",
          ...more.sampler,
        },
        { seed: 7, control_after_generate: "randomize", steps: 30 },
      ),
      node(4, "Save", { inputs: [slot("images", "LATENT", 13)] }, { filename_prefix: "cat" }),
    ],
    [
      [10, 1, 0, 3, 0, "MODEL"],
      [11, 1, 1, 2, 0, "CLIP"],
      [12, 2, 0, 3, 1, "CONDITIONING"],
      [13, 3, 0, 4, 0, "LATENT"],
    ],
  );
}

function refusal(document: unknown, catalog: ObjectInfo = CATALOG): UiWorkflowError {
  try {
    convertUiWorkflow(document, catalog);
  } catch (error) {
    if (error instanceof UiWorkflowError) return error;
    throw error;
  }
  throw new Error("the conversion was not refused");
}

function refusalCode(document: unknown, catalog?: ObjectInfo): UiWorkflowErrorCode {
  return refusal(document, catalog).code;
}

/** A subgraph of one Encode: inputs `clip` and `text` (a promoted widget), output `cond`. */
const encodePair = (more: Json = {}): Json => ({
  id: "sg-encode",
  name: "Encode pair",
  inputNode: { id: -10 },
  outputNode: { id: -20 },
  inputs: [
    { id: "a", name: "clip", type: "CLIP", linkIds: [1] },
    { id: "b", name: "text", type: "STRING", linkIds: [2] },
  ],
  outputs: [{ id: "c", name: "cond", type: "CONDITIONING", linkIds: [3] }],
  nodes: [
    node(
      5,
      "Encode",
      {
        inputs: [slot("clip", "CLIP", 1), slot("text", "STRING", 2, true)],
        outputs: out("CONDITIONING"),
      },
      { text: "inside" },
    ),
  ],
  links: [
    { id: 1, origin_id: -10, origin_slot: 0, target_id: 5, target_slot: 0, type: "CLIP" },
    { id: 2, origin_id: -10, origin_slot: 1, target_id: 5, target_slot: 1, type: "STRING" },
    {
      id: 3,
      origin_id: 5,
      origin_slot: 0,
      target_id: -20,
      target_slot: 0,
      type: "CONDITIONING",
    },
  ],
  ...more,
});

/** Loader → instance 7 of the subgraph → Sampler. */
const around = (instance: Json, subgraphs: Json[]): Json =>
  workflow(
    [
      node(1, "Loader", { outputs: out("MODEL", "CLIP") }, { ckpt_name: "a.safetensors" }),
      { id: 7, type: "sg-encode", mode: 0, outputs: out("CONDITIONING"), ...instance },
      node(
        3,
        "Sampler",
        { inputs: [slot("model", "MODEL", 20), slot("positive", "CONDITIONING", 22)] },
        { seed: 1, steps: 2 },
      ),
    ],
    [
      [20, 1, 0, 3, 0, "MODEL"],
      [21, 1, 1, 7, 0, "CLIP"],
      [22, 7, 0, 3, 1, "CONDITIONING"],
    ],
    subgraphs,
  );

describe("isUiWorkflow", () => {
  it("tells a UI-format document from an API graph", () => {
    expect(isUiWorkflow(chain())).toBe(true);
    expect(isUiWorkflow({ "1": { class_type: "Loader", inputs: {} } })).toBe(false);
    expect(isUiWorkflow(null)).toBe(false);
    expect(isUiWorkflow([])).toBe(false);
  });
});

describe("convertUiWorkflow", () => {
  it("makes a graph of named widget values and links", () => {
    const { graph, notes } = convertUiWorkflow(chain(), CATALOG);
    expect(graph).toEqual({
      "1": {
        class_type: "Loader",
        inputs: { ckpt_name: "a.safetensors" },
        _meta: { title: "Load Checkpoint" },
      },
      "2": {
        class_type: "Encode",
        inputs: { text: "a cat", clip: ["1", 1] },
        _meta: { title: "Encode" },
      },
      "3": {
        class_type: "Sampler",
        // The control widget is saved and not sent.
        inputs: { seed: 7, steps: 30, model: ["1", 0], positive: ["2", 0] },
        _meta: { title: "My sampler" },
      },
      "4": {
        class_type: "Save",
        inputs: { filename_prefix: "cat", images: ["3", 0] },
        _meta: { title: "Save" },
      },
    });
    expect(notes).toEqual([]);
  });

  it("keeps a named value the definition does not list, as the frontend sends it", () => {
    const document = workflow([
      node(1, "LoadImage", { outputs: out("IMAGE", "MASK") }, { image: "a.png", upload: "image" }),
    ]);
    expect(convertUiWorkflow(document, CATALOG).graph["1"]?.inputs).toEqual({
      image: "a.png",
      upload: "image",
    });
  });

  it("reads widget values saved as an object under widgets_values", () => {
    const document = workflow([
      node(1, "Loader", { widgets_values: { ckpt_name: "b.safetensors" } }),
    ]);
    expect(convertUiWorkflow(document, CATALOG).graph["1"]?.inputs).toEqual({
      ckpt_name: "b.safetensors",
    });
  });

  it("wraps a list value so that it is not read as a link", () => {
    const document = workflow([
      node(1, "Loader", {}, { ckpt_name: "a.safetensors", stops: [0, 1] }),
    ]);
    expect(convertUiWorkflow(document, CATALOG).graph["1"]?.inputs["stops"]).toEqual({
      __value__: [0, 1],
    });
  });

  it("lets a link win over the widget value of the same input", () => {
    const document = workflow(
      [
        node(1, "Sampler", { outputs: out("LATENT") }, { seed: 1, steps: 5 }),
        node(2, "Save", { inputs: [slot("images", "LATENT", 1)] }, { filename_prefix: "x" }),
        node(
          3,
          "Encode",
          { inputs: [slot("text", "STRING", 2, true)], outputs: out("CONDITIONING") },
          { text: "typed" },
        ),
        node(4, "Encode", { outputs: out("STRING") }, { text: "linked" }),
      ],
      [
        [1, 1, 0, 2, 0, "LATENT"],
        [2, 4, 0, 3, 0, "STRING"],
      ],
    );
    expect(convertUiWorkflow(document, CATALOG).graph["3"]?.inputs["text"]).toEqual(["4", 0]);
  });

  it("fills an input without a saved value with the default of the server's node, and says so", () => {
    const document = workflow([node(1, "Save", {}, {})]);
    const { graph, notes } = convertUiWorkflow(document, CATALOG);
    expect(graph["1"]?.inputs).toEqual({ filename_prefix: "out" });
    expect(notes).toEqual(["저장된 값이 없는 입력 1개에 이 서버의 노드 기본값을 넣었습니다."]);
  });

  it("notes dynamic prompt syntax it keeps as written", () => {
    const { graph, notes } = convertUiWorkflow(
      workflow([node(1, "Encode", {}, { text: "a {red|blue} cat" })]),
      CATALOG,
    );
    expect(graph["1"]?.inputs["text"]).toBe("a {red|blue} cat");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("동적 프롬프트 문법");
  });

  describe("values saved by position only", () => {
    it("matches them to the definition, with the control widget after a seed", () => {
      const document = workflow([
        node(1, "Sampler", { widgets_values: [42, "fixed", 12] }),
        node(2, "LoadImage", { widgets_values: ["a.png", "image"] }),
        node(3, "Lora", { widgets_values: ["x.safetensors", 0.5] }),
      ]);
      const { graph } = convertUiWorkflow(document, CATALOG);
      expect(graph["1"]?.inputs).toEqual({ seed: 42, steps: 12 });
      expect(graph["2"]?.inputs).toEqual({ image: "a.png", upload: "image" });
      expect(graph["3"]?.inputs).toEqual({ lora_name: "x.safetensors", strength: 0.5 });
    });

    it("refuses a count that does not fit, naming the node", () => {
      const error = refusal(workflow([node(8, "Sampler", { widgets_values: [42, 12] })]));
      expect(error.code).toBe("widget_values");
      expect(error.message).toContain("노드 8(Sampler)");
      expect(error.message).toContain("다시 저장하세요");
    });
  });

  describe("nodes that do not run", () => {
    it("leaves out a muted node and the inputs it fed", () => {
      const document = chain({ encode: { mode: 2 } });
      const { graph, notes } = convertUiWorkflow(document, CATALOG);
      expect(Object.keys(graph)).toEqual(["1", "3", "4"]);
      expect(graph["3"]?.inputs).toEqual({ seed: 7, steps: 30, model: ["1", 0] });
      expect(notes).toEqual(["mute나 bypass된 노드 1개를 뺐습니다. ComfyUI도 실행할 때 뺍니다."]);
    });

    it("passes the input of the same slot through a bypassed node", () => {
      const document = workflow(
        [
          node(1, "Loader", { outputs: out("MODEL", "CLIP") }, { ckpt_name: "a.safetensors" }),
          node(
            2,
            "Lora",
            {
              mode: 4,
              inputs: [slot("model", "MODEL", 1), slot("clip", "CLIP", 2)],
              outputs: out("MODEL", "CLIP"),
            },
            { lora_name: "x.safetensors", strength: 1 },
          ),
          node(
            3,
            "Encode",
            { inputs: [slot("clip", "CLIP", 3)], outputs: out("CONDITIONING") },
            { text: "t" },
          ),
          node(
            4,
            "Sampler",
            { inputs: [slot("model", "MODEL", 4), slot("positive", "CONDITIONING", 5)] },
            { seed: 1, steps: 2 },
          ),
        ],
        [
          [1, 1, 0, 2, 0, "MODEL"],
          [2, 1, 1, 2, 1, "CLIP"],
          [3, 2, 1, 3, 0, "CLIP"],
          [4, 2, 0, 4, 0, "MODEL"],
          [5, 3, 0, 4, 1, "CONDITIONING"],
        ],
      );
      const { graph } = convertUiWorkflow(document, CATALOG);
      expect(Object.keys(graph)).toEqual(["1", "3", "4"]);
      expect(graph["3"]?.inputs["clip"]).toEqual(["1", 1]);
      expect(graph["4"]?.inputs["model"]).toEqual(["1", 0]);
    });

    it("finds the input of the right type when the slots do not line up", () => {
      // Mask has the inputs [image, points] and the output [MASK]. Bypassed and read by a POINTS input, the input of
      // the same slot (image) does not fit, so the one of the same type (points) is passed through.
      const document = workflow(
        [
          node(1, "LoadImage", { outputs: out("IMAGE", "MASK") }, { image: "a.png" }),
          node(2, "Mask", {
            mode: 4,
            inputs: [slot("image", "IMAGE", null), slot("points", "POINTS", 1)],
            outputs: out("MASK"),
          }),
          node(3, "Mask", { inputs: [slot("points", "POINTS", 2)], outputs: out("MASK") }),
          node(4, "Mask", { outputs: out("POINTS") }),
        ],
        [
          [1, 4, 0, 2, 1, "POINTS"],
          [2, 2, 0, 3, 0, "POINTS"],
        ],
      );
      expect(convertUiWorkflow(document, CATALOG).graph["3"]?.inputs["points"]).toEqual(["4", 0]);
    });

    it("looks through a bypassed node's link-only inputs before its widget inputs, as the canvas orders them", () => {
      // Prefixer is defined as [prefix (a widget), text (link only)] with one STRING output. The canvas puts `text`
      // first, and the saved list has dropped the unlinked `prefix`: output 0 passes `text` through.
      const catalog: ObjectInfo = {
        ...CATALOG,
        Prefixer: {
          input: { required: { prefix: ["STRING", {}], text: ["STRING", { forceInput: true }] } },
          output: ["STRING"],
        },
        Words: { input: { required: { value: ["STRING", {}] } }, output: ["STRING"] },
      };
      const document = workflow(
        [
          node(1, "Words", { outputs: out("STRING") }, { value: "upstream" }),
          node(
            2,
            "Prefixer",
            { mode: 4, inputs: [slot("text", "STRING", 1)], outputs: out("STRING") },
            {
              prefix: "p",
            },
          ),
          node(3, "Encode", { inputs: [slot("text", "STRING", 2, true)] }, { text: "stale" }),
        ],
        [
          [1, 1, 0, 2, 0, "STRING"],
          [2, 2, 0, 3, 0, "STRING"],
        ],
      );
      expect(convertUiWorkflow(document, catalog).graph["3"]?.inputs["text"]).toEqual(["1", 0]);
    });

    it("puts back the widget inputs the saved list left out, after the link-only ones", () => {
      // Lora is defined as [model, clip, lora_name, strength]: bypassed, its CLIP output (slot 1) passes `clip`
      // through whether or not the saved list still has the unlinked widget inputs.
      const lora = (inputs: Json[]): Json =>
        workflow(
          [
            node(1, "Loader", { outputs: out("MODEL", "CLIP") }, { ckpt_name: "a.safetensors" }),
            node(
              2,
              "Lora",
              { mode: 4, inputs, outputs: out("MODEL", "CLIP") },
              {
                lora_name: "x.safetensors",
                strength: 1,
              },
            ),
            node(3, "Encode", { inputs: [slot("clip", "CLIP", 3)] }, { text: "t" }),
          ],
          [
            [1, 1, 0, 2, 0, "MODEL"],
            [2, 1, 1, 2, 1, "CLIP"],
            [3, 2, 1, 3, 0, "CLIP"],
          ],
        );
      const linked = [slot("model", "MODEL", 1), slot("clip", "CLIP", 2)];
      const whole = [
        ...linked,
        slot("lora_name", "COMBO", null, true),
        slot("strength", "FLOAT", null, true),
      ];
      for (const inputs of [linked, whole]) {
        expect(convertUiWorkflow(lora(inputs), CATALOG).graph["3"]?.inputs["clip"]).toEqual([
          "1",
          1,
        ]);
      }
    });

    it("drops a link through a bypassed node that has no input of a matching type, and says so", () => {
      const document = workflow(
        [
          node(
            1,
            "Loader",
            { mode: 4, outputs: out("MODEL", "CLIP") },
            { ckpt_name: "a.safetensors" },
          ),
          node(2, "Sampler", { inputs: [slot("model", "MODEL", 1)] }, { seed: 1, steps: 2 }),
        ],
        [[1, 1, 0, 2, 0, "MODEL"]],
      );
      const { graph, notes } = convertUiWorkflow(document, CATALOG);
      expect(graph["2"]?.inputs).toEqual({ seed: 1, steps: 2 });
      expect(notes.some((note) => note.includes("같은 종류의 입력이 없어"))).toBe(true);
    });

    it("refuses a workflow in which nothing runs", () => {
      const document = workflow([node(1, "Loader", { mode: 2 }), node(2, "Note")]);
      expect(refusalCode(document)).toBe("empty");
    });
  });

  describe("frontend-only nodes", () => {
    it("follows a reroute to what feeds it, and drops notes", () => {
      const document = workflow(
        [
          node(1, "Loader", { outputs: out("MODEL", "CLIP") }, { ckpt_name: "a.safetensors" }),
          node(2, "Reroute", { inputs: [slot("", "*", 1)], outputs: out("MODEL") }),
          node(3, "Reroute", { inputs: [slot("", "*", 2)], outputs: out("MODEL") }),
          node(4, "Sampler", { inputs: [slot("model", "MODEL", 3)] }, { seed: 1, steps: 2 }),
          node(5, "MarkdownNote", {}, { text: "remember" }),
          // A reroute nothing feeds.
          node(6, "Reroute", { inputs: [slot("", "*", null)], outputs: out("*") }),
          node(7, "Encode", { inputs: [slot("clip", "CLIP", 4)] }, { text: "t" }),
        ],
        [
          [1, 1, 0, 2, 0, "MODEL"],
          [2, 2, 0, 3, 0, "MODEL"],
          [3, 3, 0, 4, 0, "MODEL"],
          [4, 6, 0, 7, 0, "CLIP"],
        ],
      );
      const { graph } = convertUiWorkflow(document, CATALOG);
      expect(Object.keys(graph)).toEqual(["1", "4", "7"]);
      expect(graph["4"]?.inputs["model"]).toEqual(["1", 0]);
      expect(graph["7"]?.inputs).toEqual({ text: "t" });
    });

    it("gives the value of a PrimitiveNode to the widgets it feeds, through a reroute too", () => {
      const document = workflow(
        [
          node(1, "PrimitiveNode", { outputs: out("INT"), widgets_values: [99, "fixed"] }),
          node(2, "Reroute", { inputs: [slot("", "*", 2)], outputs: out("INT") }),
          node(3, "Sampler", { inputs: [slot("seed", "INT", 1, true)] }, { seed: 1, steps: 2 }),
          node(4, "Sampler", { inputs: [slot("steps", "INT", 3, true)] }, { seed: 5, steps: 6 }),
        ],
        [
          [1, 1, 0, 3, 0, "INT"],
          [2, 1, 0, 2, 0, "INT"],
          [3, 2, 0, 4, 0, "INT"],
        ],
      );
      const { graph } = convertUiWorkflow(document, CATALOG);
      expect(Object.keys(graph)).toEqual(["3", "4"]);
      expect(graph["3"]?.inputs).toEqual({ seed: 99, steps: 2 });
      expect(graph["4"]?.inputs).toEqual({ seed: 5, steps: 99 });
    });
  });

  describe("subgraphs", () => {
    it("replaces an instance by the nodes of its definition, under the instance's ID", () => {
      const document = around(
        {
          inputs: [slot("clip", "CLIP", 21), slot("text", "STRING", null, true)],
          widgets_values: ["outside"],
          widgets_values_named: { text: "outside" },
        },
        [encodePair()],
      );
      const { graph } = convertUiWorkflow(document, CATALOG);
      expect(Object.keys(graph).toSorted()).toEqual(["1", "3", "7:5"]);
      // The value typed into the instance wins over the one saved inside; the link goes on outside.
      expect(graph["7:5"]?.inputs).toEqual({ text: "outside", clip: ["1", 1] });
      expect(graph["3"]?.inputs["positive"]).toEqual(["7:5", 0]);
    });

    it("reads an instance's values by position, and keeps the inner value when the instance has none", () => {
      // The frontend drops the unlinked widget input from the saved list of the instance.
      const byPosition = around(
        { inputs: [slot("clip", "CLIP", 21)], widgets_values: ["second"] },
        [encodePair()],
      );
      expect(convertUiWorkflow(byPosition, CATALOG).graph["7:5"]?.inputs["text"]).toBe("second");
      const none = around({ inputs: [slot("clip", "CLIP", 21)] }, [encodePair()]);
      expect(convertUiWorkflow(none, CATALOG).graph["7:5"]?.inputs["text"]).toBe("inside");
    });

    it("follows an input wired straight to an output of the subgraph", () => {
      const straight = encodePair({
        outputs: [{ id: "c", name: "clip_out", type: "CLIP", linkIds: [9] }],
        links: [
          { id: 9, origin_id: -10, origin_slot: 0, target_id: -20, target_slot: 0, type: "CLIP" },
        ],
        nodes: [],
      });
      const document = workflow(
        [
          node(1, "Loader", { outputs: out("MODEL", "CLIP") }, { ckpt_name: "a.safetensors" }),
          {
            id: 7,
            type: "sg-encode",
            mode: 0,
            inputs: [slot("clip", "CLIP", 1)],
            outputs: out("CLIP"),
          },
          node(3, "Encode", { inputs: [slot("clip", "CLIP", 2)] }, { text: "t" }),
        ],
        [
          [1, 1, 1, 7, 0, "CLIP"],
          [2, 7, 0, 3, 0, "CLIP"],
        ],
        [straight],
      );
      expect(convertUiWorkflow(document, CATALOG).graph["3"]?.inputs["clip"]).toEqual(["1", 1]);
    });

    it("opens a subgraph inside a subgraph", () => {
      const outer: Json = {
        id: "sg-outer",
        name: "Outer",
        inputNode: { id: -10 },
        outputNode: { id: -20 },
        inputs: [{ id: "a", name: "clip", type: "CLIP", linkIds: [1] }],
        outputs: [{ id: "c", name: "cond", type: "CONDITIONING", linkIds: [2] }],
        nodes: [
          {
            id: 9,
            type: "sg-encode",
            mode: 0,
            inputs: [slot("clip", "CLIP", 1)],
            outputs: out("CONDITIONING"),
            widgets_values_named: { text: "nested" },
          },
        ],
        links: [
          { id: 1, origin_id: -10, origin_slot: 0, target_id: 9, target_slot: 0, type: "CLIP" },
          {
            id: 2,
            origin_id: 9,
            origin_slot: 0,
            target_id: -20,
            target_slot: 0,
            type: "CONDITIONING",
          },
        ],
      };
      const document = around({ type: "sg-outer", inputs: [slot("clip", "CLIP", 21)] }, [
        encodePair(),
        outer,
      ]);
      const { graph } = convertUiWorkflow(document, CATALOG);
      expect(Object.keys(graph).toSorted()).toEqual(["1", "3", "7:9:5"]);
      expect(graph["7:9:5"]?.inputs).toEqual({ text: "nested", clip: ["1", 1] });
      expect(graph["3"]?.inputs["positive"]).toEqual(["7:9:5", 0]);
    });

    it("leaves out what is inside a muted instance", () => {
      const document = around({ mode: 2, inputs: [slot("clip", "CLIP", 21)] }, [encodePair()]);
      const { graph } = convertUiWorkflow(document, CATALOG);
      expect(Object.keys(graph).toSorted()).toEqual(["1", "3"]);
      expect(graph["3"]?.inputs).toEqual({ seed: 1, steps: 2, model: ["1", 0] });
    });

    it("refuses a subgraph that contains itself", () => {
      const self = encodePair({
        nodes: [{ id: 5, type: "sg-encode", mode: 0, inputs: [], outputs: [] }],
        links: [],
      });
      const document = around({ inputs: [slot("clip", "CLIP", 21)] }, [self]);
      expect(refusalCode(document)).toBe("cycle");
    });
  });

  describe("refusals", () => {
    it("refuses what is not a UI-format workflow", () => {
      expect(refusalCode({ "1": { class_type: "Loader", inputs: {} } })).toBe("malformed");
      expect(refusalCode("text")).toBe("malformed");
      expect(refusalCode({ nodes: [{ type: "Loader" }], links: [] })).toBe("malformed");
      expect(refusalCode({ nodes: [node(1, "Loader"), node(1, "Loader")], links: [] })).toBe(
        "malformed",
      );
    });

    it("refuses a link that names nothing", () => {
      const document = workflow([node(1, "Encode", { inputs: [slot("clip", "CLIP", 5)] }, {})]);
      expect(refusalCode(document)).toBe("malformed");
    });

    it("names the node classes the server does not have", () => {
      const error = refusal(workflow([node(1, "Loader"), node(2, "Missing"), node(3, "Absent")]));
      expect(error.code).toBe("unknown_nodes");
      expect(error.message).toContain('"Absent", "Missing"');
    });

    it("does not take a property of every object for a node class", () => {
      expect(refusalCode(workflow([node(1, "constructor")]))).toBe("unknown_nodes");
    });

    it("refuses group nodes by name", () => {
      const error = refusal(workflow([node(1, "workflow>my group")]));
      expect(error.code).toBe("unsupported_nodes");
      expect(error.message).toContain("그룹 노드");
    });

    it("lets an unknown class pass when the node does not run", () => {
      const document = workflow([
        node(1, "Loader", {}, { ckpt_name: "a.safetensors" }),
        node(2, "Missing", { mode: 4 }),
      ]);
      expect(Object.keys(convertUiWorkflow(document, CATALOG).graph)).toEqual(["1"]);
    });

    it("refuses more nodes than the limit", () => {
      const nodes = Array.from({ length: UI_WORKFLOW_LIMITS.nodes + 1 }, (_, index) =>
        node(index + 1, "Loader"),
      );
      expect(refusalCode(workflow(nodes))).toBe("too_large");
    });

    it("refuses links that run in a circle through reroutes", () => {
      const document = workflow(
        [
          node(1, "Reroute", { inputs: [slot("", "*", 2)], outputs: out("*") }),
          node(2, "Reroute", { inputs: [slot("", "*", 1)], outputs: out("*") }),
          node(3, "Encode", { inputs: [slot("clip", "CLIP", 3)] }, { text: "t" }),
        ],
        [
          [1, 1, 0, 2, 0, "*"],
          [2, 2, 0, 1, 0, "*"],
          [3, 2, 0, 3, 0, "CLIP"],
        ],
      );
      expect(refusalCode(document)).toBe("cycle");
    });
  });
});

/** Loader 1 and an instance 7 of the Encode subgraph whose `text` input is linked from node 8. */
const fedInstance = (feeder: Json): Json =>
  workflow(
    [
      node(1, "Loader", { outputs: out("MODEL", "CLIP") }, { ckpt_name: "a.safetensors" }),
      feeder,
      {
        id: 7,
        type: "sg-encode",
        mode: 0,
        inputs: [slot("clip", "CLIP", 21), slot("text", "STRING", 30, true)],
        outputs: out("CONDITIONING"),
        widgets_values_named: { text: "typed" },
      },
    ],
    [
      [21, 1, 1, 7, 0, "CLIP"],
      [30, 8, 0, 7, 1, "STRING"],
    ],
    [encodePair()],
  );

describe("convertUiWorkflow on awkward documents", () => {
  it("gives a PrimitiveNode's value to the widget of a subgraph instance", () => {
    const document = fedInstance(
      node(8, "PrimitiveNode", { outputs: out("STRING"), widgets_values: ["from primitive"] }),
    );
    expect(convertUiWorkflow(document, CATALOG).graph["7:5"]?.inputs["text"]).toBe(
      "from primitive",
    );
  });

  it("keeps the value typed into an instance when the node linked to it is muted", () => {
    const document = fedInstance(node(8, "Encode", { mode: 2, outputs: out("STRING") }, {}));
    expect(convertUiWorkflow(document, CATALOG).graph["7:5"]?.inputs["text"]).toBe("typed");
  });

  it("refuses two nodes that would get one ID once a subgraph is opened", () => {
    const document = around({ inputs: [slot("clip", "CLIP", 21)] }, [encodePair()]);
    const nodes: unknown = document["nodes"];
    if (!Array.isArray(nodes)) throw new Error("no nodes");
    nodes.push({ id: "7:5", type: "Loader", mode: 0, inputs: [], outputs: [] });
    expect(refusalCode(document)).toBe("malformed");
  });

  it("takes no key that would replace the prototype of the graph or of a node's inputs", () => {
    const byId: unknown = JSON.parse(
      '{"nodes":[{"id":"__proto__","type":"Loader","mode":0,"inputs":[],"outputs":[]}],"links":[]}',
    );
    expect(refusalCode(byId)).toBe("malformed");
    const byName: unknown = JSON.parse(
      '{"nodes":[{"id":1,"type":"Loader","mode":0,"inputs":[],"outputs":[],' +
        '"widgets_values_named":{"__proto__":{"polluted":true},"ckpt_name":"a.safetensors"}}],"links":[]}',
    );
    const inputs = convertUiWorkflow(byName, CATALOG).graph["1"]?.inputs ?? {};
    expect(inputs).toEqual({ ckpt_name: "a.safetensors" });
    expect(Object.getPrototypeOf(inputs)).toBe(Object.prototype);
    expect(Reflect.get(inputs, "polluted")).toBeUndefined();
  });

  it("wraps a default that is a list, as any other list value", () => {
    const catalog: ObjectInfo = {
      Tags: {
        input: { required: { tags: ["COMBO", { default: ["a", "b"], options: ["a", "b"] }] } },
      },
    };
    const { graph } = convertUiWorkflow(workflow([node(1, "Tags")]), catalog);
    expect(graph["1"]?.inputs["tags"]).toEqual({ __value__: ["a", "b"] });
  });

  it("converts many primitives feeding a long reroute chain without scanning every link each time", () => {
    const count = 600;
    const nodes: Json[] = [];
    const links: RootLink[] = [];
    // Reroutes 1..count in a chain; the last feeds a Sampler's seed. Every primitive feeds the first reroute.
    for (let index = 1; index <= count; index += 1) {
      nodes.push(node(index, "Reroute", { inputs: [slot("", "*", null)], outputs: out("*") }));
      if (index > 1) links.push([links.length + 1, index - 1, 0, index, 0, "*"]);
    }
    for (let index = 1; index <= count; index += 1) {
      nodes.push(
        node(count + index, "PrimitiveNode", { outputs: out("INT"), widgets_values: [index] }),
      );
      links.push([links.length + 1, count + index, 0, 1, 0, "INT"]);
    }
    const sampler = 2 * count + 1;
    const last = links.length + 1;
    nodes.push(
      node(
        sampler,
        "Sampler",
        { inputs: [slot("seed", "INT", last, true)] },
        { seed: 0, steps: 1 },
      ),
    );
    links.push([last, count, 0, sampler, 0, "INT"]);
    const started = performance.now();
    const { graph } = convertUiWorkflow(workflow(nodes, links), CATALOG);
    expect(performance.now() - started).toBeLessThan(2_000);
    // The last primitive that reaches the widget gives its value.
    expect(graph[String(sampler)]?.inputs["seed"]).toBe(count);
  });
});
