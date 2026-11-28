/**
 * The `asset` mention kind: the description of a generated and an uploaded asset over built states, and the kind as
 * the real `csAsset` registers it with the project layer.
 */
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { describe, expect, it, onTestFinished } from "vitest";
import CsProject from "@cs/project";
import { defined, tempRoot, userOrigin } from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import CsAsset from "./index.ts";
import { describeAsset } from "./mention.ts";
import { idOf } from "./testing/files.ts";
import { fakeStore, fold, makeRecord, recordId, stateOf, storedAsset } from "./testing/library.ts";
import type { StoredAsset } from "./types.ts";

const generated = idOf("generated");
const uploaded = idOf("uploaded");

/** The records of a small library: a generated image filed in a folder with tags, and an upload. */
function records() {
  return [
    makeRecord({
      id: "r_folder",
      operation: "asset.folder_create",
      time: 1,
      params: { name: "characters" },
    }),
    makeRecord({
      id: "r_gen",
      operation: "gen.image",
      time: 2,
      outputs: [generated],
      intent: "draw the hero",
    }),
    makeRecord({
      id: "r_move",
      operation: "asset.move",
      time: 3,
      params: { folder: "r_folder" },
      assets: [generated],
    }),
    makeRecord({
      id: "r_tag",
      operation: "asset.tag",
      time: 4,
      params: { add: ["hero", "sketch"] },
      assets: [generated],
    }),
  ];
}

/** @returns a state of the library and a store that knows both assets. */
function library() {
  const history = records();
  const slice = fold([
    ...history,
    makeRecord({ id: "r_import", operation: "asset.import", time: 5, outputs: [uploaded] }),
  ]);
  const state = stateOf(slice, history);
  state.components.proj.created_by[generated] = recordId("r_gen");
  const image: StoredAsset = {
    ...storedAsset(generated, "hero.png"),
    width: 1024,
    height: 768,
  };
  const clip: StoredAsset = {
    ...storedAsset(uploaded, "walk.mp4", "video/mp4"),
    duration_sec: 4.26,
  };
  return { state, store: fakeStore([image, clip]) };
}

describe("describeAsset", () => {
  it("describes a generated asset with its facts, folder, tags and the record that made it", () => {
    const { state, store } = library();
    expect(describeAsset(state, generated, store)).toBe(
      [
        `asset ${generated}: "hero.png"`,
        "image, image/png, 1024×768",
        "review: pending; folder: characters; tags: hero, sketch",
        "made by record r_gen (operation gen.image, tool cs_gen_image)",
        "cs_asset_list lists and searches the library's assets.",
      ].join("\n"),
    );
  });

  it("describes an uploaded asset as the user's", () => {
    const { state, store } = library();
    expect(describeAsset(state, uploaded, store)).toBe(
      [
        `asset ${uploaded}: "walk.mp4"`,
        "video, video/mp4, 4.3 s",
        "review: adopted; folder: the project root; tags: none",
        "uploaded by the user (record r_import)",
        "cs_asset_list lists and searches the library's assets.",
      ].join("\n"),
    );
  });

  it("answers null for an ID that is not in the library", () => {
    const { state, store } = library();
    expect(describeAsset(state, idOf("unknown"), store)).toBeNull();
    expect(describeAsset(state, "not-an-asset", store)).toBeNull();
    expect(describeAsset(stateOf(undefined), generated, store)).toBeNull();
  });

  it("keeps a name with quotes and line breaks on its line and never splits a surrogate pair", () => {
    const history = [
      makeRecord({ id: "r_gen", operation: "gen.image", time: 1, outputs: [generated] }),
    ];
    const state = stateOf(fold(history), history);
    const quoted = describeAsset(
      state,
      generated,
      fakeStore([storedAsset(generated, 'say "hi"\nnext line')]),
    );
    expect(quoted?.split("\n")[0]).toBe(`asset ${generated}: "say \\"hi\\"\\nnext line"`);
    // 78 units of text, then emoji: the cut falls inside the first emoji's pair.
    const emoji = describeAsset(
      state,
      generated,
      fakeStore([storedAsset(generated, `${"a".repeat(78)}${"😀".repeat(10)}`)]),
    );
    const first = defined(emoji?.split("\n")[0]);
    expect(first.isWellFormed()).toBe(true);
    expect(first).toBe(`asset ${generated}: "${"a".repeat(78)}…"`);
  });

  it("stays short with a long name and many tags", () => {
    const tags = Array.from({ length: 40 }, (_, index) => `tag-number-${String(index)}`);
    const history = [
      makeRecord({ id: "r_gen", operation: "gen.image", time: 1, outputs: [generated] }),
      makeRecord({
        id: "r_tag",
        operation: "asset.tag",
        time: 2,
        params: { add: tags.slice(0, 20) },
        assets: [generated],
      }),
      makeRecord({
        id: "r_tag2",
        operation: "asset.tag",
        time: 3,
        params: { add: tags.slice(20) },
        assets: [generated],
      }),
    ];
    const state = stateOf(fold(history), history);
    const store = fakeStore([storedAsset(generated, "x".repeat(300))]);
    const text = defined(describeAsset(state, generated, store));
    expect(text.length).toBeLessThan(600);
    expect(text).toContain("…");
    expect(text).toMatch(/\(\+\d+ more\)/);
  });
});

describe("the asset mention kind of csAsset", () => {
  it("is registered with the project layer and answers only for the project's own assets", async () => {
    const context = new Context();
    onTestFinished(async () => {
      await context.fiber.dispose();
    });
    const services = provideChatServices(context);
    await context
      .plugin(CsProject, {
        projectsFolder: join(tempRoot(), "projects"),
        cpuConcurrency: 1,
        gpuConcurrency: 1,
        promptSectionOrder: 4900,
      })
      .await();
    await context.plugin(CsAsset, { publicBaseUrl: "", maxUploadBytes: 1000 }).await();
    const csProject = context.csProject;
    expect(csProject.listMentionKinds()).toContain("asset");
    const mine = await chatProject(csProject, services, "Mine", userOrigin(), "s1");
    const theirs = await chatProject(csProject, services, "Theirs", userOrigin(), "s2");
    const asset = context.csAsset.stage(theirs, new Uint8Array([1, 2, 3]), {
      mime: "image/png",
      name: "theirs.png",
    });
    await csProject.run({
      ...userOrigin({ session: null }),
      project: theirs,
      operation: "asset.import",
      params: {},
      inputs: [{ role: "file", ref: { asset } }],
    });
    const described = await csProject.describeMention(csProject.getState(theirs), "asset", asset);
    expect(described).toContain(`asset ${asset}: "theirs.png"`);
    expect(described).toContain("uploaded by the user");
    expect(await csProject.describeMention(csProject.getState(mine), "asset", asset)).toBeNull();
  });
});
