/**
 * The `csPreset` service on a Cordis context with stand-ins for the dsh services it uses: the storage domain (memory
 * tables), the skill registry, the tool registry, the system prompt, the agent registry and the Connection. The real
 * services are checked by the integration test.
 */
import { Context } from "@deepseek-ai/cordis";
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import type { SkillRegistration } from "@deepseek-ai/dsh-skill";
import { defineDomain } from "@deepseek-ai/dsh-storage-domain";
import type { PromptSection } from "@deepseek-ai/dsh-system-prompt";
import type { ToolDefinition, ToolRunContext } from "@deepseek-ai/dsh-tools";
import { defined, standIn } from "@cs/project/testing/support";
import { afterEach, describe, expect, it } from "vitest";
import CsPreset, { presetDomain, PRESET_DOMAIN_NAME } from "./index.ts";
import { memoryTables } from "./testing/memory-tables.ts";
import { PRESET_DOMAIN, PRESET_ROUTES, PRESET_TOOLS, type Preset } from "./types.ts";

const contexts: Context[] = [];

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose();
});

/** Mount the service beside stand-ins and return what they saw. */
async function start() {
  const context = new Context();
  contexts.push(context);
  const tables = memoryTables();
  let open = 0;
  const skills = new Map<string, SkillRegistration>();
  const tools = new Map<string, ToolDefinition>();
  const sections = new Map<string, PromptSection>();
  const routes = new Map<string, ConnectionFetchRoute>();
  context.provide(
    "storageDomain",
    standIn({
      open: (spec: { name: string }) => {
        if (spec.name !== PRESET_DOMAIN_NAME) throw new Error(`unexpected domain ${spec.name}`);
        open += 1;
        return Promise.resolve({
          name: spec.name,
          table: (name: "presets" | "versions" | "proposals") => tables[name],
          close: () => {
            open -= 1;
            return Promise.resolve();
          },
        });
      },
    }),
  );
  context.provide(
    "skills",
    standIn({
      register: (skill: SkillRegistration) => {
        if (skills.has(skill.name)) return () => undefined;
        skills.set(skill.name, skill);
        return () => skills.delete(skill.name);
      },
    }),
  );
  context.provide(
    "tools",
    standIn({
      register: (definition: ToolDefinition) => {
        tools.set(definition.name, definition);
        return () => tools.delete(definition.name);
      },
    }),
  );
  context.provide(
    "systemPrompt",
    standIn({
      section: (section: PromptSection) => {
        sections.set(section.name, section);
        return () => sections.delete(section.name);
      },
    }),
  );
  context.provide("agents", standIn({ turnBoundaryOf: () => ({ lastTurn: 4 }) }));
  context.provide(
    "connection",
    standIn({
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          routes.set(route.path, route);
          return () => {
            routes.delete(route.path);
            return Promise.resolve();
          };
        },
      },
    }),
  );
  await context.plugin(CsPreset, { promptSectionOrder: 4800 }).await();
  const fetch = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const route = defined(routes.get(path.split("?")[0] ?? path), path);
    const response = await route.fetch(
      new Request(`http://localhost${path}`, {
        method: init.method ?? "GET",
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
    );
    return {
      status: response.status,
      body: standIn<Record<string, unknown>>(await response.json()),
    };
  };
  const call = async (name: string, args: unknown) =>
    standIn<Record<string, unknown>>(
      await defined(tools.get(name)).execute(
        args,
        standIn<ToolRunContext>({
          callId: "c1",
          signal: new AbortController().signal,
          // A top-level agent: its session header has no delegation depth.
          agent: { id: "s1", session: { id: "s1", header: {} }, options: {} },
        }),
      ),
    );
  return { context, tables, skills, tools, sections, routes, fetch, call, isOpen: () => open > 0 };
}

describe("csPreset", () => {
  it("opens its domain under a name dsh accepts", () => {
    expect(presetDomain).toMatchObject({
      name: PRESET_DOMAIN_NAME,
      version: 1,
      layout: "per-record",
    });
    expect(PRESET_DOMAIN_NAME).toBe(PRESET_DOMAIN);
    // A name with a hyphen breaks the storage unit name rule, and the module would not load.
    expect(() => defineDomain({ name: "cs-presets", version: 1, tables: {} })).toThrow();
  });

  it("wires the tools, skills, section and routes, and removes them when it stops", async () => {
    const fixture = await start();
    expect(fixture.isOpen()).toBe(true);
    expect([...fixture.tools.keys()].toSorted()).toEqual([
      PRESET_TOOLS.create,
      PRESET_TOOLS.update,
    ]);
    expect([...fixture.routes.keys()].toSorted()).toEqual(Object.values(PRESET_ROUTES).toSorted());
    expect(fixture.sections.get("cs:presets")).toMatchObject({ order: 4800, interpolate: false });
    const templates = await fixture.fetch(PRESET_ROUTES.templates, { method: "POST" });
    expect(templates.status).toBe(200);
    const answer = standIn<{ presets: Preset[]; created: string[]; skipped: string[] }>(
      templates.body,
    );
    const created = answer.presets;
    expect(created).toHaveLength(5);
    expect(answer.created).toHaveLength(5);
    expect(answer.skipped).toEqual([]);
    expect(fixture.skills.size).toBe(5);
    const text = defined(fixture.sections.get("cs:presets")).text;
    const rendered = typeof text === "string" ? text : text(standIn({}));
    expect(rendered).toContain(`## 사용자 메모 (preset-${defined(created[0]).id}`);
    await fixture.context.fiber.dispose();
    expect(fixture.isOpen()).toBe(false);
    expect(
      fixture.tools.size + fixture.skills.size + fixture.sections.size + fixture.routes.size,
    ).toBe(0);
  });

  it("takes the context tags in route bodies and refuses unknown values", async () => {
    const fixture = await start();
    const made = await fixture.fetch(PRESET_ROUTES.one, {
      method: "POST",
      body: { name: "T", content: "c", families: ["sdxl"], roles: ["writer"] },
    });
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ families: ["sdxl"], roles: ["writer"] });
    const id = String(made.body["id"]);
    const cleared = await fixture.fetch(PRESET_ROUTES.update, {
      method: "POST",
      body: { id, roles: [], kinds: ["shot"] },
    });
    expect(cleared.body).toMatchObject({ families: ["sdxl"], kinds: ["shot"] });
    expect(cleared.body).not.toHaveProperty("roles");
    const refused = await fixture.fetch(PRESET_ROUTES.update, {
      method: "POST",
      body: { id, families: ["nope"] },
    });
    expect(refused.status).toBe(400);
    expect(String(refused.body["message"])).toContain("Unknown model family");
    const again = await fixture.fetch(PRESET_ROUTES.templates, { method: "POST" });
    await fixture.fetch(PRESET_ROUTES.templates, { method: "POST" });
    const second = await fixture.fetch(PRESET_ROUTES.templates, { method: "POST" });
    expect(again.body["created"]).toHaveLength(5);
    expect(second.body).toMatchObject({ presets: [], created: [], skipped: expect.any(Array) });
  });

  it("applies an automatic change of a note in the caller's turn and re-registers its skill", async () => {
    const fixture = await start();
    await fixture.fetch(PRESET_ROUTES.templates, { method: "POST" });
    const notes = defined(
      [...fixture.tables.presets.records.values()].find((preset) => preset.name === "작업 메모"),
    );
    await fixture.fetch(PRESET_ROUTES.update, {
      method: "POST",
      body: { id: notes.id, auto_improve: true },
    });
    const value = await fixture.call(PRESET_TOOLS.update, {
      preset: "작업 메모",
      edits: [{ old_text: "여기에 적는다.", new_text: "여기에 적는다.\n\n- 시드는 고정한다." }],
      note: "learned",
    });
    expect(value).toMatchObject({ status: "applied", auto_left: 2 });
    const proposal = defined(fixture.tables.proposals.records.get(String(value["proposal"])));
    expect(proposal).toMatchObject({ status: "auto", session: "s1", turn: "4" });
    expect(fixture.skills.get(`preset-${notes.id}`)?.content).toContain("시드는 고정한다");
  });

  it("answers the routes with the contract's bodies and statuses", async () => {
    const fixture = await start();
    const created = await fixture.fetch(PRESET_ROUTES.one, {
      method: "POST",
      body: { name: "Rules", content: "- one\n" },
    });
    expect(created.status).toBe(200);
    const id = String(created.body["id"]);
    expect((await fixture.fetch(`${PRESET_ROUTES.one}?id=${id}`)).body).toMatchObject({
      content: "- one\n",
    });
    const list = await fixture.fetch(PRESET_ROUTES.list);
    expect(list.body).toMatchObject({ presets: [expect.objectContaining({ id, chars: 6 })] });
    expect(standIn<{ family_choices: unknown[] }>(list.body).family_choices).toContainEqual({
      id: "sdxl",
      name: expect.any(String),
    });
    expect(JSON.stringify(list.body)).not.toContain("- one");
    expect((await fixture.fetch(`${PRESET_ROUTES.one}?id=missing`)).status).toBe(404);
    const invalid = await fixture.fetch(PRESET_ROUTES.one, { method: "POST", body: { name: "x" } });
    expect(invalid.status).toBe(400);
    expect(invalid.body["code"]).toBe("invalid_params");
    // The receipts of accepted proposals are the store's own: no body may carry them.
    for (const [path, body] of [
      [PRESET_ROUTES.one, { name: "Other", content: "c", applied: ["p"] }],
      [PRESET_ROUTES.update, { id, applied: ["p"] }],
    ] as const) {
      const refused = await fixture.fetch(path, { method: "POST", body });
      expect(refused).toMatchObject({ status: 400, body: { code: "invalid_params" } });
    }
    expect(defined(fixture.tables.presets.records.get(id)).applied).toBeUndefined();
    expect(fixture.tables.presets.records.size).toBe(1);
    expect(
      (
        await fixture.fetch(PRESET_ROUTES.one, {
          method: "POST",
          body: { name: "rules", content: "c" },
        })
      ).status,
    ).toBe(409);
    await fixture.fetch(PRESET_ROUTES.update, { method: "POST", body: { id, content: "- two\n" } });
    const versions = await fixture.fetch(`${PRESET_ROUTES.versions}?id=${id}`);
    expect(versions.body).toEqual([expect.objectContaining({ seq: 1, source: "user", chars: 6 })]);
    expect((await fixture.fetch(`${PRESET_ROUTES.versions}?id=${id}&seq=1`)).body).toMatchObject({
      content: "- one\n",
    });
    const proposal = await fixture.call(PRESET_TOOLS.update, {
      preset: id,
      content: "- three\n",
      note: "n",
    });
    const pending = await fixture.fetch(`${PRESET_ROUTES.proposals}?status=pending`);
    expect(pending.body).toEqual([expect.objectContaining({ id: proposal["proposal"] })]);
    const decided = await fixture.fetch(PRESET_ROUTES.decide, {
      method: "POST",
      body: { id: proposal["proposal"], decision: "accept" },
    });
    expect(decided.body).toMatchObject({
      proposal: { status: "accepted" },
      preset: { id, chars: 8 },
    });
    const restored = await fixture.fetch(PRESET_ROUTES.restore, {
      method: "POST",
      body: { id, seq: 1 },
    });
    expect(restored.body).toMatchObject({ content: "- one\n" });
    expect((await fixture.fetch(`${PRESET_ROUTES.proposals}?status=nope`)).status).toBe(400);
    const deleted = await fixture.fetch(PRESET_ROUTES.delete, { method: "POST", body: { id } });
    expect(deleted.body).toEqual({ deleted: id });
    expect(
      (
        await fixture.fetch(PRESET_ROUTES.decide, {
          method: "POST",
          body: { id: "nope", decision: "accept" },
        })
      ).status,
    ).toBe(404);
  });
});
