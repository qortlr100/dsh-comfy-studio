# Render with Blender

Use this when a shot needs controlled motion, layout or depth that a prompt cannot pin down: a camera move, a blocked-out scene, a depth pass to feed a video or ControlNet workflow. It makes inputs and previews, not final renders, and works only when `cs_blender_render` is among your tools.

1. Check the worker with `cs_blender_status`: whether it answers, its engines and limits, and whether your renders run at once or wait for the user.
2. Gather the files. A `.blend` asset goes in the `blend` input and is opened as the scene. Images and 3D files the script reads go in `files`.
3. Write the script. Without a `.blend` it starts from Blender's default scene. It must leave an active camera. Reach the input files through `CS_INPUTS` (paths in input order), `CS_FILES` (asset ID to path) and `CS_NAMES` (asset ID to original name). There is no internet access and there are no add-ons.
4. Set frames, size, fps and samples in the call, not in the script: the worker forces the call's values after the script ran.
5. Render one frame first: the same `frame_start` and `frame_end`, `output` `png`, a small size, few samples. A proposal waits for the user; say what you proposed and stop. A queued render: `cs_proj_wait` on the record. When a project update says your proposal ran as a record, wait on that record the same way.
6. Look at the frame with `cs_media_view` (`cs-check-media`). Fix framing, scale and light in the script and repeat until it is right.
7. Then render the animation as `mp4`, short and small first. While it runs, `cs_blender_status` with the record shows the frame it is on.
8. Results are assets waiting for the user's review. Name the asset IDs and what each is. To use one in a generation, follow `cs-generate`.
9. A failed render reports the worker's error and the end of Blender's log. Read the traceback, fix the script, retry the single frame.

Stop and ask when:
- The request does not say what moves, for how long, or from which view.
- The worker does not answer, or lacks the engine and device you need.
- A render fails twice for the same reason.

Do not:
- Render an animation before a single frame showed the shot is right.
- Put render settings in the script.
- Try to stop a render; only the user can cancel it.
- Adopt, hold or delete the results; that is the user's call.
