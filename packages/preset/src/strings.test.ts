import { describe, expect, it } from "vitest";
import { cleanContext } from "./context.ts";
import { PRESET_TEMPLATES } from "./strings.ts";

describe("PRESET_TEMPLATES", () => {
  it("has the two notes and the three drama recipes, with unique names", () => {
    expect(PRESET_TEMPLATES.map((template) => template.name)).toEqual([
      "사용자 메모",
      "작업 메모",
      "캐릭터 시트 레시피",
      "장소·세트 일관성 레시피",
      "연속 샷(I2V) 연출 레시피",
    ]);
    expect(new Set(PRESET_TEMPLATES.map((template) => template.name)).size).toBe(5);
  });

  it("holds recipes of 250 to 450 words that are skills, not inline, with valid tags", () => {
    for (const template of PRESET_TEMPLATES.slice(2)) {
      const words = template.content.split(/\s+/).filter((word) => word !== "").length;
      expect(words, template.name).toBeGreaterThanOrEqual(250);
      expect(words, template.name).toBeLessThanOrEqual(450);
      expect(template.inline).toBe(false);
      expect(() => cleanContext(template)).not.toThrow();
      expect(template.kinds?.length).toBeGreaterThan(0);
    }
  });

  it("names agent tools that exist and no model, provider or server", () => {
    const known = new Set([
      "cs_char_get",
      "cs_char_list",
      "cs_char_add_references",
      "cs_char_update",
      "cs_loc_get",
      "cs_loc_list",
      "cs_loc_create",
      "cs_loc_add_references",
      "cs_style_get",
      "cs_workflow_model_family",
      "cs_workflow_readiness",
      "cs_workflow_list",
      "cs_workflow_get",
      "cs_gen_targets",
      "cs_gen_run",
      "cs_gen_get",
      "cs_proj_wait",
      "cs_media_view",
      "cs_media_inspect",
      "cs_review_submit",
      "cs_asset_grab_still",
    ]);
    for (const template of PRESET_TEMPLATES) {
      for (const [name] of template.content.matchAll(/cs_[a-z_]+/g))
        expect(known.has(name), `${template.name}: ${name}`).toBe(true);
      expect(template.content).not.toMatch(/https?:|\.safetensors|\.ckpt/i);
    }
  });
});
