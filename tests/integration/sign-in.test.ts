// Sign-in from the settings screen (@cs/sign-in and the second section of @cs/ui-settings, stage
// 3-7, docs/archive/PLAN_3-7.md) on a real dsh. A fixture plugin registers made-up authorization flows
// (fixtures/sign-in-flow.ts) and CS_SIGN_IN_FLOWS names one of them; no real account and no
// network. The screen starts an attempt, answers its choice, shows the page link and the code,
// sends a typed text and a secret, survives a reload, cancels and signs out. What the user typed
// is in no answer of the routes and nowhere in the page; a flow that is registered but not
// configured is refused; without the variable there is no section.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "playwright-core";
import { afterEach, expect, test } from "vitest";
import { SIGN_IN_ROUTES } from "../../packages/sign-in/src/types.ts";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import { STEP_TIMEOUT_MS, patchFile, removeTempFiles, tempDir } from "./chat-rig.ts";
import {
  ALPHA_KEY,
  ALPHA_LABEL,
  DEVICE_CODE,
  DEVICE_URL,
  HIDDEN_KEY,
  LEAKY_TOKEN,
  METHOD_KEY,
  METHOD_WEB,
  OPTION_DEVICE,
  OPTION_PAGE,
  PAGE_URL,
  WRONG_CODE,
} from "./fixtures/sign-in-flow.ts";

afterEach(removeTempFiles);

const FIXTURE_PATH = fileURLToPath(new URL("./fixtures/sign-in-flow.ts", import.meta.url));
const NAV_LABEL = "모델 로그인";
const GOOD_CODE = "cs-test-good-code-13579";
const SECRET = "cs-test-sign-in-secret-0246813579";

interface Answer {
  status: number;
  text: string;
}

/** One call of a route through the signed-in page; the answer's text is kept in `answers`. */
async function call(
  page: Page,
  answers: string[],
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<Answer> {
  const init =
    method === "GET"
      ? `{ cache: "no-store" }`
      : `{ method: "POST", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify(body))} }`;
  const answer = await page.evaluate<Answer>(
    `fetch(${JSON.stringify(path)}, ${init}).then(async (response) => ({ status: response.status, text: await response.text() }))`,
  );
  answers.push(answer.text);
  return answer;
}

/** Open dsh's settings the way a user does. @returns the settings dialog. */
async function openSettings(page: Page): Promise<Locator> {
  await page.locator('button[aria-label="Account menu"]').click({ timeout: STEP_TIMEOUT_MS });
  await page.getByRole("menuitem", { name: "Settings" }).click({ timeout: STEP_TIMEOUT_MS });
  const panel = page.locator('[role="dialog"][data-shortcut-modal="settings"]');
  await panel.waitFor({ timeout: STEP_TIMEOUT_MS });
  return panel;
}

/** Open the settings and select the sign-in section. @returns the section's root. */
async function openSection(page: Page): Promise<Locator> {
  const panel = await openSettings(page);
  const nav = panel.locator("nav button", { hasText: NAV_LABEL });
  await nav.click({ timeout: STEP_TIMEOUT_MS });
  expect(await nav.getAttribute("aria-current")).toBe("true");
  const section = panel.locator("[data-cs-sign-in-section]");
  await section.waitFor({ timeout: STEP_TIMEOUT_MS });
  return section;
}

/** Wait until the flow's row says this state. */
async function expectState(row: Locator, state: "signed-in" | "signed-out" | "running") {
  await expect
    .poll(() => row.getAttribute("data-cs-sign-in-state"), { timeout: STEP_TIMEOUT_MS })
    .toBe(state);
}

/** Wait until the row's attempt panel says this status. */
async function expectAttempt(row: Locator, status: string): Promise<Locator> {
  const panel = row.locator(`[data-cs-sign-in-attempt="${status}"]`);
  await panel.waitFor({ timeout: STEP_TIMEOUT_MS });
  return panel;
}

/** The path of each failed request the page logged, or the whole issue when it is another. */
function failedRequests(issues: readonly string[]): string[] {
  return issues.map(
    (issue) =>
      /^console\.error: Failed to load resource.*\((\/api\/[^)]+)\)$/.exec(issue)?.[1] ?? issue,
  );
}

test("the section signs in through a flow's choice, notice and prompts, and signs out", async () => {
  const approveFile = join(tempDir("sign-in"), "approved");
  const patch = patchFile([
    { insert: [{ id: "cs-test-sign-in-flow", name: FIXTURE_PATH, config: { approveFile } }] },
  ]);
  const answers: string[] = [];
  const dsh = await launchDsh({
    patches: [patch],
    // One configured and registered, one configured but registered by nobody, one malformed.
    env: { CS_SIGN_IN_FLOWS: `${ALPHA_KEY}, cs-test-flow/nobody, Not A Key` },
  });
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      let section = await openSection(page);
      let row = section.locator(`[data-cs-sign-in-flow="${ALPHA_KEY}"]`);

      // Only the configured flow that is registered is offered, signed out, with both methods.
      await row.waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await section.locator("[data-cs-sign-in-flow]").count()).toBe(1);
      expect(await row.innerText()).toContain(ALPHA_LABEL);
      await expectState(row, "signed-out");
      expect(await row.locator("[data-cs-sign-in-begin]").count()).toBe(2);
      expect(await row.locator("[data-cs-sign-in-out]").count()).toBe(0);

      // Page login with a code the flow refuses: the attempt fails, and the sentence shows
      // neither what was typed nor the token-shaped text of the flow's failure.
      await row.locator(`[data-cs-sign-in-begin="${METHOD_WEB}"]`).click();
      await expectState(row, "running");
      await row.locator('[data-cs-sign-in-prompt="select"]').waitFor({ timeout: STEP_TIMEOUT_MS });
      await row.locator(`[data-cs-sign-in-option="${OPTION_PAGE}"]`).click();
      const text = row.locator('[data-cs-sign-in-prompt="text"]');
      await text.waitFor({ timeout: STEP_TIMEOUT_MS });
      const link = row.locator("[data-cs-sign-in-link]");
      expect(await link.getAttribute("href")).toBe(PAGE_URL);
      expect(await link.getAttribute("target")).toBe("_blank");
      expect(await link.getAttribute("rel")).toContain("noopener");
      expect(await row.locator("[data-cs-sign-in-notice]").innerText()).toContain("Open the page");
      expect(await row.locator("[data-cs-sign-in-code]").count()).toBe(0);
      await text.locator("[data-cs-sign-in-input]").fill(WRONG_CODE);
      await text.locator("[data-cs-sign-in-send]").click();
      await expectAttempt(row, "failed");
      const failure = await row.locator("[data-cs-sign-in-error]").innerText();
      expect(failure).toContain("exchange was refused");
      expect(failure).not.toContain(WRONG_CODE);
      expect(failure).not.toContain(LEAKY_TOKEN);
      await expectState(row, "signed-out");

      // Again, and this time the page is reloaded while the flow waits for the choice: the
      // attempt lives in the host, so the section shows the same question again.
      await row.locator(`[data-cs-sign-in-begin="${METHOD_WEB}"]`).click();
      await row.locator('[data-cs-sign-in-prompt="select"]').waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(session.issues).toEqual([]);
      await page.reload({ waitUntil: "networkidle" });
      // This home has no model, so dsh's "Get started" dialog is back after the reload.
      await page
        .locator('[role="dialog"]')
        .filter({ hasText: "Get started" })
        .getByRole("button", { name: "Close" })
        .click({ timeout: STEP_TIMEOUT_MS });
      section = await openSection(page);
      row = section.locator(`[data-cs-sign-in-flow="${ALPHA_KEY}"]`);
      await expectState(row, "running");
      await row.locator('[data-cs-sign-in-prompt="select"]').waitFor({ timeout: STEP_TIMEOUT_MS });

      // A second begin while one runs is refused by the host.
      const second = await call(page, answers, "POST", SIGN_IN_ROUTES.begin, { key: ALPHA_KEY });
      expect(second.status).toBe(409);
      expect(JSON.parse(second.text)).toMatchObject({ code: "already_running" });

      // Device code: the code and the page are shown, there is nothing to type, and the attempt
      // ends by itself once the grant is approved elsewhere.
      await row.locator(`[data-cs-sign-in-option="${OPTION_DEVICE}"]`).click();
      const code = row.locator("[data-cs-sign-in-code]");
      await code.waitFor({ timeout: STEP_TIMEOUT_MS });
      expect(await code.innerText()).toBe(DEVICE_CODE);
      expect(await row.locator("[data-cs-sign-in-link]").getAttribute("href")).toBe(DEVICE_URL);
      expect(await row.locator("[data-cs-sign-in-prompt]").count()).toBe(0);
      writeFileSync(approveFile, "");
      await expectState(row, "signed-in");
      await expectAttempt(row, "authorized");

      // Signed in: sign out after a confirmation. The result line of the sign-in goes with it.
      await row.locator("[data-cs-sign-in-out]").click();
      await page.locator("[data-cs-sign-in-out-confirm]").click({ timeout: STEP_TIMEOUT_MS });
      await expectState(row, "signed-out");
      await expect
        .poll(() => row.locator("[data-cs-sign-in-attempt]").count(), { timeout: STEP_TIMEOUT_MS })
        .toBe(0);

      // Cancel an attempt that waits on a typed text.
      await row.locator(`[data-cs-sign-in-begin="${METHOD_WEB}"]`).click();
      await row.locator(`[data-cs-sign-in-option="${OPTION_PAGE}"]`).click({
        timeout: STEP_TIMEOUT_MS,
      });
      await row.locator('[data-cs-sign-in-prompt="text"]').waitFor({ timeout: STEP_TIMEOUT_MS });
      await row.locator("[data-cs-sign-in-cancel]").click();
      await expectAttempt(row, "cancelled");
      await expectState(row, "signed-out");

      // Page login with a good code.
      await row.locator(`[data-cs-sign-in-begin="${METHOD_WEB}"]`).click();
      await row.locator(`[data-cs-sign-in-option="${OPTION_PAGE}"]`).click({
        timeout: STEP_TIMEOUT_MS,
      });
      const paste = row.locator('[data-cs-sign-in-prompt="text"]');
      await paste.waitFor({ timeout: STEP_TIMEOUT_MS });
      await paste.locator("[data-cs-sign-in-input]").fill(GOOD_CODE);
      expect(await page.evaluate<string>("document.documentElement.outerHTML")).not.toContain(
        GOOD_CODE,
      );
      await paste.locator("[data-cs-sign-in-send]").click();
      await expectState(row, "signed-in");
      await row.locator("[data-cs-sign-in-out]").click();
      await page.locator("[data-cs-sign-in-out-confirm]").click({ timeout: STEP_TIMEOUT_MS });
      await expectState(row, "signed-out");

      // The other method asks for a secret: the input hides it, and it signs in.
      await row.locator(`[data-cs-sign-in-begin="${METHOD_KEY}"]`).click();
      const secret = row.locator('[data-cs-sign-in-prompt="secret"]');
      await secret.waitFor({ timeout: STEP_TIMEOUT_MS });
      const secretInput = secret.locator("[data-cs-sign-in-input]");
      expect(await secretInput.getAttribute("type")).toBe("password");
      await secretInput.fill(SECRET);
      // While it is typed it is in the input's value only, not in the markup.
      expect(await page.evaluate<string>("document.documentElement.outerHTML")).not.toContain(
        SECRET,
      );
      await secret.locator("[data-cs-sign-in-send]").click();
      await expectState(row, "signed-in");

      // What was typed is nowhere in the page and in no answer of the routes.
      const flows = await call(page, answers, "GET", SIGN_IN_ROUTES.flows);
      expect(flows.status).toBe(200);
      expect(JSON.parse(flows.text)).toMatchObject({
        flows: [{ key: ALPHA_KEY, label: ALPHA_LABEL, signedIn: true }],
      });
      const html = await page.evaluate<string>("document.documentElement.outerHTML");
      for (const typed of [SECRET, GOOD_CODE, WRONG_CODE]) {
        expect(html).not.toContain(typed);
        for (const answer of answers) expect(answer).not.toContain(typed);
      }
      // The only thing the console saw is the refused second begin above.
      expect(failedRequests(session.issues)).toEqual([SIGN_IN_ROUTES.begin]);

      // A flow that is registered but not configured is refused on every route that takes a key.
      const hidden = await call(page, answers, "POST", SIGN_IN_ROUTES.begin, { key: HIDDEN_KEY });
      expect(hidden.status).toBe(404);
      expect(JSON.parse(hidden.text)).toMatchObject({ code: "unknown_flow" });
      const hiddenOut = await call(page, answers, "POST", SIGN_IN_ROUTES.signOut, {
        key: HIDDEN_KEY,
      });
      expect(hiddenOut.status).toBe(404);
      expect(failedRequests(session.issues)).toEqual([
        SIGN_IN_ROUTES.begin,
        SIGN_IN_ROUTES.begin,
        SIGN_IN_ROUTES.signOut,
      ]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});

test("without CS_SIGN_IN_FLOWS no flow is offered and the settings have no sign-in section", async () => {
  const dsh = await launchDsh();
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const answer = await call(page, [], "GET", SIGN_IN_ROUTES.flows);
      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.text)).toEqual({ flows: [] });
      const panel = await openSettings(page);
      // Our other section is there; the sign-in one is not.
      await panel.locator("nav button", { hasText: "ComfyUI 서버" }).waitFor({
        timeout: STEP_TIMEOUT_MS,
      });
      expect(await panel.locator("nav button", { hasText: NAV_LABEL }).count()).toBe(0);
      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
