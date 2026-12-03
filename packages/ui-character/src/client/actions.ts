// What the reference view does to the project: operation calls through the shell's service,
// and two reads of other projects for the copy dialog. One set of actions per kind (kinds.ts).
// This module sees the service's face only, so its tests run on a hand-made one.
// Spec: docs/archive/PLAN_3-6.md "캐릭터", docs/archive/PLAN_7-4.md "③ 레퍼런스 화면".

import type { RunCall, ShellService } from "@cs/ui-shell/service";
import type { RefActions, RoleRow } from "./contract.ts";
import type { KindDescriptor } from "./kinds.ts";
import { foreignItems, projectChoices } from "./model.ts";
import { strings } from "./strings.ts";

/** The part of the shell's service the view's actions use. */
export type ReferenceShell = Pick<ShellService, "api" | "project" | "reportFailure" | "cite">;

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
 * Make the view's actions for one kind.
 * @param shell - the shell's service, or a fake of the part used.
 * @param kind - the kind the actions change.
 * @returns the actions.
 */
export function createReferenceActions(shell: ReferenceShell, kind: KindDescriptor): RefActions {
  const ops = kind.operations;
  const said = kind.strings.intents;
  /** The parameters that name an item. */
  const named = (item: string): Record<string, unknown> => ({ [kind.idParam]: item });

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
          operation: ops.create,
          params: summary === "" ? { name } : { name, summary },
          intent: said.create(name),
        },
      ]),

    saveProfile: (item, name, changes) =>
      runAll([
        {
          operation: ops.update,
          params: { ...named(item), changes },
          intent: said.update(name),
        },
      ]),

    setPortrait: (item, name, asset) =>
      done([
        {
          operation: ops.update,
          params: named(item),
          inputs: [{ role: "portrait", ref: asset }],
          intent: strings.intents.setPortrait(name),
        },
      ]),

    clearPortrait: (item, name) =>
      done([
        {
          operation: ops.update,
          params: { ...named(item), clear_portrait: true },
          intent: strings.intents.clearPortrait(name),
        },
      ]),

    remove: (item, name) =>
      done([
        {
          operation: ops.delete,
          params: named(item),
          intent: said.delete(name),
        },
      ]),

    addReferences: (item, name, assets, role, note) =>
      done(
        chunks(assets, kind.limits.referencesPerCall).map((chunk) => ({
          operation: ops.addReferences,
          params: note === "" ? { ...named(item), role } : { ...named(item), role, note },
          inputs: chunk.map((asset) => ({ role: "image", ref: asset })),
          intent: strings.intents.addReferences(name, chunk.length),
        })),
      ),

    removeReference: (item, name, asset) =>
      done([
        {
          operation: ops.removeReference,
          params: named(item),
          inputs: [{ role: "image", ref: asset }],
          intent: strings.intents.removeReference(name),
        },
      ]),

    setReference: (item, name, asset, change) =>
      done([
        {
          operation: ops.setReference,
          params: { ...named(item), ...change },
          inputs: [{ role: "image", ref: asset }],
          intent: strings.intents.setReference(name),
        },
      ]),

    setRoles: (roles: readonly RoleRow[]) =>
      done([
        {
          operation: ops.setRoles,
          params: {
            roles: roles.map((role) =>
              role.key === null ? { label: role.label } : { key: role.key, label: role.label },
            ),
          },
          intent: strings.intents.setRoles,
        },
      ]),

    copy: (project, item, name) =>
      runAll([
        {
          operation: ops.copy,
          params:
            name === null
              ? { from_project: project, ...named(item) }
              : { from_project: project, ...named(item), name },
          intent: said.copy,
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

    itemsOf: async (project) => {
      try {
        const answer = await shell.api.get(STATE_ROUTE, { project });
        const found = foreignItems(kind, answer);
        if (found === null) throw new Error(strings.failures.unreadable);
        return found;
      } catch (error) {
        shell.reportFailure(error);
        return null;
      }
    },

    cite: (id, name) => {
      shell.cite({ kind: kind.citeKind, id, label: name });
    },
  };
}
