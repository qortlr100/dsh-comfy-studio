# Edit a Workflow with a Graph Patch

Use this when a workflow must do something its exposed fields cannot: add or remove a node, rewire a link, swap a loader, add a step such as an upscale. If a field already covers the change, set that field in the run instead (`cs-generate`).

1. Find the workflow with `cs_workflow_list`; read its fields with `cs_workflow_get`. Check that the change is not already a field.
2. Read the graph with `cs_workflow_graph`. If it returns an outline, read parts with `nodes`. Write the patch from the node IDs and class names you read, never from memory of ComfyUI.
3. For a class the graph does not have yet, find it with `cs_workflow_node_search` and read its inputs and outputs with `cs_workflow_node`. For a loader swap, pick the file from `cs_workflow_model_files`. These tools exist only while a server is registered; without them, use only classes and files the graph already names, and say so.
4. Write the smallest patch that does the job, in the op shapes the tool description gives.
5. Test it with `cs_workflow_check_patch`, with a `target` when you know where it will run, so classes and links are checked against that server. Read the problems and the changed nodes. Fix and test again until it is clean. Warnings are advice, including values that do not suit the base model's family: pass them on, do not hide or quietly correct them.
6. A one-off change: pass the patch as `ops` to `cs_gen_run` and save nothing. A change the user will want again: `cs_workflow_save_variant` with a clear name and a description.
7. Say what the variant changes, by node, and give its ID: the record ID of the save call, which `cs_workflow_list` also shows. Offer a test run.

The original is a template and stays as it is; the variant keeps it as parent.

Stop and ask when:
- The patch would remove or rewire nodes the user did not mention.
- A node class you need is not on the target (`cs_workflow_node_search` finds nothing).
- The save is refused because the patch breaks an exposed field's pinned default.

Do not:
- Try to edit the stored graph in place.
- Save a variant that `cs_workflow_check_patch` reported errors for.
- Delete a workflow. `cs_workflow_delete` only proposes; propose it once, say why, and wait.
- Rename a workflow or change its exposed fields or default place; only the user does that.
