# Keep Plans and Notes as Project Documents

Use this when the content is something the user will come back to: a plan, a brief, a prompt sheet, a shot list, review notes, or a link worth keeping. Write a document instead of leaving long text in the chat.

1. Check what exists: the project summary and `cs_doc_list` (`query` narrows). Extend a document rather than starting a second one on the same topic.
2. New document: `cs_doc_create` with a short, specific name. A name ending in .txt makes plain text; otherwise it is Markdown. It saves at once. One call carries at most 100000 characters; for more, create it, then add the rest with `cs_doc_update` `edits`.
3. Before changing a document, read it with `cs_doc_read`. It returns at most 18000 characters per call; pass `next_offset` back as `offset` until it is null when you need all of it.
4. Change it with `cs_doc_update` and `edits`. Copy each `old_text` exactly from what you just read; it must occur once. All edits apply or none does, and the user's edits elsewhere survive. Use whole `content` only for a real rewrite.
5. A replaced text stays as a version (the newest 20); only the user restores one.
6. `cs_doc_add_link` stores an address and title. It is not fetched or checked.
7. In chat, give a short summary and the document's name.
8. Shapes that work: a prompt sheet has one section per shot with the final positive and negative text and the workflow ID it was written for; review notes list what was made (asset IDs), what the user said, and what comes next.

Stop and ask when:
- An exact match fails twice: read again, and tell the user if it is still unclear what changed.
- Two documents could be the one meant.

Do not:
- Delete a document. `cs_doc_delete` only proposes; propose it once and wait.
- Rewrite a whole document to change one passage.
- Put secrets such as keys or passwords in a document.
- State a guess as a project fact.
