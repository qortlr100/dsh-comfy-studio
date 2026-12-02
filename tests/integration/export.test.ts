// Export, backup and storage (@cs/export, @cs/storage, stage 2-8, docs/archive/PLAN_2-8.md) on a
// real dsh: a page that logged in downloads the project as files a person can read, the same for
// chosen assets only, and the project's own folder as it is; the storage routes answer that no
// bucket is configured; and a request without the login cookie reaches nothing.

import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import type { FakeScript } from "../harness/llm.ts";
import { createProject, removeTempFiles, solidPng, withChat } from "./chat-rig.ts";
import type { ListedProject } from "./chat-rig.ts";

afterEach(removeTempFiles);

const PNG = solidPng(8, 8, [200, 40, 40]);
const DOCUMENT = "# 계획\n\n첫 줄\n";

const script: FakeScript = () => ({ text: "plain reply" });

interface Download {
  status: number;
  type: string | null;
  disposition: string | null;
  sniff: string | null;
  cache: string | null;
  base64: string;
}

interface Answer<T> {
  status: number;
  body: T;
}

/** Fetch a download from the page, where `fetch` carries the login cookie. */
function download(page: Page, path: string, post?: unknown): Promise<Download> {
  const init =
    post === undefined
      ? `{ cache: "no-store" }`
      : `{ method: "POST", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify(post))} }`;
  return page.evaluate<Download>(
    `fetch(${JSON.stringify(path)}, ${init}).then(async (response) => {
      const bytes = new Uint8Array(await response.arrayBuffer());
      let binary = "";
      for (let at = 0; at < bytes.length; at += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      }
      return {
        status: response.status,
        type: response.headers.get("content-type"),
        disposition: response.headers.get("content-disposition"),
        sniff: response.headers.get("x-content-type-options"),
        cache: response.headers.get("cache-control"),
        base64: btoa(binary),
      };
    })`,
  );
}

function getJson<T>(page: Page, path: string): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
}

function postJson<T>(page: Page, path: string, body: unknown): Promise<Answer<T>> {
  return page.evaluate<Answer<T>>(
    `fetch(${JSON.stringify(path)}, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: ${JSON.stringify(JSON.stringify(body))},
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
}

/**
 * Read a small archive by its central directory: stored entries only, no ZIP64. It is a reader of
 * its own, so the test does not trust the writer's idea of the format.
 * @param bytes - the archive.
 * @returns the entries in archive order.
 */
function readZip(bytes: Buffer): Array<{ name: string; data: Buffer }> {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("The download is not a ZIP archive.");
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const entries: Array<{ name: string; data: Buffer }> = [];
  for (let index = 0; index < count; index += 1) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new Error("A central record is missing.");
    if (bytes.readUInt16LE(at + 10) !== 0) throw new Error("An entry is compressed.");
    const size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const dataAt = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    entries.push({ name, data: bytes.subarray(dataAt, dataAt + size) });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** @returns the archive of a download that succeeded. */
function archiveOf(
  answer: Download,
  kind: "export" | "backup",
): Array<{ name: string; data: Buffer }> {
  expect(answer.status).toBe(200);
  expect(answer.type).toBe("application/zip");
  expect(answer.disposition).toMatch(new RegExp(`^attachment; filename=".*-${kind}-\\d{8}\\.zip"`));
  expect(answer.sniff).toBe("nosniff");
  expect(answer.cache).toBe("no-store");
  return readZip(Buffer.from(answer.base64, "base64"));
}

/** @returns the text of an entry. */
function textOf(entries: Array<{ name: string; data: Buffer }>, name: string): string {
  const found = entries.find((entry) => entry.name === name);
  if (found === undefined) throw new Error(`The archive has no ${name}.`);
  return found.data.toString("utf8");
}

async function fill(page: Page, project: ListedProject): Promise<string> {
  const query = `project=${project.id}&name=hero.png&mime=${encodeURIComponent("image/png")}`;
  const upload = await page.evaluate<Answer<{ asset: string }>>(
    `fetch(${JSON.stringify(`/api/cs/asset/upload?${query}`)}, {
      method: "POST",
      body: Uint8Array.from(atob(${JSON.stringify(PNG.toString("base64"))}), (c) => c.charCodeAt(0)),
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
  expect(upload.status).toBe(200);
  const made = await postJson<{ status: string }>(page, "/api/cs/operation", {
    project: project.id,
    operation: "doc.create",
    params: { name: "계획", content: DOCUMENT },
    surface: "view",
  });
  expect(made).toMatchObject({ status: 200, body: { status: "done" } });
  return upload.body.asset;
}

test("a page downloads the project as readable files, chosen assets only, and the folder as it is", async () => {
  await withChat(script, async ({ dsh, session, page }) => {
    const project = await createProject(page);
    const asset = await fill(page, project);

    // The export: what each component contributes, and the manifest last.
    const exported = archiveOf(
      await download(page, `/api/cs/export?project=${project.id}`),
      "export",
    );
    const names = exported.map((entry) => entry.name);
    expect(names).toContain("assets/hero.png");
    expect(names).toContain("documents/계획.md");
    expect(names.at(-1)).toBe("manifest.json");
    expect(exported.find((entry) => entry.name === "assets/hero.png")?.data.equals(PNG)).toBe(true);
    expect(textOf(exported, "documents/계획.md")).toBe(DOCUMENT);
    const manifest: {
      format: string;
      project: { id: string };
      parts: Record<string, { component: string; files: number; error?: string }>;
      missing: unknown[];
    } = JSON.parse(textOf(exported, "manifest.json"));
    expect(manifest.format).toBe("comfy-studio-export");
    expect(manifest.project.id).toBe(project.id);
    expect(manifest.missing).toEqual([]);
    // Every component that owns things a person keeps has its folder, also when it is empty.
    expect(Object.keys(manifest.parts).toSorted()).toEqual([
      "assets",
      "characters",
      "documents",
      "locations",
      "styles",
      "timelines",
      "workflows",
    ]);
    expect(manifest.parts["assets"]).toMatchObject({ component: "asset", files: 1 });
    expect(manifest.parts["documents"]).toMatchObject({ component: "doc", files: 1 });
    expect(Object.values(manifest.parts).some((part) => part.error !== undefined)).toBe(false);

    // Chosen assets only: nothing of the other components.
    const chosen = archiveOf(
      await download(page, "/api/cs/export", { project: project.id, assets: [asset] }),
      "export",
    );
    expect(chosen.map((entry) => entry.name)).toEqual(["assets/hero.png", "manifest.json"]);
    const refused = await postJson<{ code: string }>(page, "/api/cs/export", {
      project: project.id,
      assets: ["not-an-asset"],
    });
    expect(refused).toMatchObject({ status: 400, body: { code: "invalid_params" } });

    // The backup: the project's own folder, whole lines of the logs, the object under its ID.
    const backup = archiveOf(
      await download(page, `/api/cs/backup?project=${project.id}`),
      "backup",
    );
    const backupNames = backup.map((entry) => entry.name);
    expect(backupNames[0]).toBe("backup.json");
    expect(backupNames).toContain(".comfy-studio/records.jsonl");
    expect(backupNames).toContain(".comfy-studio/assets/index.jsonl");
    expect(backupNames).toContain(`.comfy-studio/assets/objects/${asset}`);
    expect(backupNames.some((name) => name.includes("/thumbs/"))).toBe(false);
    expect(backup.find((entry) => entry.name.endsWith(`/objects/${asset}`))?.data.equals(PNG)).toBe(
      true,
    );
    const records = textOf(backup, ".comfy-studio/records.jsonl");
    expect(records.endsWith("\n")).toBe(true);
    const operations = records
      .trimEnd()
      .split("\n")
      .map((line) => {
        const record: { operation?: string } = JSON.parse(line);
        return record.operation;
      });
    expect(operations).toContain("asset.import");
    expect(operations).toContain("doc.create");
    expect(JSON.parse(textOf(backup, "backup.json"))).toMatchObject({
      format: "comfy-studio-backup",
      project: { id: project.id },
    });

    // An unknown project is refused before a download starts.
    expect((await getJson(page, "/api/cs/export?project=nope")).status).toBe(404);
    expect((await getJson(page, "/api/cs/backup?project=nope")).status).toBe(404);

    // Storage without a bucket: the routes say so and start nothing.
    const storage = await getJson<{ configured: boolean; target: unknown; jobs: unknown[] }>(
      page,
      "/api/cs/storage",
    );
    expect(storage).toEqual({ status: 200, body: { configured: false, target: null, jobs: [] } });
    expect((await postJson(page, "/api/cs/storage/mirror", { project: project.id })).status).toBe(
      409,
    );
    expect((await postJson(page, "/api/cs/storage/check", {})).status).toBe(409);

    // Without the login cookie nothing answers.
    const origin = new URL(dsh.url).origin;
    for (const path of [
      `/api/cs/export?project=${project.id}`,
      `/api/cs/backup?project=${project.id}`,
      "/api/cs/storage",
    ]) {
      expect((await fetch(`${origin}${path}`)).status, path).toBe(401);
    }
    const anonymous = await fetch(`${origin}/api/cs/storage/mirror`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: project.id }),
    });
    expect(anonymous.status).toBe(401);

    // The page's only complaints are the refusals this test asked for, in order: the selection
    // that names no asset, the two unknown projects, and the two storage calls without a bucket.
    expect(session.issues).toEqual(
      [400, 404, 404, 409, 409].map((status): unknown =>
        expect.stringContaining(`status of ${String(status)}`),
      ),
    );
  });
});
