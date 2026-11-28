/**
 * Mention kinds: how the owner of a thing describes it to the agent when the user points at it in a chat message
 * with a citation `@[label](cs:<kind>/<id>)` (`grammar.ts`). A component registers one kind per thing it owns
 * (`workflow`, `character`, `document`, `asset`); `@cs/chat-references` asks for the descriptions of the mentions of
 * a message and gives them to the agent.
 *
 * Called by the `csProject` service only (`registerMentionKind`, `listMentionKinds`, `describeMention`).
 *
 * @module @cs/project/mention-kinds
 */
import { ProjectError } from "./shared.ts";
import type { MentionKindSpec, ProjectState } from "./types.ts";

/** The kinds a component cannot register: a record is described by the mention's reader, and an input names no thing. */
const RESERVED_KINDS = new Set(["record", "input"]);

/** A kind as it stands in a citation URI. */
const KIND_NAME = /^[a-z][a-z0-9_]*$/;

/** The registered mention kinds. */
export class MentionKinds {
  private readonly kinds = new Map<string, MentionKindSpec>();
  private readonly hasComponent: (key: string) => boolean;
  private readonly warn: (message: string) => void;

  /**
   * @param hasComponent - whether a component key is registered.
   * @param warn - takes the message of a `describe` that threw.
   */
  constructor(hasComponent: (key: string) => boolean, warn: (message: string) => void) {
    this.hasComponent = hasComponent;
    this.warn = warn;
  }

  /**
   * @param spec - the kind and how its owner describes one of its things.
   * @returns a function that removes the kind.
   * @throws ProjectError `kind_exists` for a registered kind; `invalid_params` for a kind that is reserved or is not
   *   lower-case letters, digits and `_`, and for an unregistered component key.
   */
  register(spec: MentionKindSpec): () => void {
    if (!KIND_NAME.test(spec.kind) || RESERVED_KINDS.has(spec.kind)) {
      throw new ProjectError(
        "invalid_params",
        `Mention kind ${JSON.stringify(spec.kind)} is reserved or is not lower-case letters, digits and '_'.`,
      );
    }
    if (!this.hasComponent(spec.component)) {
      throw new ProjectError(
        "invalid_params",
        `Mention kind ${spec.kind} names the component '${spec.component}', which no plugin registered.`,
      );
    }
    if (this.kinds.has(spec.kind)) {
      throw new ProjectError("kind_exists", `Mention kind ${spec.kind} is registered already.`);
    }
    this.kinds.set(spec.kind, spec);
    return () => {
      if (this.kinds.get(spec.kind) === spec) this.kinds.delete(spec.kind);
    };
  }

  /** @returns the registered kinds in registration order. */
  list(): string[] {
    return [...this.kinds.keys()];
  }

  /**
   * @param state - the project's current state.
   * @param kind - a kind of a citation URI.
   * @param id - the ID the citation names.
   * @returns the owner's description; null for an unregistered kind, an ID the kind does not have, and a `describe`
   *   that threw (which is logged: a mention never fails a turn).
   */
  async describe(state: ProjectState, kind: string, id: string): Promise<string | null> {
    const spec = this.kinds.get(kind);
    if (spec === undefined) return null;
    try {
      return await spec.describe(state, id);
    } catch (error: unknown) {
      this.warn(
        `Mention kind ${kind} could not describe ${JSON.stringify(id)}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }
}
