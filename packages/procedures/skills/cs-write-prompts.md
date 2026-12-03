# Write Prompts for the Workflow's Model

Use this when you write or revise the text fields of a generation (positive prompt, negative prompt, or a video or audio description) before running a workflow.

1. Find the model's family with `cs_workflow_model_family` (the family the user declared for the file first, else file metadata when available, else the file name): prompt style, negative-prompt support, and LoRA trigger words. Follow it. Without the tool (no server registered), judge the family from loader file names in `cs_workflow_graph` and say so.
2. Match the style to the family. The tool's prompt line comes first; these notes fill in the tag families:
   - NoobAI (also v-pred): Danbooru tags only, after the quality tags the model expects. Illustrious: Danbooru tags with quality tags; short phrases are allowed.
   - Pony: its score tags first, then tags or plain description.
   - Lumina 2 and NetaYume: sentences, but keep the template's system prefix up to `<Prompt Start>` and write after it.
   - Mixed families (SD 1.5, SDXL, HiDream): either works; follow the user's own style.
3. Negative prompt: set it only where the family reads it (without the tool: CFG 1 builds ignore it). Where ignored or unsure, omit the field so it keeps the template's value. Never clear a template's default negative.
4. Exact wording from the user (a quote, a tag list, a name) goes in unchanged. Add around it; do not rewrite it.
5. Profiles: paste `prompt_tags` from `cs_char_get`, `cs_loc_get`, and `cs_style_get` unchanged, and `negative_tags` only where a negative prompt is read. Obey each profile's `restrictions` and prose when writing the scene around them.
6. A LoRA's trigger words go in only when the user, a preset, a project document, `cs_workflow_model_family` or its model card (`web_search`, when you have it) gives them. Never invent one.
7. Keep to what was asked: subject, setting, light, camera or style. Show the final text when it is long or the wording is yours.

Stop and ask when:
- The family is unknown or unclear (the tool says so, or the file names do not tell).
- The user's wording clashes with the family (sentences for a tag-only model) and you cannot tell what they want.

Do not:
- Carry habits from one family to another.
- Fill a negative prompt "just in case".
- Change sampler values here. If a value looks outside the family's usual range, tell the user; do not adjust it quietly.
