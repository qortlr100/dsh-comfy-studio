// The form parts of @cs/ui-kit (Field, TextArea, NumberField, Slider, TagInput) in the showcase
// of a real dsh: each part is operated with the keyboard and its printed value is checked, in
// light and dark, and the page raises no console error.
// Spec: docs/archive/PLAN_3-1.md "시험".

import type { Locator } from "playwright-core";
import { expect, test } from "vitest";
import { openPage } from "../harness/browser.ts";
import { launchDsh } from "../harness/dsh.ts";
import {
  KIT_STEP_TIMEOUT_MS,
  SHOWCASE_PATCH,
  kitSection,
  openShowcase,
  setScheme,
} from "./kit-rig.ts";

const POLL = { timeout: KIT_STEP_TIMEOUT_MS };

/** The printed value of a sample, polled until it equals `expected`. */
async function expectValue(root: Locator, name: string, expected: string): Promise<void> {
  const printed = root.locator(`[data-cs-kit-value="${name}"]`);
  await expect.poll(() => printed.textContent(), POLL).toBe(expected);
}

function sample(root: Locator, name: string): Locator {
  return root.locator(`[data-cs-kit-sample="${name}"]`);
}

test("the form parts work with the keyboard in both themes", async () => {
  const dsh = await launchDsh({ patches: [SHOWCASE_PATCH] });
  try {
    const session = await openPage(dsh.url);
    try {
      const { page } = session;
      const root = await openShowcase(page);

      // Field: the label points at the control by id, or wraps it.
      await kitSection(root, "field");
      const linked = await page.evaluate<boolean>(
        `(() => { const s = document.querySelector('[data-cs-kit-sample="field"]');
          const label = s.querySelector('label'); const input = s.querySelector('input');
          return label.htmlFor !== '' && label.htmlFor === input.id; })()`,
      );
      expect(linked).toBe(true);
      await sample(root, "field").locator("label").click();
      await page.keyboard.type("abc");
      await expectValue(root, "field", "abc");
      expect(await sample(root, "field-error").locator('[role="alert"]').count()).toBe(1);
      expect(await sample(root, "field").locator('[role="alert"]').count()).toBe(0);
      // Without htmlFor the label element is the root and its text reaches the control inside.
      await sample(root, "field-wrap").locator("label > span").first().click();
      expect(await page.evaluate<string>(`document.activeElement.tagName`)).toBe("INPUT");

      // TextArea: typing counts, autoGrow grows and then scrolls.
      await kitSection(root, "text-area");
      const area = sample(root, "text-area").locator("textarea");
      await area.fill("hello");
      await expectValue(root, "text-area", "5");
      const grow = sample(root, "text-area-grow").locator("textarea");
      const growSelector = `document.querySelector('[data-cs-kit-sample="text-area-grow"] textarea')`;
      const heightOf = (): Promise<number> => page.evaluate<number>(`${growSelector}.offsetHeight`);
      const small = await heightOf();
      await grow.fill(Array.from({ length: 4 }, (_, i) => `line ${String(i)}`).join("\n"));
      await expect.poll(heightOf, POLL).toBeGreaterThan(small);
      await grow.fill(Array.from({ length: 40 }, (_, i) => `line ${String(i)}`).join("\n"));
      const capped = await page.evaluate<number>(
        `${growSelector}.scrollHeight - ${growSelector}.clientHeight`,
      );
      expect(capped).toBeGreaterThan(0);
      expect(await sample(root, "text-area-disabled").locator("textarea").isDisabled()).toBe(true);
      expect(
        await sample(root, "text-area-mono").locator("textarea").getAttribute("aria-invalid"),
      ).toBe("true");

      // NumberField: typing settles on Enter and blur; arrows step; limits hold.
      await kitSection(root, "number-field");
      const basic = sample(root, "number-field").locator("input");
      await basic.fill("150");
      await basic.press("Enter");
      await expectValue(root, "number-field", "100");
      await basic.press("ArrowUp");
      await expectValue(root, "number-field", "100");
      await basic.fill("7");
      await basic.press("ArrowUp");
      await expectValue(root, "number-field", "8");
      await basic.press("Shift+ArrowUp");
      await expectValue(root, "number-field", "18");
      await basic.fill("-");
      expect(await basic.inputValue()).toBe("-");
      await basic.blur();
      await expectValue(root, "number-field", "18");
      expect(await basic.inputValue()).toBe("18");
      await basic.fill("");
      await basic.blur();
      await expectValue(root, "number-field", "null");
      await sample(root, "number-field").locator("button").first().click();
      await expectValue(root, "number-field", "1");

      const decimal = sample(root, "number-field-decimal").locator("input");
      await decimal.focus();
      await decimal.press("ArrowUp");
      await decimal.press("ArrowUp");
      await expectValue(root, "number-field-decimal", "0.3");
      const whole = sample(root, "number-field-integer").locator("input");
      await whole.fill("2.6");
      await whole.press("Enter");
      await expectValue(root, "number-field-integer", "3");
      expect(await sample(root, "number-field-disabled").locator("input").isDisabled()).toBe(true);

      // Slider: keyboard moves it by step; the filled part follows.
      await kitSection(root, "slider");
      const slider = sample(root, "slider").locator('input[type="range"]');
      await slider.focus();
      await slider.press("ArrowRight");
      await expectValue(root, "slider", "35");
      const fill = (): Promise<string> =>
        page.evaluate<string>(
          `document.querySelector('[data-cs-kit-sample="slider"] input').style.getPropertyValue("--cs-slider-fill")`,
        );
      expect(await fill()).toBe("35%");
      await slider.press("End");
      await expectValue(root, "slider", "100");
      await slider.press("Home");
      await expectValue(root, "slider", "0");
      expect(
        await sample(root, "slider-disabled").locator('input[type="range"]').isDisabled(),
      ).toBe(true);

      // TagInput: a suggestion, Enter, a comma, Backspace, the remove button, and max.
      await kitSection(root, "tag-input");
      const tags = sample(root, "tag-input").locator("input");
      await expectValue(root, "tag-input", "풍경,인물");
      await tags.focus();
      const firstSuggestion = page.locator('[role="menu"] button[role="menuitem"]').first();
      await firstSuggestion.waitFor({ timeout: KIT_STEP_TIMEOUT_MS });
      await firstSuggestion.click();
      await expectValue(root, "tag-input", "풍경,인물,야경");
      await tags.press("Escape");
      await tags.fill("  정물  ");
      await tags.press("Enter");
      await expectValue(root, "tag-input", "풍경,인물,야경,정물");
      await tags.fill("풍경");
      await tags.press("Enter");
      await expectValue(root, "tag-input", "풍경,인물,야경,정물");
      await tags.fill("유화,");
      await expectValue(root, "tag-input", "풍경,인물,야경,정물,유화");
      // Five is the most: a sixth is not added.
      // At the most the input is read-only, but Backspace still removes.
      expect(await tags.getAttribute("readonly")).not.toBeNull();
      await tags.press("Enter");
      await expectValue(root, "tag-input", "풍경,인물,야경,정물,유화");
      await tags.press("Backspace");
      await expectValue(root, "tag-input", "풍경,인물,야경,정물");
      await sample(root, "tag-input").locator('[data-cs-tag-remove="인물"]').click();
      await expectValue(root, "tag-input", "풍경,야경,정물");
      expect(await sample(root, "tag-input-disabled").locator("input").isDisabled()).toBe(true);

      // The same keys after the theme changes.
      await setScheme(page, "dark");
      await kitSection(root, "slider");
      await slider.focus();
      await slider.press("ArrowRight");
      await expectValue(root, "slider", "5");
      await kitSection(root, "number-field");
      await decimal.focus();
      await decimal.press("ArrowDown");
      await expectValue(root, "number-field-decimal", "0.2");
      await kitSection(root, "tag-input");
      await tags.fill("수채화");
      await tags.press("Enter");
      await expectValue(root, "tag-input", "풍경,야경,정물,수채화");

      expect(session.issues).toEqual([]);
    } finally {
      await session.close();
    }
  } finally {
    await dsh.stop();
  }
});
