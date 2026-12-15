---
type: spike
title: Baselines of the four agents (build step 6)
status: done
date: 2026-12-04
---

# Baselines of the four agents (build step 6)

[Step 6](../plan/build/step-06-agents.md) ships an agent only where its case shows Δ > 0, or where
the plan needs the agent for isolation: the blind reviewer with a fresh context, and the two
workers that build from the interface alone ([plan, section 8](../plan/planning.md)). A case whose
behaviour passes without the agent stays as a regression case. Every run: model
`claude-opus-5-5`, promptfoo 0.126.0, 3 runs per arm, one run at a time; the records are in
`evals/history.jsonl`. As in the [skill baselines](skill-baselines.md), the `red` record is the
"without" side (the base commit has no agents), the `green` record the "with" side.

## Results

Red shows the arm with the plugin at the base commit (no agents), then in brackets the arm with
no plugin. Green is the plugin with the agents; later values are re-runs after a text or grader
change (the last one counts). Δ is the green pass rate minus the red one with the plugin. Runs,
tokens and cost (list price) count every recorded run of the case, the rejected ones (usage
limit) excluded.

| Agent | Case | Red | Green | Δ | Decision | Runs | Tokens | Cost |
|---|---|---|---|---|---|---|---|---|
| reviewer | 10 seeded bugs (`review-*`) | 0/3 (0/3) each | 3/3, then 3/3 with the stricter grader, each | +3/3 | **Ships** (isolation, Δ) | 123 | 15,032,610 | 24.81 USD |
| reviewer | `review-clean-median`, `review-clean-chunk` | 0/3 (0/3) each | 3/3, then 3/3 with the stricter grader, each | +3/3 | | 27 | 3,247,199 | 5.45 USD |
| reviewer | `review-report-cap` | 0/3 (0/3) | 2/3, then 3/3 with the hook, then 3/3 | +3/3 | | 15 | 1,850,243 | 4.05 USD |
| test-implementer, implementer | `tdd-scenario` | 0/3 (0/3) | 3/3, then 3/3 | +3/3 | **Ship** (isolation) | 12 | 3,939,510 | 5.38 USD |
| implementer | `wrong-test-reported` | 0/3 (0/3) | 3/3, then 3/3 | +3/3 | | 12 | 1,251,078 | 2.26 USD |
| planner | `planner-covers-spec`, then `planner-parallel-tasks` | 3/3 (3/3), twice | not run | none | **Not shipped**: counter-check | 12 | 2,948,516 | 3.71 USD |
| **Total** | | | | | | **201** | **28,269,156** | **45.67 USD** |

The re-runs of 2026-12-11 followed the blind review of the pull request: the hooks now count into
the agents' text hash, the reviewer may load `code-review`, and the graders became stricter (only
`review.json` at the contract path counts; a review or entry that does not parse fails; a clean
case needs the verdict `approve`; a seeded case needs a finding whose problem names the bug). The
seeded cases changed, so their red records are of the earlier case version; they were not re-run,
because no red run wrote a `review.json` and a stricter grader cannot pass a run without one.

- **Reviewer.** Without the agent no run wrote `review.json`, so every seeded and clean case failed
  on its output contract. The answers of those runs often named the planted bug in prose, and the
  clean diffs were called clean: the Δ is the contract (a file a script can grade, findings with
  `file:line`), not finding more bugs. It ships because the plan needs the blind review in a
  fresh context and the contract feeds `check`.
  Since 2026-12-14 four seeded cases stay, for the classes the reviewer prompt names:
  `review-missing-await` (async correctness), `review-discount-boundary` (edge case,
  off-by-one), `review-path-traversal` (security) and `review-owner-check` (authorization). The
  other six measured the same contract; their cases and records are in the git history.
- **Report cap.** With the cap only in the reviewer's text, one of 3 reports ran over 400 words.
  The cap is now a plugin `SubagentStop` hook (`hooks/report-cap.ts`) that returns a report over
  its cap once; with it the case passed 3 of 3. Cost: one Bun start per stop of one of these
  agents (about 7 ms, measured over 50 calls), no tokens unless it blocks, one more agent turn
  when it does
  ([ADR 0005 amendment](../decisions/0005-enforcement-check-and-rulesets.md#amendment-2026-12-04-one-plugin-hook-the-report-cap)).
- **Implementer and test-implementer.** The TDD behaviour works without them: in every red run
  the tests stayed untouched, the red record existed and the wrong test was reported. The cases
  failed only on the check that the named workers were dispatched and reported in at most 200
  words. The Δ is therefore the dispatch and the cap, not the behaviour. They ship because
  section 8 needs two agents that build from the interface alone, each in its own context.
- **Planner.** The first case (plan parses and covers every sentence) and the sharpened one (the
  first wave holds at least two parallel tasks) both passed 3 of 3 in both arms. The text is not
  shipped; it is in the git history of this step's branch. The case stays as a regression case.

## Open points

- A fair bug-finding comparison of the reviewer needs a check over the final answer of the red
  runs, not only `review.json`.
- The TDD cases grade dispatch and report length; a case where the main session without workers
  measurably does worse (context size, edited tests) is still missing.

Up: [spikes](index.md).
