# Generate Images, Video or Audio

Use this to run a ComfyUI workflow, generate or edit images when `cs_image_targets` and `cs_image_generate` exist, or synthesize dialogue when `cs_speech_voices` and `cs_speech_synthesize` exist.

1. Read `cs_proj_state` (workflows, characters, locations, styles, `generation.agent_may_run`, active `image` or `speech`); check stale batches with `cs_gen_list` (`stale: true`). Without `cs_gen_run`, `cs_image_generate`, or `cs_speech_synthesize`, stop and tell the user.
2. Pick a workflow (`cs_workflow_list`; ask if several fit) and fields (`cs_workflow_get`), or import from ComfyUI: `cs_workflow_server_runs` + propose `cs_workflow_import_run` (unless `imported`), or `cs_workflow_server_saved` + propose `cs_workflow_import_saved`.
3. Pick a target (`cs_gen_targets`), unless defaulted.
4. Write prompts with `cs-write-prompts`; check `cs-characters`, `cs_loc_get`, and `cs_style_get`.
5. Set only changed fields; leave seeds unless asked (`cs_gen_get` shows seeds).
6. Pass media inputs (`cs_asset_list` or prior outputs) by field ID. Use `cs_asset_grab_still`, `cs_asset_cut_segment`, `cs_audioedit_split`, or `cs_audioedit_speed` for edits (background: `cs_proj_wait` before passing outputs).
7. Use model files from the graph, choices, or `cs_workflow_model_files`; suggest same-family substitutes if missing.
8. Run `cs_workflow_readiness`. Missing nodes/models: stop and report. Family warnings do not block; report them.
9. Call `cs_gen_run` (small `count`), passing `characters`, `locations`, `styles`, and `source_docs`. Retakes set `retake_of` (`replace: true` marks consumers stale). A `continue_previous` shot follows `cs-shot-continuity`.
10. External image API (with `cs_image_targets`): inspect options with `cs_image_targets`, then call `cs_image_generate` (pass `inputs.images` and optional PNG `inputs.mask` for edits; link `characters`, `locations`, `styles`, `source_docs`, and `retake_of`/`replace: true`).
11. External TTS (with `cs_speech_voices`): check voices with `cs_speech_voices`, match character `voice_hint` from `cs_char_get`, and call `cs_speech_synthesize` with `characters` and `source_docs` (`retake_of`/`replace: true` for retakes).
12. For proposals, explain and wait; otherwise call `cs_proj_wait`, then `cs_gen_get` for workflow batches.
13. Report asset IDs, values, errors, and `warnings` after `cs-check-media`. Outputs arrive pending review.

Stop and ask when:
- Several workflows or targets fit, or the model family is unclear.
- A needed model is missing and no same-family file exists.
- The requested value falls outside what a field allows.
- A batch is stale; rerun only if agreed, or call `cs_proj_stale_accept` when kept.

Do not:
- Edit the template in place to get a result; use `cs-edit-workflow`.
- Rerun a failed batch repeatedly without reporting why it failed.
- Adopt, hold or delete outputs.
