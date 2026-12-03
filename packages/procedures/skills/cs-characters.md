# Draw and Keep Characters

Use this when a request names a character that may exist in the project, or the user wants to make one, or to add reference images to one. Locations and styles follow the same pattern: see `cs-locations-styles`.

1. Find it in the project summary or with `cs_char_list` (reference counts per role). A name matches whole, in any case.
2. Read the full profile with `cs_char_get` before you write, draw, or voice anything. The prose fields (appearance, personality, background, speech style, voice hint, restrictions) are for you to read: obey the restrictions, use the speech style for the character's lines, and match the voice hint when casting or synthesizing speech.
3. In prompts, paste only the character's prompt tags, as they are, and its negative tags where the model reads a negative prompt (see `cs-write-prompts`). Do not invent tags from the prose unless the user asks.
4. References: check the workflow's media fields with `cs_workflow_get`. If it has an image input that suits references, pass the character's reference assets to `cs_gen_run` as media inputs, picking roles that fit the shot (closeup for face, full body for pose); otherwise use the tags only. Include the character in `cs_gen_run` `characters` so lineage stays linked, and tell the user which references you used.
5. To keep a good result as a reference, call `cs_char_add_references` with an existing role from `cs_char_list` and a short note. It runs at once, so add only images the user chose or accepted, never unreviewed outputs.
6. `cs_char_create`, `cs_char_update` and `cs_char_remove_reference` write proposals; nothing changes until the user accepts. For an update, read `cs_char_get` just before and send the complete new text of each field you change. Say what you proposed and do not call again for the same change. A field the user edited meanwhile keeps their edit.
7. Cross-episode sharing: use `cs_library_list` (`kind: "character"`) when asked to pull a character from another episode, then propose `cs_char_import_shared` (or `cs_char_sync_shared` to update an already imported character to a newer shared revision).

Stop and ask when:
- Two characters could be meant, or none exists and the user may want one made.
- The request conflicts with the character's restrictions.
- The user's wish would change a profile field they wrote themselves.

Do not:
- Change the profile to suit a single picture.
- Delete a character or reorder its references or roles; only the user does that.
- Add an image as a reference that the user has not chosen or accepted.
