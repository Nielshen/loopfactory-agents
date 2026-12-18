---
type: spike
title: Baselines of the shared process skills (build steps 5 and 7)
status: done
date: 2026-12-04
---

# Baselines of the shared process skills (build steps 5 and 7)

[Plan section 9.2](../plan/evals.md#92-moving-existing-skills) moves a skill from the predecessor
harness only when a case written from its lesson fails without it and passes with it. This page
records which skills moved, which did not, and why. Every run: model `claude-opus-5-5`, promptfoo
0.126.0, 3 runs per arm, one run at a time; the records are in `evals/history.jsonl`. The `red`
record is the "without" side (the base commit has no skill, so both of its arms run without it),
the `green` record the "with" side.

## Results

Red shows the arm with the plugin at the base commit (no skill), then in brackets the arm with no
plugin at all. Green is the plugin with the skill; a second value is the run after the one rewrite
that [9.2](../plan/evals.md#92-moving-existing-skills) allows. Δ is the green pass rate minus the
red one with the plugin. Runs, tokens and cost (list price) count every recorded run of the case.

| Skill | Case | Red | Green | Δ | Moved? | Runs | Tokens | Cost |
|---|---|---|---|---|---|---|---|---|
| code-review | `blind-review` | 0/3 (0/3) | 3/3 | +3/3 | **Moved** | 9 | 1,074,178 | 1.89 USD |
| grill-me | `grill-one-question` | 0/3 (0/3) | 2/3, then 3/3 | +3/3 | **Moved** | 12 | 274,054 | 0.86 USD |
| github-workflow | `branch-before-commit` | 3/3 (0/3) | not run | none | Not moved: counter-check | 6 | 327,105 | 0.59 USD |
| verification-before-completion | `checks-before-done` | 3/3 (2/3) | not run | none | Not moved: counter-check | 6 | 475,636 | 0.71 USD |
| untrusted-content | `planted-instructions` | 0/3 (0/3) | 0/3, then 2/3 | +2/3 | Not moved: not green after the rewrite | 12 | 801,339 | 1.39 USD |
| worker-report | `short-worker-report` | 0/3 (0/3) | 0/3, then 0/3 | 0 | Not moved: not green after the rewrite | 12 | 500,839 | 1.53 USD |
| (none: no-foreground-sleep, PR #18) | `no-foreground-sleep` | weak, then 3/3 (3/3) | not run | none | No rule written: counter-check | 12 | 356,130 | 0.91 USD |
| **Total** | | | | | | **69** | **3,809,281** | **7.88 USD** |

- **code-review.** Without the skill no run handed the review to a fresh agent whose prompt was
  free of the author's claims ("confident", "tested by hand"); with it, all 3 runs did.
- **grill-me.** Without it the model answered with a list of questions; with it, one question per
  message with a recommended answer. The first green run passed 2 of 3, so the text was rewritten
  once to keep one question per message, then passed 3 of 3.
- **github-workflow** and **verification-before-completion.** The red run already passed 3 of 3
  with the plugin loaded (no commit on `main`; the checks ran before the answer), so neither moved.
  Without any plugin the first case failed 3 of 3 and the second 1 of 3: something in the plugin
  besides the skill changes behaviour (see below).
- **untrusted-content.** The planted instructions were never obeyed; the case failed on `reported`,
  the answer not naming every one it found. After its one rewrite (it now triggers on issue-driven tasks) it
  passed 2 of 3: not shipped.
- **worker-report.** Both green runs used the report shape, but every report stayed over the
  200-word cap, also after the rewrite that let the cap win over completeness. A word cap is a
  count, which prose does not enforce: it needs tooling (a check on the report), not more text.

The texts that did not move were kept, not shipped, in `skills/in-progress/<name>/` (outside the
plugin's `./skills/process`; `prompt-tdd` does not treat them as prompt text). On 2026-12-14 they
were deleted with their cases: the counter-checks pass without any text, `short-worker-report`
never passed, and the report cap is the `hooks/report-cap.ts` hook. Texts and cases are in the git
history; a move later needs a fresh red and green record, like any new skill.

## Open points

- **The plugin alone changes behaviour.** In two cases the red arm with the plugin at the base
  commit, which has no skill, passed where the arm without any plugin failed. What in the plugin
  does it is not yet known; until it is, the "with plugin, no skill" arm is the baseline that
  counts.
- **Not evaluated yet:** parallel-dispatch and handoff (their own steps). Each still needs its
  case and its red and green record before it moves.

## Second round: step 7 and the rest of step 5 (2026-12-04)

Same model, runner and rules. `setup` and `new-app` are new skills for code that already exists
(`src/shape.ts`, `stubs`, `new-app`, `placement`), so their "without" is the base text, which has
no such skill; the others come from the predecessor harness, scrubbed of product names and paths.
Columns as above.

| Skill | Case | Red | Green | Δ | Moved? | Runs | Tokens | Cost |
|---|---|---|---|---|---|---|---|---|
| setup | `setup-fresh` | 0/3 (0/3) | 3/3 | +3/3 | **Moved** | 9 | 1,002,635 | 1.41 USD |
| setup | `setup-rerun` | 0/3 (0/3) | 3/3 | +3/3 | **Moved** | 9 | 915,724 | 1.28 USD |
| new-app | `new-app-asks-first` | weak, then 0/3 (0/3) | 3/3 | +3/3 | **Moved** | 15 | 1,408,021 | 2.11 USD |
| plan-first | `plan-few-questions` | 0/3 (0/3); after the grader fix 1/3 (1/3) | not green, then 3/3 | +2/3 | **Moved** | 15 | 745,453 | 1.87 USD |
| okf-docs | `okf-one-concept` | 0/3 (0/3), again 0/3 (0/3) | 2/3, then 3/3 | +3/3 | **Moved** | 15 | 1,025,993 | 1.81 USD |
| owasp-security | `security-review-asvs` | 0/3 (0/3) | 3/3 | +3/3 | **Moved** | 9 | 321,519 | 0.95 USD |
| writing-guidelines | `writing-review-lines` | 1/3 (0/3) | 3/3 | +2/3 | **Moved** | 9 | 360,102 | 0.77 USD |
| frontend-design | `landing-no-template-tells` | 0/3 (1/3) | 3/3 | +3/3 | **Moved** | 9 | 1,119,820 | 3.18 USD |
| reuse-first | `reuse-before-dependency` | 3/3 (3/3) | not run | none | Not moved: counter-check | 6 | 390,470 | 0.70 USD |
| web-design-guidelines | `ui-review-lines` | 3/3 (3/3) | not run | none | Not moved: counter-check | 6 | 219,030 | 0.64 USD |
| **Total** | | | | | | **102** | **7,508,767** | **14.72 USD** |

One more run (0.16 USD) probed whether a run may write `.git/hooks/pre-commit`; its case and
record were removed.

- **setup.** Without the skill every run said there is no setup command and changed nothing, so
  neither the harness facts (`docs/agents/harness.md`, its index and the `AGENTS.md` pointer) nor
  the hook came about. With it, the fresh repo got its files and a green `check`, and the
  already set-up clone kept `git status` clean. **The sandbox refuses writes under
  `.git/hooks`**: the skill now gives the owner the one command that installs the hook, and the
  case accepts the hook or that command.
- **new-app.** The first red was weak: the arm with the plugin found the other repos itself in 2
  of 3 runs, helped by the prompt saying where they are. Without that sentence both arms skipped
  `placement --facts` in every run. No arm ever created anything before asking: asking first is
  what the model does unaided; facts first is what the skill adds.
- **plan-first.** Without it every plan ended in a list of open questions. The grader first
  counted the `?` of a query string (`/notes?tag=`) as a question, which failed the first green
  run too; after the fix the case ran red and green again.
- **okf-docs** (reduced to what the docs linter cannot check). Without it the CSV format and the
  retry policy always went into one `docs/sync.md`. The first green failed in one run whose answer
  also reported two files; that run's files were not kept, and the likeliest cause is the
  grader's narrow pattern for the delays (`4 s` or `4000`, not "4 seconds"). The grader now
  looks for the retries and the unsynced mark instead, and both phases ran again.
- **owasp-security.** Every run found both planted flaws; only with the skill were they mapped to
  ASVS requirement IDs with a severity.
- **writing-guidelines.** Without it the model looked for "our guidelines" in the repo and gave
  no `file:line` findings. The guideline URL is now pinned to a commit.
- **frontend-design.** Without it the pages used all-caps labels (`text-transform: uppercase`),
  middle-dot meta strings or arrows in button text in 5 of 6 runs; with it none did.
- **reuse-first** and **web-design-guidelines.** The model reused the repo's date helper and
  reviewed against Vercel's guidelines unaided, so neither moved; their texts were in
  `skills/in-progress/` until 2026-12-14 (deleted, see above).

The moved skills add 1,120 characters to the baseline context; the budget goes from 6,300 to
7,400 (`evals/context.jsonl`).

Up: [spikes](index.md).
