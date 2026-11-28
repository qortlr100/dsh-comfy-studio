/**
 * The chat references as the `csChatReferences` Cordis service: what the user points at in a chat message reaches the
 * agent as IDs. At `agent/pre-step` the `cs:` citations in the text the user wrote in this step are described, from
 * the current state of the session's project, in one more user-role message (`cs-mentions`): each thing's ID and the
 * facts its owner says about it, and the tool that reads the rest.
 *
 * The message is a `snapshot` form: it is what the cited things are now, assembled from the project state, not an
 * event; it is not repeated at later steps (the step's claimed messages are the user's text of this step only).
 * It leans on dsh 0.2.2-rc.5 as `@cs/project/project-updates` does: `agent/pre-step` is a waterfall whose listener
 * awaits `next()` and edits the messages of the `enter` decision (upstream `packages/core/agent/src/runtime-types.ts`,
 * `PreStepDecision`), and the agent loop logs the added message as a `user/message`.
 *
 * Modelled on DreamVerse Harness `packages/dv/chat-references` (commit ec0ac62760, MIT). The attachments of a chat
 * message are imported by `@cs/asset`, not here.
 *
 * @module @cs/chat-references
 */
import type {} from "@cs/project";
import type { ProjectId, ProjectState, SessionId } from "@cs/project/types";
import { Service, type Context } from "@deepseek-ai/cordis";
import type { PreStepDecision } from "@deepseek-ai/dsh-agent";
import { brandString } from "@deepseek-ai/dsh-brand";
import { createUserMessage, type ContextFormed, type UserMessage } from "@deepseek-ai/dsh-llm";
import z from "@deepseek-ai/schemastery";
import { expansionBlock, type ExpansionSources } from "./expand.ts";

export {
  BLOCK_HEAD,
  expansionBlock,
  mentionsOf,
  MENTION_LIMITS,
  NO_PROJECT_HEAD,
  type ExpansionSources,
  type Mention,
} from "./expand.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The chat references: the `cs:` mentions of a chat message, described to the agent. */
    csChatReferences: CsChatReferences;
  }
}

declare module "@deepseek-ai/dsh-llm" {
  interface MessageSourceMap {
    /** The message that describes the things the user's message points at. */
    "cs-mentions": { kind: "cs-mentions" } & Extract<ContextFormed, { form: "snapshot" }>;
  }
}

/** The message source kind of the mentions message. */
export const MENTIONS_KIND = "cs-mentions";

/** `csChatReferences` plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

/** The `cs:` mention expansion of chat messages. */
export default class CsChatReferences extends Service {
  static inject = ["csProject"];
  static Config = Config;

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csChatReferences");
    ctx.on("agent/pre-step", async ({ agent, signal }, next): Promise<PreStepDecision> => {
      const decision = await next();
      if (decision.kind === "reject" || signal.aborted) return decision;
      try {
        const message = await this.expansionMessage(agent.id, decision.messages);
        if (message === null || signal.aborted) return decision;
        // After the user's last message of the step, so the text that it explains comes first.
        const last = decision.messages.findLastIndex((entry) => entry.source.kind === "user");
        return { ...decision, messages: decision.messages.toSpliced(last + 1, 0, message) };
      } catch (error) {
        // A mention never fails a step: the agent just does not get the description.
        ctx
          .logger("csChatReferences")
          .warn(
            "could not expand the mentions of session %s: %s",
            agent.id,
            error instanceof Error ? error.message : String(error),
          );
        return decision;
      }
    });
  }

  /**
   * The message that describes the mentions in the text the user wrote in one step.
   * @param sessionId - the chat session.
   * @param messages - the step's messages; only those the user wrote (source kind `user`) count.
   * @returns the message; null when the user's text has no citation.
   */
  async expansionMessage(
    sessionId: string,
    messages: readonly UserMessage[],
  ): Promise<UserMessage | null> {
    const text = messages
      .filter((message) => message.source.kind === "user")
      .flatMap((message) =>
        message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])),
      )
      .join("\n");
    if (text === "") return null;
    const project = this.ctx.csProject;
    const block = await expansionBlock(
      text,
      project.sessionProject(brandString<SessionId>(sessionId)),
      this.sources(),
    );
    if (block === null) return null;
    return createUserMessage({
      content: [{ type: "text", text: block }],
      source: {
        kind: MENTIONS_KIND,
        form: "snapshot",
        sections: [{ name: MENTIONS_KIND, text: block }],
      },
    });
  }

  /** @returns the reads of the project layer that expansion needs. */
  private sources(): ExpansionSources {
    const project = this.ctx.csProject;
    return {
      getState: (id: ProjectId): ProjectState => project.getState(id),
      describe: (state, kind, id) => project.describeMention(state, kind, id),
    };
  }
}
