# Schedule Work for Later

Use this when the user wants something to happen at a set time or on a repeat: a daily summary, a weekly batch of takes, a reminder to review results, or one task tomorrow morning.

A schedule is a prompt delivered into a chat session at set times, as if the user had sent it; a turn then runs. It runs nothing by itself and stores no content.

1. Confirm the plan in one line: what, when, how often, where it lands. Ask for the time zone if it is not known.
2. Choose the target for `cs_sched_create`: `new_once` (default: one new chat, used from the first delivery), `new` (a new chat each time), or `this_session` (this chat, for a short reminder).
3. Write a prompt that stands alone. The future turn knows nothing of this conversation beyond its session, so name workflows and documents by name and ID, say exactly what to do and what to report. Never write "continue what we did". A generation in it may only become a proposal, so ask for a short report.
4. The rule is exactly two lines: a DTSTART line, then an RRULE line. One time: `RRULE:FREQ=DAILY;COUNT=1` with a future DTSTART. A repeat: DTSTART anchors the pattern; prefer the local form with a time zone. Your schedules repeat at most once an hour.
5. Check the result with `cs_sched_list`: status, next time, stored prompt. Only schedules made in this project are listed.
6. To change one, or stop it at once, use `cs_sched_update` (title, prompt, rule; `active` false pauses, true resumes). A schedule marked other_chat is changed only by that chat's agent or the user.
7. Deleting is a proposal (`cs_sched_delete`). Propose once and wait; pause it meanwhile if the user wants it stopped now.

Stop and ask when:
- The time, zone or frequency is unclear.
- A limit stops you: the number of live schedules in a project is capped, and pausing does not free a place. Ended schedules count toward a larger cap until their deletion is accepted.

Do not:
- Try to create or change schedules from a delegated sub-agent; it is refused.
- Put secrets in a prompt.
- Create schedules the user did not ask for.
