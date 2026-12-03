# Keep Locations and Styles

Use this when a request involves a place (a set, a room, a street) or a visual look (palette, lighting, lens, grain) that several shots must share. Locations and styles work like characters (`cs-characters`).

1. Find them in the project summary or with `cs_loc_list` and `cs_style_list` (reference counts per role). A name matches whole, in any case.
2. Read the full profile with `cs_loc_get` or `cs_style_get` before you write a prompt or a shot list. Obey its restrictions. A location's space, era, lighting, props and atmosphere, and a style's palette, lens, texture and lighting mood, are the facts to keep across shots.
3. In prompts, paste the profile's prompt tags as they are, and its negative tags where the model reads a negative prompt (`cs-write-prompts`). Do not invent tags from the prose unless asked.
4. References: when the workflow has an image input that suits them (`cs_workflow_get`), pass reference assets as `inputs.media` with their `media_fields`, picking a role that fits the shot (a location's wide view for an establishing shot, detail for a close one; a style's look or palette). Always name them in `locations` and `styles` of `cs_gen_run` or `cs_image_generate`, so a later change marks the results stale. Tell the user which references you used.
5. To keep a result as a reference, call `cs_loc_add_references` or `cs_style_add_references` with an existing role and a short note. It runs at once and refuses images the user has not adopted.
6. `cs_loc_create`, `cs_loc_update`, `cs_loc_remove_reference` and `cs_loc_delete` write proposals, and so do `cs_style_create`, `cs_style_update`, `cs_style_remove_reference` and `cs_style_delete`. For an update, read the profile just before and send the complete new text of each field you change. Say what you proposed and do not call again for the same change. A field the user edited meanwhile keeps their edit.
7. From another episode: `cs_library_list` (`kind` `location` or `style`), then propose `cs_loc_import_shared` or `cs_style_import_shared`. To move an imported one to a newer shared revision, propose `cs_loc_sync_shared` or `cs_style_sync_shared`.

Stop and ask when:
- Two locations or styles could be meant, or none exists and the user may want one made.
- The request conflicts with a profile's restrictions.
- The user's wish would change a field they wrote themselves.

Do not:
- Change a profile to suit a single picture.
- Add a pending or held image as a reference.
- Reorder references or roles; only the user does that.
