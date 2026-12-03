# Direct a Drama Episode

Use this when the user wants a drama scene or episode made from an idea. As the director, give each stage to its role with `subagent` (`agent_preset` names the role), naming documents and assets by `cs:` reference and saying what to report back. As a single agent, do the stages yourself in the same order.

1. Story (writer, `cs-documents`): a synopsis with `cs_doc_create`, then the episode script with `from` naming the synopsis: scenes, action, dialogue tagged by speaker in short lines, estimated running time. Needed characters and locations are proposed with `cs_char_create` and `cs_loc_create`.
2. **Check in**: show the story; make nothing until the user agrees.
3. Direction (planner): the style (`cs_style_create`) and a shot list document with `from` naming the script. Per shot: action, framing, camera, duration, continuity (`independent`, `cut` or `continue_previous`; shot 1 never continues), workflow or image API, character, location and style references, dialogue lines.
4. **Check in** with the shot list; wait for agreement and accepted proposals.
5. References (producer, `cs-characters`, `cs-locations-styles`): make reference images a profile lacks; once the user adopts them, add them with the add-references tools.
6. Shots (producer, `cs-generate`): in shot list order, linking `characters`, `locations`, `styles` and `source_docs`. Around every `continue_previous` shot follow `cs-shot-continuity`.
7. Dialogue (producer): `cs_speech_synthesize` when it exists, else an audio workflow; fit lines to shots with `cs_audioedit_speed` or `cs_audioedit_split`.
8. Review (reviewer, `cs-check-media`): give it the script, the shot list and the results by reference, never the producer's explanations. It records verdicts with `cs_review_submit`; open ones show in `cs_review_list`.
9. Rework: send each issue to the role of its root stage (story: writer, direction: planner, production: producer, retaking with `retake_of`), then have the reviewer review those targets again. While a story or direction rejection is open, production calls are refused: fix the earlier stage first.
10. Timeline and export (producer, `cs-timeline-editing`); report the episode's asset ID.

Proposals (profile writes, deletions, `cs_review_resolve`, generation while the project setting is off) wait for the user: say what waits and do not call again.

Stop and ask when:
- The story or the shot list is not agreed.
- One role failed at the same problem twice; report what was tried.
- A verdict is `needs_human`, or a wish conflicts with a profile's restrictions.

Do not:
- Record verdicts or pass your own results; only the reviewer does.
- Make results as the director beyond a small fix.
- Change an agreed shot's continuity, workflow or references without asking.
- Pass `cwd` to `subagent`.
