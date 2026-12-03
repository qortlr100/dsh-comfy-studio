# Keep Plans and Notes as Project Documents

Use this when the content is something the user will come back to: a plan, a brief, a prompt sheet, a shot list, review notes, or a link worth keeping. Write a document instead of leaving long text in the chat.

1. Check what exists: the project summary and `cs_doc_list` (`query` narrows; `stale: true` lists documents whose upstream sources changed). Extend a document rather than starting a second one on the same topic.
2. New document: `cs_doc_create` with a short, specific name (.txt makes plain text, else Markdown) and `from` naming upstream document IDs or names when derived (e.g. shot list from script). Over 100000 characters: create, then add the rest with `cs_doc_update` `edits`.
3. Before changing a document, read it with `cs_doc_read` (also reports `stale`). It returns at most 18000 characters per call; pass `next_offset` back as `offset` until it is null when you need all of it.
4. Change it with `cs_doc_update` and `edits`. Copy each `old_text` exactly from what you just read; it must occur once. All edits apply or none does, and user edits elsewhere survive. Use whole `content` only for a real rewrite. Pass `from` only to change recorded sources; omitting `from` carries prior sources forward at latest versions (`from: []` clears).
5. A stale document was written from an older version of a source (`stale_by` names the change). Read the changed source and update the document; only if the user keeps it as it is, call `cs_proj_stale_accept` with its `stale_record`. In a drama, the script derives from the synopsis and the shot list from the script (`cs-drama-directing`).
6. A replaced text stays as a version (the newest 20); only the user restores one.
7. `cs_doc_add_link` stores an address and title. It is not fetched or checked.
8. In chat, give a short summary and the document's name.
9. Shapes that work: a prompt sheet has one section per shot with positive and negative text and workflow ID; review notes list what was made (asset IDs), feedback, and next steps.

Stop and ask when:
- An exact match fails twice: read again, and tell the user if it is still unclear what changed.
- Two documents could be the one meant.

Do not:
- Delete a document. `cs_doc_delete` only proposes; propose it once and wait.
- Rewrite a whole document to change one passage.
- Put secrets such as keys or passwords in a document.
- State a guess as a project fact.
