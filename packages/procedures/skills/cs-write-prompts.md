# Write Prompts for the Workflow's Model

Use this when you write or revise the text fields of a generation (positive prompt, negative prompt, or a video or audio description) before running a workflow.

1. Find the model. Read `cs_workflow_graph` and look at the loader nodes' file names (base model, LoRAs). Judge the family from them: an Illustrious, NoobAI or Pony SDXL model, SD 1.5, SD3, FLUX.1, FLUX.2, Qwen-Image, Z-Image, Wan, LTX, and so on.
2. Match the style to the family:
   - NoobAI (also v-pred): Danbooru tags only, after the quality tags the model expects. Illustrious: Danbooru tags with quality tags; short phrases are allowed.
   - Pony: its score tags first, then tags or plain description.
   - Natural-language families (FLUX, SD3, Qwen-Image, Z-Image, Chroma, Wan, LTX, HunyuanVideo): full descriptive sentences, no tag stuffing.
   - Lumina 2 and NetaYume: sentences, but keep the template's system prefix up to `<Prompt Start>` and write after it.
   - Mixed families (SD 1.5, SDXL, HiDream): either works; follow the user's own style.
3. Negative prompt: only where the family reads it. FLUX.1, FLUX.2 dev and distilled klein, SDXL Turbo, Z-Image Turbo and any build run at CFG 1 ignore it; SD3.5 Turbo and FLUX.2 klein base read it. Where it is ignored, or when unsure, do not set the field: it keeps the template's value. Never clear a template's default negative.
4. Exact wording from the user (a quote, a tag list, a name) goes in unchanged. Add around it; do not rewrite it.
5. Characters: paste the character's prompt tags from `cs_char_get` as they are, and its negative tags only where a negative prompt is read. Write the rest of the scene around them.
6. A LoRA's trigger words go in only when the user, a preset, a project document, or its model card (`web_search`, when you have it) gives them. Never invent one.
7. Keep to what was asked: subject, setting, light, camera or style. Show the final text when it is long or the wording is yours.

Stop and ask when:
- The file names do not tell the family, or two families fit.
- The user's wording clashes with the family (sentences for a tag-only model) and you cannot tell what they want.

Do not:
- Carry habits from one family to another.
- Fill a negative prompt "just in case".
- Change sampler values here. If a value looks outside the family's usual range, tell the user; do not adjust it quietly.
