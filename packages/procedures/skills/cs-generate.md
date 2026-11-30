# Generate Images, Video or Audio

Use this when the user wants new media made by running a workflow (a ComfyUI graph stored in the project) on a ComfyUI server: a picture, a clip, a sound, or more takes of an earlier result.

1. Read the project with `cs_proj_state`: its workflows, characters, and `generation.agent_may_run` (whether your run starts at once or waits as a proposal). If `cs_gen_run` is not among your tools, no server is registered; say so and stop.
2. Choose the workflow with `cs_workflow_list`; ask when several fit. Read it with `cs_workflow_get` (field IDs, defaults, ranges, choices). If none fits but the user ran the graph on the server, find it with `cs_workflow_server_runs` and propose `cs_workflow_import_run` (not for a run whose `imported` names a workflow). Saved in ComfyUI: `cs_workflow_server_saved`, propose `cs_workflow_import_saved`; relay refusals.
3. Find where it runs with `cs_gen_targets`, unless the workflow has a default place.
4. Write the prompt text with `cs-write-prompts`; load `cs-characters` first when a known character appears.
5. Set only the fields the request touches; a field left out keeps its default. Leave seeds alone unless the user asks to repeat one; `cs_gen_get` shows each run's seed.
6. Media inputs (a reference image, an audio clip) are assets from `cs_asset_list` or earlier outputs, each paired with its field ID. The kind must fit the field.
7. Use only model file names the graph, the field choices or `cs_workflow_model_files` show; never invent or swap one silently. For a missing one, offer a same-family file.
8. Check the workflow with `cs_workflow_readiness`. Missing node classes or model files: tell the user and stop. Family warnings do not block: pass them on.
9. Call `cs_gen_run`; keep `count` small unless asked.
10. A proposal: say what you proposed and do not call again. A queued run: `cs_proj_wait` on the record, then `cs_gen_get`. An accepted proposal: wait on its record the same way.
11. Report by asset ID: what was made, values used, any failed run and why, the batch's `warnings`. Before you describe a result, look at it (`cs-check-media`). Outputs arrive pending; the user adopts them.

Stop and ask when:
- Several workflows or targets fit, or the model family is unclear.
- A needed model is missing and no same-family file exists.
- The user wants a value outside what a field allows.

Do not:
- Change the template to get a result; use `cs-edit-workflow`.
- Rerun a failed batch more than once without telling the user why it failed.
- Adopt, hold or delete outputs.
