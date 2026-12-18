---
name: handoff
description: Use when stopping work on a branch that has a pull request, at the end of a task, before merging one, or when asked to hand off.
---

# Handoff

The loop state lives in the pull request description, so a fresh session picks up from it.
The description holds:

- `## Summary`: what the pull request does.
- `## Findings`: each decision or risk, grouped by who decides, the owner's first, then the
  agent's, each rated `high`, `medium` or `low`; `None` when there is none.
- The handoff section, between the lines `<!-- handoff:start -->` and `<!-- handoff:end -->`:

  ```markdown
  ## Handoff

  - **State:** what is done and how it was verified (command, pass or fail).
  - **Decisions — Agent:** each choice made, with its reason.
  - **Next:** the next step, concrete enough to start without asking.

  Friction: none, or what cost extra rounds, with an evidence link.
  Lesson: <what was learned> → rule: <the pull request, path or rule id that holds it>
  ```

  One `Lesson:` line per lesson, ending in `→ rule: <where>` (an open pull request counts) or
  `→ no rule possible: <why, and what catches it instead>`; `Lesson: none` when there is none.
  `check` refuses a lesson with neither.

1. Write the handoff with `loopfactory handoff --write <file>`; change any other section with
   `gh pr view <n> --json body -q .body > <file>`, an edit of the file, then
   `gh api -X PATCH repos/{owner}/{repo}/pulls/<n> -F body=@<file>`.
2. Keep every generated section and its markers intact.
3. Finish with `loopfactory handoff --check`; it must pass.
4. Lasting knowledge (a rule, a lesson) goes into the repo, not only into the handoff.
5. A pull request that is hard to reverse (address plans and CIDRs, cluster identity, data
   formats that need a migration, deletions, secrets, the first apply of an infrastructure
   stack): do not merge it; end with a question that asks the owner to decide.
