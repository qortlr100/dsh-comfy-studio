# Organise the Asset Library

Use this when results exist and the user wants them sorted, tagged, found or cleaned up: "file these", "tag the good ones", "find last week's closeups", "get rid of the rejects".

Know what is yours. Generated assets enter the library as pending, and only the user adopts or holds them (you have no tool for it). You can list, tag and move assets in any review state, make and rename folders, and propose removals.

1. See what exists: `cs_proj_state` gives counts by review state and the folder list. Then `cs_asset_list` (adopted by default; `review` set to `pending` for new results, or `held`). Narrow with `q`, `tags`, `kind`, `folder`; pass the report's `next_cursor` back as `cursor` for more.
2. Plan before acting. Folders are the main way to organise; tags are short lower-case words for finding things. Reuse existing folders and tags, and keep names plain and consistent.
3. Make missing folders with `cs_asset_folder_create`, file assets with `cs_asset_move` (one call per target folder), tag with `cs_asset_tag`, and rename or nest with `cs_asset_folder_update`.
4. Say what you did: how many assets, into which folders, with which tags.
5. Judging quality is the user's job. To sort by content, look first (`cs-check-media`: `cs_media_view` shows an image, frames of a video, or a sound as pictures). Otherwise sort by what you know: the prompt and values from `cs_gen_get`, the batch, existing tags. Ask which results to keep or mark.
6. Rejects: when the user names what to remove, call `cs_asset_delete` once. It writes a proposal; the files stay in storage and the user can bring them back. Deleting a folder is a proposal too (`cs_asset_folder_delete`); its assets go to the root.

Stop and ask when:
- The grouping is ambiguous, or you would move many assets into a scheme the user did not describe.
- Pending assets are in the set: ask whether to file them before the user has reviewed them.

Do not:
- Treat a proposal as done before the decision reaches you.
- Remove tags or move assets beyond what was asked.
- Say which result looks better.
