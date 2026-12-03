# Record What You Learned

Use this when a mistake was fixed or the user corrected you in a way that will apply again, and the lesson should reach later conversations: a prompt habit that failed for a model, a convention the user states, a step you forgot.

1. Decide where it belongs.
   - A preset is the user's saved rules and notes, shared by every project: durable, general lessons ("leave the negative prompt empty for this family", "reply in Korean, write prompts in English").
   - A project document (`cs-documents`) holds facts about this project: the story, the shot list, which workflow suits which scene.
   - If it is neither durable nor confirmed, record nothing.
2. Look at the presets first. Each is a skill named `preset-<id>` in the skill list; always-loaded ones are in your system prompt. Read the fitting one with the `skill` tool.
3. To add to one, call `cs_preset_update` with `edits`: short exact-match changes placed where they belong, each `old_text` copied from what you just read. Use `content` only when edits cannot say it. Give a one-line `note` saying why.
4. Only when no preset fits, call `cs_preset_create` with a name, a one-line description saying when it applies, a short text, and a one-line `note` saying why.
5. The call normally writes a proposal. Say what you proposed and go on; the decision reaches you later, and you do not repeat the call. Built-in presets start with automatic improvement off, so an edit is a proposal too. Only a preset the user opened to it changes at once, and only through `edits`, a few times per turn. The result's status says `applied` or `proposed`.
6. After a rejection, do not propose the same thing again. After a failure, read the preset again first.
7. Tags (`kinds`, `roles`, `families`) say what a preset is for and show as a `For:` line in the skill list. Give them to `cs_preset_create`, or the whole new list to `cs_preset_update` (an empty list removes it). A call with a tag is always a proposal.
8. One rule per line, in plain words: what to do and when. Correct an old line instead of adding a contradiction.

Stop and ask when:
- You are unsure the lesson is general, or the correction may have been a one-time wish.
- Two presets could hold it.

Do not:
- Record one-off circumstances, guesses, or anything unconfirmed.
- Record secrets: keys, tokens, passwords, server addresses.
- Put a project's facts in a preset.
