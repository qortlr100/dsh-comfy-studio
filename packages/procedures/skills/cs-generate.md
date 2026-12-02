# Generate Images, Video or Audio

Use this to make images, video, audio, or retakes by running a project workflow on a ComfyUI server.

1. Read `cs_proj_state` (workflows, characters, locations, styles, `generation.agent_may_run`); check stale batches with `cs_gen_list` (`stale: true`). Without `cs_gen_run`, no server is registered; say so and stop.
2. Pick a workflow (`cs_workflow_list`; ask when several fit) and read fields (`cs_workflow_get`). To import from ComfyUI: `cs_workflow_server_runs` + propose `cs_workflow_import_run` (unless `imported` is set), or `cs_workflow_server_saved` + propose `cs_workflow_import_saved`; relay refusals.
3. Find the target with `cs_gen_targets`, unless the workflow sets a default.
4. Write prompts with `cs-write-prompts`; load `cs-characters` for characters, and read referenced locations (`cs_loc_get`) or styles (`cs_style_get`).
5. Set only changed fields (omitted fields keep defaults). Leave seeds alone unless asked; `cs_gen_get` shows seeds.
6. Pass media inputs (`cs_asset_list` or earlier outputs) paired with matching-kind field IDs. For continuous shots or timing adjustments: extract a frame from a video asset with `cs_asset_grab_still`, trim a clip with `cs_asset_cut_segment`, split dialogue at pauses or timestamps with `cs_audioedit_split`, or retime speech with `cs_audioedit_speed` (all run in the background; call `cs_proj_wait` before passing their outputs).
7. Use only model files from the graph, field choices, or `cs_workflow_model_files`; offer same-family substitutes if missing.
8. Run `cs_workflow_readiness`. Missing nodes or model files: tell the user and stop. Family warnings do not block; report them.
9. Call `cs_gen_run` (keep `count` small). Pass `characters`, `locations`, `styles`, and `source_docs` (IDs or names) when generating from those profiles or documents. For retakes, set `retake_of` (and `replace: true` when superseding that batch so consumers turn stale).
10. On a proposal, say what you proposed and wait. For a queued or accepted run, call `cs_proj_wait`, then `cs_gen_get`.
11. Report by asset ID: results, values, failed runs, `warnings`. Inspect results first (`cs-check-media`). Outputs arrive pending for user adoption.

Stop and ask when:
- Several workflows or targets fit, or the model family is unclear.
- A needed model is missing and no same-family file exists.
- The requested value falls outside what a field allows.
- A batch is stale; rerun only if agreed, or call `cs_proj_stale_accept` when kept.

Do not:
- Edit the template in place to get a result; use `cs-edit-workflow`.
- Rerun a failed batch repeatedly without reporting why it failed.
- Adopt, hold or delete outputs.
