// Groundwork for the settings screen (3-5): a plugin of ours can write, describe, resolve and
// delete a secret in dsh's credential store. The fixture (fixtures/credential-probe.ts) exposes
// the store's calls as test-only routes; the secret never comes back, only its digest.

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { patchFile, removeTempFiles } from "./chat-rig.ts";
import { PROBE_ROUTES } from "./fixtures/credential-probe.ts";

afterEach(removeTempFiles);

const PROBE_PATH = fileURLToPath(new URL("./fixtures/credential-probe.ts", import.meta.url));
const SECRET = "cs-test-secret-0123456789";
const NAME = "CS_PROBE_SERVER_KEY";

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

function call(page: Page, method: "GET" | "POST", path: string, body?: string): Promise<Answer> {
  return page.evaluate<Answer>(
    `fetch(${JSON.stringify(path)}, {
      method: ${JSON.stringify(method)},
      cache: "no-store",
      body: ${JSON.stringify(method === "POST" ? (body ?? "") : null)},
    }).then(async (response) => ({ status: response.status, body: await response.json() }))`,
  );
}

/** Every file under `dir` that holds `needle`. */
function filesHolding(dir: string, needle: string): string[] {
  const found: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) walk(path);
      else if (stat.size < 20_000_000 && readFileSync(path).includes(needle)) found.push(path);
    }
  };
  walk(dir);
  return found;
}

test("a plugin sets, describes, resolves and unsets a secret in the credential store", async () => {
  const patch = patchFile([{ insert: [{ id: "cs-test-credential-probe", name: PROBE_PATH }] }]);
  const dsh = await launchDsh({ patches: [patch] });
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const q = `?name=${NAME}`;
      const digest = createHash("sha256").update(SECRET).digest("hex");

      // Before: nothing is configured, and resolve answers undefined without throwing.
      const before = await call(page, "GET", PROBE_ROUTES.describe + q);
      expect(before.status).toBe(200);
      expect(before.body["configured"]).toBe(false);
      expect(before.body["writable"]).toBe(true);
      expect((await call(page, "GET", PROBE_ROUTES.resolve + q)).body).toEqual({ found: false });

      // Set: described as configured (never with the whole value), resolved to the same bytes.
      expect((await call(page, "POST", PROBE_ROUTES.set + q, SECRET)).status).toBe(200);
      const after = await call(page, "GET", PROBE_ROUTES.describe + q);
      expect(after.body["configured"]).toBe(true);
      expect(after.body["source"]).toBe("file");
      expect(JSON.stringify(after.body)).not.toContain(SECRET);
      const resolved = await call(page, "GET", PROBE_ROUTES.resolve + q);
      expect(resolved.body).toEqual({
        found: true,
        source: "file",
        length: SECRET.length,
        sha256: digest,
      });

      // The value sits in the credential file of the test home, and nowhere else under it.
      const root = dirname(dsh.home.dshHome);
      expect(filesHolding(root, SECRET)).toEqual([join(dsh.home.dshHome, ".credentials.yaml")]);

      // An empty value is refused, and the stored one stays.
      const empty = await call(page, "POST", PROBE_ROUTES.set + q, "");
      expect(empty.status).toBe(500);
      expect((await call(page, "GET", PROBE_ROUTES.resolve + q)).body["sha256"]).toBe(digest);

      // Unset: not configured again, gone from the file, and a second unset is a no-op.
      expect((await call(page, "POST", PROBE_ROUTES.unset + q)).status).toBe(200);
      expect((await call(page, "GET", PROBE_ROUTES.describe + q)).body["configured"]).toBe(false);
      expect((await call(page, "GET", PROBE_ROUTES.resolve + q)).body).toEqual({ found: false });
      expect((await call(page, "POST", PROBE_ROUTES.unset + q)).status).toBe(200);
      expect(filesHolding(root, SECRET)).toEqual([]);

      // The one issue is the browser's note of the refused empty value above.
      expect(session.issues).toEqual([expect.stringContaining("/credential/set")]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
