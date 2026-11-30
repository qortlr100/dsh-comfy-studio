/**
 * Turns a ComfyUI "UI format" workflow (the document the ComfyUI frontend saves: nodes on a canvas, links between
 * slots, widget values) into the API format a server runs (`{ id: { class_type, inputs } }`).
 *
 * ComfyUI has no server route for this. The frontend does it in the browser when it queues a workflow or exports it
 * with "Export (API)". This module does the same from the saved document and the server's node definitions
 * (`/object_info`), so that a workflow saved on a server can become a template without a browser. It was written from
 * how ComfyUI frontend v1.59.11 behaves (source read, and checked against workflows a real server ran, 2026-11-30);
 * it shares no code with it.
 *
 * What it follows:
 * - Widget values come from the names the frontend saves next to the positions (`widgets_values_named`). A document
 *   from an older frontend has positions only; those are matched to the node's definition and refused when the count
 *   does not fit, since a guess would put a value under the wrong input.
 * - A subgraph instance is replaced by the nodes of its definition. Their IDs are the path through the instances,
 *   joined with `:` (`12:3` is node 3 inside instance 12), as the frontend names them.
 * - A muted node and what hangs on it alone are left out; a bypassed node passes the matching input through.
 * - `Reroute` passes its input through; a `PrimitiveNode` gives its value to the widgets it feeds; notes are dropped.
 *
 * What it does not do: group nodes (the older grouping, refused by name), nodes the server does not have (refused by
 * name: without the definition the widgets cannot be told apart), and what frontend extensions do while queueing
 * (dynamic prompt syntax in a text stays as written).
 *
 * @module @cs/comfy/ui-to-api
 */
import {
  WorkflowFormatError,
  inputSpecOptions,
  inputSpecType,
  type ApiGraph,
  type InputSpec,
  type NodeInfo,
  type ObjectInfo,
} from "./workflow.ts";

/** Why a UI-format workflow could not be converted. */
export type UiWorkflowErrorCode =
  /** The document is not a UI-format workflow, or a part of it is not shaped as one. */
  | "malformed"
  /** It uses node classes the server does not have. */
  | "unknown_nodes"
  /** It uses a kind of node this module does not convert (group nodes). */
  | "unsupported_nodes"
  /** A node's widget values are saved by position only and do not fit the node's definition. */
  | "widget_values"
  /** A subgraph contains itself, or links run in a circle through virtual nodes. */
  | "cycle"
  /** It is larger than {@link UI_WORKFLOW_LIMITS}. */
  | "too_large"
  /** Nothing is left to run once muted and bypassed nodes are left out. */
  | "empty";

/**
 * A UI-format workflow that cannot be converted, with a sentence that says why. The sentence is Korean, as the other
 * sentences of this library that a person reads: the workflow screen shows it as it is.
 */
export class UiWorkflowError extends WorkflowFormatError {
  code: UiWorkflowErrorCode;

  constructor(code: UiWorkflowErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** The most nodes a converted graph may have, and the deepest nesting of subgraphs. */
export const UI_WORKFLOW_LIMITS = { nodes: 2000, depth: 16 } as const;

/** What a conversion gives. */
export interface UiConversion {
  /** The API-format graph. */
  graph: ApiGraph;
  /** Sentences (Korean) about what the conversion left out or filled in; empty when there is nothing to say. */
  notes: string[];
}

/** An input slot of a node as the document has it. */
interface Slot {
  name: string;
  type: string;
  /** The ID of the link that ends here, or null. */
  link: string | null;
  /** Whether the slot belongs to a widget. */
  widget: boolean;
}

interface Link {
  origin: string;
  originSlot: number;
  target: string;
  targetSlot: number;
}

interface UiNode {
  id: string;
  type: string;
  mode: number;
  title: string | null;
  inputs: Slot[];
  outputs: Array<{ type: string }>;
  /** Widget values by position, or null. */
  values: unknown[] | null;
  /** Widget values by name, or null when the document has positions only. */
  named: Record<string, unknown> | null;
}

/** The nodes and links of one canvas: the root graph or a subgraph definition. */
interface Scope {
  nodes: UiNode[];
  byId: Map<string, UiNode>;
  links: Map<string, Link>;
  /** The links by the ID of the node they leave. */
  leaving: Map<string, Link[]>;
}

/** An input or output of a subgraph definition. */
interface Port {
  name: string;
  type: string;
  links: string[];
}

interface Definition extends Scope {
  id: string;
  inputs: Port[];
  outputs: Port[];
  /** The ID links inside the definition use for "comes from an input of the subgraph". */
  inputNode: string;
}

/** A node as it will run: a node of the root graph, or of a subgraph definition under one instance of it. */
interface Placed {
  /** The ID in the API graph: the instance path and the node's own ID. */
  id: string;
  path: string[];
  node: UiNode;
  scope: Scope;
  /** The subgraph instance this node is inside of. */
  host: Placed | null;
  /** The definition, when the node is a subgraph instance. */
  definition: Definition | null;
}

/** Where an input's value comes from: an output of a node that runs, or a literal. */
type Source = { node: string; slot: number } | { value: unknown };

/** litegraph's node modes that take a node out of the run. */
const MUTED = 2;
const BYPASSED = 4;

/** Frontend-only node types. */
const REROUTE = "Reroute";
const PRIMITIVE = "PrimitiveNode";
const NOTES = new Set(["Note", "MarkdownNote"]);

/** Widgets the frontend saves but does not send: the "control after generate" pair. */
const CONTROL_NAMES = ["control_after_generate", "control_filter_list"];

/** The keys the frontend wraps a list value in, so that the server does not read it as a link. */
const WRAPPED_VALUE = "__value__";
const WRAPPED_TYPE = "__type__";

/**
 * A name that cannot be a key of the graph or of a node's inputs: assigning to it would replace the object's
 * prototype instead of adding a key.
 */
const UNSAFE_KEY = "__proto__";

/** Input types whose value is typed into a widget. */
const WIDGET_TYPES = new Set(["INT", "FLOAT", "STRING", "BOOLEAN", "COMBO"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @returns an ID as text, or null when the value is not an ID. */
function idOf(value: unknown): string | null {
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

/** @returns a slot type as text; `*` (any) when the document gives none. */
function typeOf(value: unknown): string {
  return typeof value === "string" ? value : "*";
}

function malformed(message: string): UiWorkflowError {
  return new UiWorkflowError("malformed", message);
}

/**
 * @param value - a parsed JSON document.
 * @returns whether it is shaped as a UI-format workflow (a `nodes` list and a `links` list).
 */
export function isUiWorkflow(value: unknown): boolean {
  return isRecord(value) && Array.isArray(value["nodes"]) && Array.isArray(value["links"]);
}

function parseLink(raw: unknown, where: string): [string, Link] {
  // The root graph saves a link as a list, a subgraph as an object.
  const parts: unknown[] = Array.isArray(raw)
    ? raw
    : isRecord(raw)
      ? [raw["id"], raw["origin_id"], raw["origin_slot"], raw["target_id"], raw["target_slot"]]
      : [];
  const [id, origin, originSlot, target, targetSlot] = parts;
  const linkId = idOf(id);
  const originId = idOf(origin);
  const targetId = idOf(target);
  if (
    linkId === null ||
    originId === null ||
    targetId === null ||
    typeof originSlot !== "number" ||
    typeof targetSlot !== "number"
  ) {
    throw malformed(`${where}의 링크 하나가 링크의 모양이 아닙니다.`);
  }
  return [linkId, { origin: originId, originSlot, target: targetId, targetSlot }];
}

function parseNode(raw: unknown, where: string): UiNode {
  if (!isRecord(raw)) throw malformed(`${where}의 노드 하나가 객체가 아닙니다.`);
  const id = idOf(raw["id"]);
  const type = raw["type"];
  if (id === null || id === UNSAFE_KEY || typeof type !== "string" || type === "") {
    throw malformed(`${where}의 노드 하나에 ID나 종류가 없습니다.`);
  }
  const inputs: Slot[] = [];
  for (const slot of Array.isArray(raw["inputs"]) ? raw["inputs"] : []) {
    if (!isRecord(slot) || typeof slot["name"] !== "string") {
      throw malformed(`${where}의 노드 ${id}에 이름 없는 입력이 있습니다.`);
    }
    inputs.push({
      name: slot["name"],
      type: typeOf(slot["type"]),
      link: idOf(slot["link"]),
      widget: isRecord(slot["widget"]),
    });
  }
  const outputs: Array<{ type: string }> = [];
  for (const slot of Array.isArray(raw["outputs"]) ? raw["outputs"] : []) {
    outputs.push({ type: isRecord(slot) ? typeOf(slot["type"]) : "*" });
  }
  const values = raw["widgets_values"];
  const named = raw["widgets_values_named"];
  return {
    id,
    type,
    mode: typeof raw["mode"] === "number" ? raw["mode"] : 0,
    title: typeof raw["title"] === "string" && raw["title"] !== "" ? raw["title"] : null,
    inputs,
    outputs,
    values: Array.isArray(values) ? values : null,
    // Some extensions save their values as an object under `widgets_values`; that is by name too.
    named: isRecord(named) ? named : isRecord(values) ? values : null,
  };
}

function parseScope(raw: Record<string, unknown>, where: string): Scope {
  if (!Array.isArray(raw["nodes"])) throw malformed(`${where}에 노드 목록이 없습니다.`);
  const nodes: UiNode[] = [];
  const byId = new Map<string, UiNode>();
  for (const item of raw["nodes"]) {
    const node = parseNode(item, where);
    if (byId.has(node.id)) throw malformed(`${where}에 ID가 ${node.id}인 노드가 둘 있습니다.`);
    byId.set(node.id, node);
    nodes.push(node);
  }
  const links = new Map<string, Link>();
  const leaving = new Map<string, Link[]>();
  for (const item of Array.isArray(raw["links"]) ? raw["links"] : []) {
    // A removed link leaves a hole in older documents.
    if (item === null) continue;
    const [id, link] = parseLink(item, where);
    links.set(id, link);
    const from = leaving.get(link.origin);
    if (from === undefined) leaving.set(link.origin, [link]);
    else from.push(link);
  }
  return { nodes, byId, links, leaving };
}

function parsePorts(raw: unknown, where: string): Port[] {
  const ports: Port[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!isRecord(item) || typeof item["name"] !== "string") {
      throw malformed(`${where}에 이름 없는 입력이나 출력이 있습니다.`);
    }
    const links: string[] = [];
    for (const link of Array.isArray(item["linkIds"]) ? item["linkIds"] : []) {
      const id = idOf(link);
      if (id !== null) links.push(id);
    }
    ports.push({ name: item["name"], type: typeOf(item["type"]), links });
  }
  return ports;
}

function parseDefinitions(document: Record<string, unknown>): Map<string, Definition> {
  const definitions = new Map<string, Definition>();
  const holder = document["definitions"];
  const list = isRecord(holder) && Array.isArray(holder["subgraphs"]) ? holder["subgraphs"] : [];
  for (const raw of list) {
    if (!isRecord(raw) || typeof raw["id"] !== "string" || raw["id"] === "") {
      throw malformed("ID가 없는 서브그래프 정의가 있습니다.");
    }
    const id = raw["id"];
    const where = `서브그래프 ${id.slice(0, 8)}`;
    const inputNode = isRecord(raw["inputNode"]) ? idOf(raw["inputNode"]["id"]) : null;
    definitions.set(id, {
      ...parseScope(raw, where),
      id,
      inputs: parsePorts(raw["inputs"], where),
      outputs: parsePorts(raw["outputs"], where),
      inputNode: inputNode ?? "-10",
    });
  }
  return definitions;
}

/** litegraph's rule for whether two slot types may be linked: equal, either one "any", or lists that share a type. */
function typesMatch(a: string, b: string): boolean {
  if (a === "" || a === "*" || b === "" || b === "*") return true;
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (left === right) return true;
  if (!left.includes(",") && !right.includes(",")) return false;
  const rights = right.split(",");
  return left.split(",").some((one) => one === "*" || rights.includes(one) || rights.includes("*"));
}

/** @returns the input specs of a node class by name, in the order the node shows them. */
function specsOf(info: NodeInfo | undefined): Array<[string, InputSpec]> {
  const out: Array<[string, InputSpec]> = [];
  for (const section of [info?.input?.required, info?.input?.optional]) {
    for (const [name, spec] of Object.entries(section ?? {})) {
      if (Array.isArray(spec)) out.push([name, spec]);
    }
  }
  return out;
}

/** @returns whether an input of a node class is typed into a widget (and not only linked). */
function isWidgetSpec(spec: InputSpec): boolean {
  return WIDGET_TYPES.has(inputSpecType(spec)) && spec[1]?.["forceInput"] !== true;
}

/** @returns whether a saved widget name is one of the "control after generate" widgets, which are not sent. */
function isControlName(name: string, specs: Array<[string, InputSpec]>): boolean {
  if (specs.some(([input]) => input === name)) return false;
  if (CONTROL_NAMES.some((control) => name === control || name.endsWith(` ${control}`))) {
    return true;
  }
  // A definition may name its control widget itself.
  return specs.some(([, spec]) => CONTROL_NAMES.some((control) => spec[1]?.[control] === name));
}

/**
 * The widget names of a node class in the order an older frontend saved their values: one per typed input, a control
 * widget after a seed, an upload widget after a file choice.
 * @param specs - the class's input specs.
 * @returns the names; a control widget is the empty string.
 */
function positionalNames(specs: Array<[string, InputSpec]>): string[] {
  const names: string[] = [];
  for (const [name, spec] of specs) {
    if (!isWidgetSpec(spec)) continue;
    const type = inputSpecType(spec);
    const options = spec[1] ?? {};
    names.push(name);
    const control = options["control_after_generate"];
    const seeded = type === "INT" && control === undefined && /^(noise_)?seed$/.test(name);
    if (seeded || (control !== undefined && control !== false && type !== "STRING")) {
      names.push("");
      if (type === "COMBO") names.push("");
    }
    const uploads = ["image_upload", "video_upload", "animated_image_upload", "audio_upload"];
    if (type === "COMBO" && uploads.some((flag) => options[flag] === true)) names.push("upload");
  }
  return names;
}

/** @returns the value a widget starts with when the document has none for it; undefined when the spec gives none. */
function defaultOf(spec: InputSpec): unknown {
  const options = spec[1] ?? {};
  if (options["default"] !== undefined) return options["default"];
  switch (inputSpecType(spec)) {
    case "INT":
    case "FLOAT":
      return 0;
    case "STRING":
      return "";
    case "BOOLEAN":
      return false;
    case "COMBO":
      return inputSpecOptions(spec)?.[0];
    default:
      return undefined;
  }
}

/** @returns a literal as the frontend sends it: a list is wrapped, so that the server does not read it as a link. */
function sent(value: unknown, type: string | undefined): unknown {
  if (type === "CURVE" && value !== null && value !== undefined) {
    return { [WRAPPED_TYPE]: "CURVE", [WRAPPED_VALUE]: value };
  }
  return Array.isArray(value) ? { [WRAPPED_VALUE]: value } : value;
}

/** One conversion: the parsed document, the placed nodes and what was noticed on the way. */
class Conversion {
  private readonly definitions: Map<string, Definition>;
  private readonly info: ObjectInfo;
  /** Every node of the root graph and of every expanded subgraph instance, by API ID. */
  private readonly placed = new Map<string, Placed>();
  /** Widget values a `PrimitiveNode` gives: API ID of the node (or subgraph instance) → input name → value. */
  private readonly given = new Map<string, Map<string, unknown>>();
  private skipped = 0;
  private defaults = 0;
  private dynamicTexts = 0;
  private unmatchedBypass = 0;

  constructor(document: Record<string, unknown>, info: ObjectInfo) {
    this.info = info;
    this.definitions = parseDefinitions(document);
    this.place(parseScope(document, "워크플로"), [], null, []);
  }

  /** Whether a class is one the server runs; an own key, so that `constructor` is not one. */
  private definitionOf(type: string): NodeInfo | undefined {
    return Object.hasOwn(this.info, type) ? this.info[type] : undefined;
  }

  /** Put the nodes of a canvas under a path, and the nodes of the subgraph instances among them under theirs. */
  private place(scope: Scope, path: string[], host: Placed | null, open: string[]): void {
    for (const node of scope.nodes) {
      const definition = this.definitions.get(node.type) ?? null;
      const placed: Placed = {
        id: [...path, node.id].join(":"),
        path,
        node,
        scope,
        host,
        definition,
      };
      if (this.placed.has(placed.id)) {
        throw malformed(`펼친 뒤의 ID ${placed.id}이(가) 두 노드에 겹칩니다.`);
      }
      this.placed.set(placed.id, placed);
      if (this.placed.size > UI_WORKFLOW_LIMITS.nodes) {
        throw new UiWorkflowError(
          "too_large",
          `서브그래프를 펼치면 노드가 ${String(UI_WORKFLOW_LIMITS.nodes)}개를 넘습니다.`,
        );
      }
      if (definition === null) continue;
      // What is inside a muted or bypassed instance does not run.
      if (node.mode === MUTED || node.mode === BYPASSED) continue;
      if (open.includes(definition.id)) {
        throw new UiWorkflowError("cycle", "워크플로의 서브그래프가 자기 자신을 담고 있습니다.");
      }
      if (open.length >= UI_WORKFLOW_LIMITS.depth) {
        throw new UiWorkflowError(
          "too_large",
          `서브그래프가 ${String(UI_WORKFLOW_LIMITS.depth)}단보다 깊게 겹쳐 있습니다.`,
        );
      }
      this.place(definition, [...path, node.id], placed, [...open, definition.id]);
    }
  }

  /** The input of a subgraph instance that a port of its definition stands for; undefined when the document dropped it. */
  private static slotOf(instance: Placed, port: Port): Slot | undefined {
    return instance.node.inputs.find((slot) => slot.name === port.name);
  }

  /** The value typed into a subgraph instance for one of its inputs, when it has one. */
  private typedInto(instance: Placed, port: Port): Source | undefined {
    const given = this.given.get(instance.id);
    if (given?.has(port.name) === true) return { value: given.get(port.name) };
    const { named, values } = instance.node;
    if (named !== null) {
      const value = Object.hasOwn(named, port.name) ? named[port.name] : undefined;
      return value === undefined ? undefined : { value };
    }
    if (values === null || instance.definition === null) return undefined;
    // By position: one value per input that has a widget. The frontend drops an unlinked widget input from the saved
    // list, so an input that is not there had a widget too.
    let index = 0;
    for (const other of instance.definition.inputs) {
      const slot = Conversion.slotOf(instance, other);
      const widget = slot === undefined || slot.widget;
      if (other === port) {
        const value = widget ? values[index] : undefined;
        return value === undefined ? undefined : { value };
      }
      if (widget) index += 1;
    }
    return undefined;
  }

  /** Where the value of an input comes from; undefined when nothing that runs feeds it. */
  private sourceOfInput(
    at: Placed,
    slot: Slot,
    seen: Set<string>,
    type?: string,
  ): Source | undefined {
    const key = `${at.id} in ${slot.name}`;
    if (seen.has(key)) {
      throw new UiWorkflowError("cycle", `노드 ${at.id}을(를) 지나는 링크가 제자리로 돌아옵니다.`);
    }
    seen.add(key);
    if (slot.link === null) return undefined;
    const link = at.scope.links.get(slot.link);
    if (link === undefined) {
      throw malformed(`노드 ${at.id}의 입력 ${slot.name}이(가) 없는 링크를 가리킵니다.`);
    }
    const host = at.host;
    const inside = host?.definition ?? null;
    if (host !== null && inside !== null && link.origin === inside.inputNode) {
      // The link comes from an input of the subgraph: go on outside, at the instance.
      const port = inside.inputs.at(link.originSlot);
      if (port === undefined) {
        throw malformed(`노드 ${at.id}이(가) 서브그래프에 없는 입력에 이어져 있습니다.`);
      }
      const outer = Conversion.slotOf(host, port);
      if (outer === undefined || outer.link === null) return this.typedInto(host, port);
      // A link that nothing running feeds (a muted node, a PrimitiveNode) leaves the value typed into the instance,
      // as an unfed link leaves a node its own widget value.
      return this.sourceOfInput(host, outer, seen) ?? this.typedInto(host, port);
    }
    const origin = this.placed.get([...at.path, link.origin].join(":"));
    if (origin === undefined) {
      throw malformed(`노드 ${at.id}의 입력 ${slot.name}이(가) 없는 노드에 이어져 있습니다.`);
    }
    return this.sourceOfOutput(origin, link.originSlot, type ?? slot.type, seen);
  }

  /** The inputs of a node in the order the canvas shows them, which is what a bypass looks through. */
  private shownInputs(at: Placed): Slot[] {
    if (at.definition !== null) {
      const instance = at;
      return at.definition.inputs.map(
        (port) =>
          Conversion.slotOf(instance, port) ?? {
            name: port.name,
            type: port.type,
            link: null,
            widget: true,
          },
      );
    }
    const saved = at.node.inputs;
    const specs = specsOf(this.definitionOf(at.node.type));
    if (specs.length === 0) return saved;
    // The frontend gives a node its link-only inputs first and then one input per widget, each group in the order of
    // the definition, and saves the list without the widget inputs nothing is linked to. So: the saved link-only
    // inputs as they are, then the widget inputs of the definition, the ones the saved list left out put back.
    const shown = saved.filter((slot) => !slot.widget);
    for (const [name, spec] of specs) {
      const slot = saved.find((one) => one.name === name);
      if (slot === undefined) {
        shown.push({ name, type: inputSpecType(spec), link: null, widget: true });
      } else if (slot.widget) {
        shown.push(slot);
      }
    }
    for (const slot of saved) if (!shown.includes(slot)) shown.push(slot);
    return shown;
  }

  /** The input a bypassed node passes through for one of its outputs; undefined when none fits. */
  private passedThrough(at: Placed, output: number, type: string): Slot | undefined {
    const inputs = this.shownInputs(at);
    if (type === "*" || type === "") return inputs.at(output) ?? inputs.at(0);
    const produced =
      at.definition === null
        ? (at.node.outputs.at(output)?.type ?? "*")
        : (at.definition.outputs.at(output)?.type ?? "*");
    const fits = (slot: Slot) => typesMatch(slot.type, produced) && typesMatch(slot.type, type);
    const opposite = inputs.at(output);
    if (opposite !== undefined && fits(opposite)) return opposite;
    return inputs.find((slot) => slot.type === type) ?? inputs.find(fits);
  }

  /** Where the value of an output comes from; undefined when the node does not run and passes nothing through. */
  private sourceOfOutput(
    at: Placed,
    output: number,
    type: string,
    seen: Set<string>,
  ): Source | undefined {
    const key = `${at.id} out ${String(output)}`;
    if (seen.has(key)) {
      throw new UiWorkflowError("cycle", `노드 ${at.id}을(를) 지나는 링크가 제자리로 돌아옵니다.`);
    }
    seen.add(key);
    const { node, definition } = at;
    if (node.mode === MUTED) return undefined;
    if (node.mode === BYPASSED) {
      const through = this.passedThrough(at, output, type);
      if (through === undefined) {
        this.unmatchedBypass += 1;
        return undefined;
      }
      return this.sourceOfInput(at, through, seen);
    }
    if (definition !== null) {
      const port = definition.outputs.at(output);
      if (port === undefined) {
        throw malformed(`노드 ${at.id}이(가) 서브그래프에 없는 출력에서 이어져 있습니다.`);
      }
      const inner = definition.links.get(port.links.at(0) ?? "");
      if (inner === undefined) return undefined;
      if (inner.origin === definition.inputNode) {
        // An input of the subgraph wired straight to an output of it.
        const passed = definition.inputs.at(inner.originSlot);
        if (passed === undefined) return undefined;
        const outer = Conversion.slotOf(at, passed);
        if (outer !== undefined && outer.link !== null) {
          return this.sourceOfInput(at, outer, seen, type) ?? this.typedInto(at, passed);
        }
        return this.typedInto(at, passed);
      }
      const origin = this.placed.get([...at.path, node.id, inner.origin].join(":"));
      return origin === undefined
        ? undefined
        : this.sourceOfOutput(origin, inner.originSlot, type, seen);
    }
    if (node.type === REROUTE) {
      const slot = node.inputs.at(output);
      return slot === undefined ? undefined : this.sourceOfInput(at, slot, seen, type);
    }
    if (node.type === PRIMITIVE || NOTES.has(node.type)) return undefined;
    return { node: at.id, slot: output };
  }

  /** Give the value of every `PrimitiveNode` to the widgets it is linked to, through reroutes. */
  private givePrimitives(): void {
    for (const at of this.placed.values()) {
      if (at.node.type !== PRIMITIVE) continue;
      const { named, values } = at.node;
      const value = named !== null && Object.hasOwn(named, "value") ? named["value"] : values?.[0];
      if (value === undefined) continue;
      const pending = [at.node.id];
      const visited = new Set<string>();
      for (let from = pending.pop(); from !== undefined; from = pending.pop()) {
        if (visited.has(from)) continue;
        visited.add(from);
        for (const link of at.scope.leaving.get(from) ?? []) {
          const target = at.scope.byId.get(link.target);
          if (target === undefined) continue;
          if (target.type === REROUTE) {
            pending.push(target.id);
            continue;
          }
          const slot = target.inputs.at(link.targetSlot);
          if (slot === undefined) continue;
          const id = [...at.path, target.id].join(":");
          const given = this.given.get(id) ?? new Map<string, unknown>();
          given.set(slot.name, value);
          this.given.set(id, given);
        }
      }
    }
  }

  /** The widget values of a node that runs, by input name. */
  private widgetValues(at: Placed, specs: Array<[string, InputSpec]>): Map<string, unknown> {
    const out = new Map<string, unknown>();
    const { named, values } = at.node;
    if (named !== null) {
      for (const [name, value] of Object.entries(named)) {
        if (value !== undefined && !isControlName(name, specs)) out.set(name, value);
      }
    } else if (values !== null && values.length > 0) {
      const names = positionalNames(specs);
      if (names.length !== values.length) {
        throw new UiWorkflowError(
          "widget_values",
          `노드 ${at.id}(${at.node.type})은(는) 예전 ComfyUI가 저장한 것이라 위젯 값 ${String(values.length)}개가 ` +
            `순서로만 적혀 있고, 이 서버의 그 노드가 가진 ${String(names.length)}개와 맞지 않습니다. ` +
            "ComfyUI에서 워크플로를 열어 다시 저장하세요. 새 ComfyUI는 값을 이름으로 저장합니다.",
        );
      }
      for (const [index, name] of names.entries()) {
        if (name !== "" && values[index] !== undefined) out.set(name, values[index]);
      }
    }
    for (const [name, value] of this.given.get(at.id) ?? []) out.set(name, value);
    return out;
  }

  /**
   * @returns the API graph and the notes.
   * @throws UiWorkflowError when the workflow cannot be converted.
   */
  run(): UiConversion {
    this.givePrimitives();
    const graph: ApiGraph = {};
    const unknown = new Set<string>();
    const groups = new Set<string>();
    for (const at of this.placed.values()) {
      const { node } = at;
      if (node.mode === MUTED || node.mode === BYPASSED) {
        this.skipped += 1;
        continue;
      }
      if (at.definition !== null || node.type === REROUTE || node.type === PRIMITIVE) continue;
      if (NOTES.has(node.type)) continue;
      const info = this.definitionOf(node.type);
      if (info === undefined) {
        if (node.type.startsWith("workflow>") || node.type.startsWith("workflow/")) {
          groups.add(node.type);
        } else {
          unknown.add(node.type);
        }
        continue;
      }
      const specs = specsOf(info);
      const types = new Map(specs.map(([name, spec]) => [name, spec]));
      const inputs: Record<string, unknown> = {};
      for (const [name, value] of this.widgetValues(at, specs)) {
        if (name === UNSAFE_KEY) continue;
        const spec = types.get(name);
        inputs[name] = sent(value, spec === undefined ? undefined : inputSpecType(spec));
        if (
          spec?.[1]?.["dynamicPrompts"] === true &&
          typeof value === "string" &&
          /\{[^{}]*\|[^{}]*\}/.test(value)
        ) {
          this.dynamicTexts += 1;
        }
      }
      for (const slot of node.inputs) {
        if (slot.link === null || slot.name === UNSAFE_KEY) continue;
        const source = this.sourceOfInput(at, slot, new Set());
        if (source === undefined) continue;
        inputs[slot.name] =
          "value" in source ? sent(source.value, undefined) : [source.node, source.slot];
      }
      // An input the server's node has gained since the workflow was saved starts with its default, as on the canvas.
      for (const [name, spec] of specs) {
        if (Object.hasOwn(inputs, name) || !isWidgetSpec(spec)) continue;
        const value = defaultOf(spec);
        if (value === undefined) continue;
        inputs[name] = sent(value, inputSpecType(spec));
        this.defaults += 1;
      }
      graph[at.id] = {
        class_type: node.type,
        inputs,
        _meta: { title: node.title ?? info.display_name ?? node.type },
      };
    }
    if (groups.size > 0) {
      throw new UiWorkflowError(
        "unsupported_nodes",
        `그룹 노드(${listed(groups)})를 쓰는 워크플로는 변환할 수 없습니다. ` +
          "ComfyUI에서 서브그래프로 바꾸거나 그룹을 풀고 다시 저장하세요.",
      );
    }
    if (unknown.size > 0) {
      throw new UiWorkflowError(
        "unknown_nodes",
        `서버에 없는 노드 클래스가 있습니다: ${listed(unknown)}. 노드 정의가 없으면 변환할 수 없습니다. ` +
          "서버에 빠진 커스텀 노드를 설치하거나, 이 워크플로를 만든 서버를 고르세요.",
      );
    }
    // A link to a node that does not run (it was only virtual) is no input.
    for (const node of Object.values(graph)) {
      for (const [name, value] of Object.entries(node.inputs)) {
        if (
          Array.isArray(value) &&
          value.length === 2 &&
          typeof value[0] === "string" &&
          !Object.hasOwn(graph, value[0])
        ) {
          delete node.inputs[name];
        }
      }
    }
    if (Object.keys(graph).length === 0) {
      throw new UiWorkflowError(
        "empty",
        "실행되는 노드가 없습니다. 모든 노드가 mute나 bypass이거나 메모입니다.",
      );
    }
    return { graph, notes: this.notes() };
  }

  private notes(): string[] {
    const notes: string[] = [];
    if (this.skipped > 0) {
      notes.push(
        `mute나 bypass된 노드 ${String(this.skipped)}개를 뺐습니다. ComfyUI도 실행할 때 뺍니다.`,
      );
    }
    if (this.unmatchedBypass > 0) {
      notes.push(
        `bypass된 노드를 지나는 링크 ${String(this.unmatchedBypass)}개는 통과시킬 같은 종류의 입력이 없어 ` +
          "끊었습니다.",
      );
    }
    if (this.defaults > 0) {
      notes.push(
        `저장된 값이 없는 입력 ${String(this.defaults)}개에 이 서버의 노드 기본값을 넣었습니다.`,
      );
    }
    if (this.dynamicTexts > 0) {
      notes.push(
        `동적 프롬프트 문법({a|b})이 든 글 ${String(this.dynamicTexts)}개를 적힌 그대로 두었습니다. ` +
          "ComfyUI는 큐에 넣을 때마다 하나를 고릅니다.",
      );
    }
    return notes;
  }
}

/** @returns the first names of a set, quoted, for a sentence. */
function listed(names: Set<string>): string {
  const all = Array.from(names).toSorted();
  const shown = all.slice(0, 8).map((name) => `"${name.slice(0, 80)}"`);
  return all.length > shown.length
    ? `${shown.join(", ")} 외 ${String(all.length - shown.length)}개`
    : shown.join(", ");
}

/**
 * Convert a UI-format workflow to API format.
 * @param document - the parsed workflow document (see {@link isUiWorkflow}).
 * @param info - the node definitions of the server the workflow will run on (its whole `/object_info`).
 * @returns the API graph and notes about what was left out or filled in.
 * @throws UiWorkflowError when the document is not a UI-format workflow or cannot be converted; its `code` says which.
 */
export function convertUiWorkflow(document: unknown, info: ObjectInfo): UiConversion {
  if (!isRecord(document) || !isUiWorkflow(document)) {
    throw malformed("ComfyUI의 UI 형식 워크플로가 아닙니다.");
  }
  return new Conversion(document, info).run();
}
