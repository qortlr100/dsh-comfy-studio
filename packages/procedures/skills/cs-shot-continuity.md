# Keep Consecutive Shots Continuous

Use this for every shot the shot list marks `continue_previous`: it starts from the previous shot's last frame. A `cut` keeps who and where (identity, place, lighting) but not motion; an `independent` shot needs none of this.

Before the shot:
1. Wait for the previous shot (`cs_proj_wait`) and take its video asset from `cs_gen_get`. Get its length with `cs_media_inspect`.
2. Look at the ending with `cs_media_view`: `times` about 1.0, 0.5 and 0.1 s before the end, never the duration itself (under 2 s: start, middle, 0.1 s before the end).
3. Take the last frame with `cs_asset_grab_still` (`at: "last"`) and wait for it.
4. Write a short continuity state: each character's pose, action phase and direction of motion; camera framing and motion; lighting and palette; props and who holds them; actions not yet finished. Write `unknown` for what the frames do not show.
5. Write the shot's prompt from the shot list's objective plus that state: it begins where the previous shot ended, finishes unfinished actions before the new beat, and restates the style's lighting, palette and camera terms (`cs-write-prompts`).
6. Run it with `cs_gen_run` on a workflow that takes a first frame: the still as `inputs.media` with its field in `media_fields` (see `cs_workflow_get`), and the shot's `characters`, `locations` and `styles`.

After the shot:
7. Look at the boundary: the previous shot's ending frames against the new shot's first second (`cs_media_view` `times` near 0 and 0.5 s).
8. Judge it: `pass`, `minor_issue` (continue and name it), or `fail` (identity, pose, direction, props or lighting jump where no cut was planned). Report `Boundary <N-1> to <N>: <status>` with one reason.
9. On `fail`, retake the new shot once with `retake_of` its batch and `replace: true`, changing only the continuity passage or the still; then check again. A second fail: stop and report.
10. A retake of a shot that the next shot continues makes the next shot stale: redo it from the new ending only after asking.

Stop and ask when:
- The shot list's continuity is unclear, or the first shot is marked `continue_previous`.
- No workflow takes a first-frame image; say so rather than generating from text alone.
- A boundary fails twice.

Do not:
- Carry motion across a `cut` or an `independent` shot.
- Guess a pose the frames do not show.
- Record this check with `cs_review_submit`: it is a working check; only the reviewer records verdicts.
- Start from a still of an older take of the previous shot.
