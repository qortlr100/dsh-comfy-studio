// What the character view does to the project: operation calls through the shell's service,
// and two reads of other projects for the copy dialog. This module sees the service's face
// only, so its tests run on a hand-made one. Spec: docs/archive/PLAN_3-6.md "캐릭터".

import { CHAR_LIMITS, CHAR_OPERATIONS } from "@cs/character/types";
import type { RunCall, ShellService } from "@cs/ui-shell/service";
import type { CharacterActions, RoleRow } from "./contract.ts";
import { foreignCharacters, projectChoices } from "./model.ts";
import { strings } from "./strings.ts";

/** The part of the shell's service the view's actions use. */
export type CharacterShell = Pick<ShellService, "api" | "project" | "reportFailure" | "cite">;

/** The route that lists the projects. */
const PROJECTS_ROUTE = "/api/cs/projects";
/** The route that reads one project's state. */
const STATE_ROUTE = "/api/cs/state";

/**
 * @param list - a list.
 * @param size - the most entries of a chunk.
 * @returns the list cut into chunks of at most `size` entries.
 */
function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < list.length; at += size) out.push(list.slice(at, at + size));
  return out;
}

/**
 * Make the view's actions.
 * @param shell - the shell's service, or a fake of the part used.
 * @returns the actions.
 */
export function createCharacterActions(shell: CharacterShell): CharacterActions {
  /**
   * Run calls one after the other and stop at the first failure.
   * @param calls - the calls, in order.
   * @returns the id of the last record written, or null when a call failed (reported to the
   *   shell) or the open project changed between two calls. No calls: null too.
   */
  const runAll = async (calls: readonly RunCall[]): Promise<string | null> => {
    // The view API runs a call on the project that is open when the call starts. A gesture is
    // about the project it was made in: when the user opens another one between two calls, the
    // rest is not run there.
    const project = shell.project.getSnapshot().projectId;
    let last: string | null = null;
    try {
      for (const call of calls) {
        if (shell.project.getSnapshot().projectId !== project) return null;
        const record = await shell.api.run(call);
        last = record.id;
      }
      return last;
    } catch (error) {
      shell.reportFailure(error);
      return null;
    }
  };

  const done = async (calls: readonly RunCall[]): Promise<boolean> =>
    (await runAll(calls)) !== null;

  return {
    create: (name, summary) =>
      runAll([
        {
          operation: CHAR_OPERATIONS.create,
          params: summary === "" ? { name } : { name, summary },
          intent: strings.intents.create(name),
        },
      ]),

    saveProfile: (character, name, changes) =>
      runAll([
        {
          operation: CHAR_OPERATIONS.update,
          params: { character, changes },
          intent: strings.intents.update(name),
        },
      ]),

    setPortrait: (character, name, asset) =>
      done([
        {
          operation: CHAR_OPERATIONS.update,
          params: { character },
          inputs: [{ role: "portrait", ref: asset }],
          intent: strings.intents.setPortrait(name),
        },
      ]),

    clearPortrait: (character, name) =>
      done([
        {
          operation: CHAR_OPERATIONS.update,
          params: { character, clear_portrait: true },
          intent: strings.intents.clearPortrait(name),
        },
      ]),

    remove: (character, name) =>
      done([
        {
          operation: CHAR_OPERATIONS.delete,
          params: { character },
          intent: strings.intents.delete(name),
        },
      ]),

    addReferences: (character, name, assets, role, note) =>
      done(
        chunks(assets, CHAR_LIMITS.referencesPerCall).map((chunk) => ({
          operation: CHAR_OPERATIONS.addReferences,
          params: note === "" ? { character, role } : { character, role, note },
          inputs: chunk.map((asset) => ({ role: "image", ref: asset })),
          intent: strings.intents.addReferences(name, chunk.length),
        })),
      ),

    removeReference: (character, name, asset) =>
      done([
        {
          operation: CHAR_OPERATIONS.removeReference,
          params: { character },
          inputs: [{ role: "image", ref: asset }],
          intent: strings.intents.removeReference(name),
        },
      ]),

    setReference: (character, name, asset, change) =>
      done([
        {
          operation: CHAR_OPERATIONS.setReference,
          params: { character, ...change },
          inputs: [{ role: "image", ref: asset }],
          intent: strings.intents.setReference(name),
        },
      ]),

    setRoles: (roles: readonly RoleRow[]) =>
      done([
        {
          operation: CHAR_OPERATIONS.setRoles,
          params: {
            roles: roles.map((role) =>
              role.key === null ? { label: role.label } : { key: role.key, label: role.label },
            ),
          },
          intent: strings.intents.setRoles,
        },
      ]),

    copy: (project, character, name) =>
      runAll([
        {
          operation: CHAR_OPERATIONS.copy,
          params:
            name === null
              ? { from_project: project, character }
              : { from_project: project, character, name },
          intent: strings.intents.copy,
        },
      ]),

    projects: async () => {
      try {
        const answer = await shell.api.get(PROJECTS_ROUTE);
        const choices = projectChoices(answer, shell.project.getSnapshot().projectId);
        if (choices === null) throw new Error(strings.failures.unreadable);
        return choices;
      } catch (error) {
        shell.reportFailure(error);
        return null;
      }
    },

    charactersOf: async (project) => {
      try {
        const answer = await shell.api.get(STATE_ROUTE, { project });
        const found = foreignCharacters(answer);
        if (found === null) throw new Error(strings.failures.unreadable);
        return found;
      } catch (error) {
        shell.reportFailure(error);
        return null;
      }
    },

    cite: (id, name) => {
      shell.cite({ kind: "character", id, label: name });
    },
  };
}
