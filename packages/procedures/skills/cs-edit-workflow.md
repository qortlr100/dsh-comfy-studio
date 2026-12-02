# Edit a Workflow with a Graph Patch

Use this when exposed fields cannot cover a change: add or remove a node, rewire a link, swap a loader, or add a step such as an upscale. If a field already suffices, set it in `cs-generate` instead.

1. Find the workflow with `cs_workflow_list`; read its fields with `cs_workflow_get`. Check that the change is not already a field.
2. Read the graph with `cs_workflow_graph`. If it returns an outline, read parts with `nodes`. Write the patch from the node IDs and class names you read, never from memory of ComfyUI.
3. For a class the graph does not have yet, find it with `cs_workflow_node_search` and read its inputs and outputs with `cs_workflow_node`. For a loader swap, pick the file from `cs_workflow_model_files`. These tools exist only while a server is registered; without them, use only classes and files the graph already names, and say so.
4. Write the smallest patch that does the job, in the op shapes the tool description gives.
5. Test with `cs_workflow_check_patch` (`target` when known), inspect changed nodes, and fix errors before saving. Report family warnings; never hide or quietly override them.
6. One-off change: pass `ops` to `cs_gen_run` and save nothing. Reusable change: `cs_workflow_save_variant` with a clear name and description; pass `replace: true` only when replacing the original (marks consumers and earlier batches stale), otherwise keep both.
7. Say what the variant changes, by node, and give its ID: the record ID of the save call, which `cs_workflow_list` also shows. Offer a test run.

The original stays intact unless `replace: true` is passed; the variant keeps it as parent (`based_on`).

Stop and ask when:
- The patch would remove or rewire nodes the user did not mention.
- A node class you need is not on the target (`cs_workflow_node_search` finds nothing).
- The save is refused because the patch breaks an exposed field's pinned default.

Do not:
- Try to edit the stored graph in place.
- Save a variant that `cs_workflow_check_patch` reported errors for.
- Delete a workflow. `cs_workflow_delete` only proposes; propose it once, say why, and wait.
- Rename a workflow or change its exposed fields or default place; only the user does that.
