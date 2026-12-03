# Assemble and Edit a Timeline

Use this to lay shots, dialogue, music and subtitles on a timeline, change it on request, and export the episode.

Read the timeline in `cs_proj_state` first: clip IDs (`cl3`), sound IDs (`sd2`), tracks, `stale` marks. "Clip N" is the Nth clip by `start_sec` on video track 0 unless the user names another track.

Assemble:
1. `cs_timeline_create` with the shots' outputs in shot list order (`clip` inputs as `<record>#<output>`, or `assets`); a shot still running becomes a placeholder. Give a new `timeline` ID and a `name` when a timeline exists already.
2. Sound: `cs_timeline_sound_add` for each dialogue line where its shot plays, music on another sound track; name tracks with `cs_timeline_sound_track_rename`. Duck music under speech with `cs_timeline_volume` (`volume_db` -18 to -12).
3. Subtitles: `cs_timeline_subtitle_set` with every cue (speaker, text, times) from the script; it replaces earlier cues.

Requests:

| Request | Calls |
| --- | --- |
| trim a clip | `cs_timeline_clip_trim` (`in_sec`, `out_sec` inside the source) |
| cut a clip in two | `cs_timeline_clip_split` |
| move a clip | `cs_timeline_clip_move` |
| use another take | `cs_timeline_clip_replace` |
| retake a shot | `cs_gen_run` with `retake_of` and `replace: true` (`cs-generate`), `cs_proj_wait`, then `cs_timeline_clip_replace` |
| add a shot | `cs_timeline_clip_add` where the previous clip ends |
| mute or lower a track | `cs_timeline_mute`, `cs_timeline_volume` |
| move, trim or split a sound | `cs_timeline_sound_move`, `cs_timeline_sound_trim`, `cs_timeline_sound_split` |
| remove anything | `cs_timeline_clip_remove`, `cs_timeline_sound_remove`, `cs_timeline_video_track_remove`, `cs_timeline_sound_track_remove`, `cs_timeline_delete`: proposals |
| undo | `cs_proj_undo` |

Edits never move other clips: a removal leaves a gap; an overlap is refused, so pick a free time.

Stale clips and sounds: the batch that made them was replaced by a newer take, or its sources changed. A replaced take: `cs_timeline_clip_replace` with the new one. Changed sources: list them by position and ask whether to retake or keep; to keep, call `cs_proj_stale_accept` with that batch (`cs_gen_list` with `stale: true`).

Export:
4. Wait for every placeholder's run (`cs_proj_wait`); a timeline with one cannot export.
5. `cs_timeline_export`, then `cs_proj_wait`. Report the MP4 asset ID and any subtitle file. Results arrive pending review.

Stop and ask when:
- "Clip N" or "this" fits two clips and no `cs:` reference names one.
- A clip or sound is stale.
- A run behind a placeholder failed.

Do not:
- Treat a removal proposal as done before the user decides.
- Retake a stale shot without the user's answer.
- Rebuild an earlier state by hand; use `cs_proj_undo`.
