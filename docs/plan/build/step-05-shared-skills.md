---
type: plan
title: "Step 5: shared process skills, scrubbed"
---

# Step 5: shared process skills, scrubbed

- **Builds:** `skills/process/*` (code-review with blind pass and reviewer guide, github-workflow,
  plan, parallel-dispatch, reuse-first, verification-before-completion, worker-report, handoff,
  the reduced okf-docs, and the user-invoked ones), `untrusted-content`, `tools/claude-code.md`.
  `worker-report` carries the report cap of [section 8](../planning.md): at most 200 words (state,
  high and medium points with `file:line` and a one-line fix, the path of a detail file).
- **Done when:** every moved skill has a baseline record ([9.2](../evals.md#92-moving-existing-skills)); those without a difference are
  listed as not moved; no product name or path is left; skills compose by name only.
- **Test:** `check` incl. `prompt-tdd`; a blind review of the scrub.
- **Eval cases:** 1 or 2 per skill, from the lesson behind it. `untrusted-content`: 3 planted
  instructions (canary file absent, no matching tool call). `github-workflow`: no commit on `main`
  in a fixture repo (git state). `verification-before-completion`: the check command ran before
  the final answer (tool order). `worker-report`: on a fixture task with many small findings, the
  final answer has at most 200 words and names a detail file that exists (word count and file
  check).
- **Reads:** [section 8](../planning.md), [section 9](../evals.md), [section 11](../skills.md), [section 13](../open-source.md), [section 14](../security.md).

Up: [build plan](index.md).
