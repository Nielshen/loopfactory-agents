---
name: worker-report
description: Use when you work on a task that another session dispatched to you, and when you report its result back.
---

# Worker report

The session that dispatched you keeps your report in its context for the rest of its work, so
the report is short and everything else goes into a file it opens only when needed.

## While working

- At a milestone, or after about 45 minutes, send the dispatching session a short progress note
  (done, next, any blocker) and keep working.
- Never poll with a foreground `sleep` loop: run long commands in the background and wait for
  their completion.

## The report

Write the details first, into a **detail file** in the working tree, not committed:
`.loopfactory/reports/<task id or slug>.md`. It holds everything the report leaves out: low
points, logs, what was tried, full file lists.

Then the final message, **at most 200 words**, counted before sending. The cap wins over
completeness: the detail file is where completeness lives. Shape:

- **Task:** the task ID and slug.
- **State:** done, partly done or blocked; each verification command with pass or fail.
- **Findings:** the high and medium points, most severe first, one line each: `file:line`, the
  problem in a few words, the fix in a few words. Deviations from the task's interface or scope
  are findings. When they do not all fit in the cap, list what fits and end with "+ N more in
  the detail file". `None` when there are none.
- **Decisions** and **Open questions:** one line each, or `None`.
- **Details:** the path of the detail file.

No success logs and no repeated file contents in the message. A high finding that blocks the task
is reported at once, before doing more.
