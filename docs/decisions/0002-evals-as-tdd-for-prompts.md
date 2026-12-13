---
type: decision
title: Evals are test-driven development for prompts
status: accepted
date: 2026-12-02
---

# 0002. Evals are test-driven development for prompts

## Context

A skill or agent text is code that a model executes. Without a test, nobody knows whether a rule
changes behaviour, and rules pile up that current models no longer need.

## Decision

1. **Test first.** A skill or agent text changes only after an eval case has failed on the old
   text (red: at least 2 of 3 runs fail on a check) and passed 3 of 3 on the new text. If the case
   passes on the old text, the rule is not written. `check` enforces this from recorded runs whose
   hashes match the text and the case.
2. **Deterministic graders.** A check is a script that reads the workspace and the list of tool
   calls and exits 0 or 1: the fixture's own tests, files and patterns, tool calls and their
   order. An LLM judge is an exception that must state why no fixed check can do the job.
3. **promptfoo as runner, with a portable core.** A case is plain files (`prompt.md`,
   `fixture.sh`, `checks/*.ts`, `case.yaml`); the runner config is generated from them.
   `claude plugin eval` is the fallback and the cross-check.
4. **No money cap.** Cost is limited by counting runs and by running only the cases tagged with
   what changed. Live runs never happen on product PRs or fork PRs in CI.

## Reasons

- No ratified, tool-independent format for agent eval cases exists. promptfoo is the only
  candidate read that offers own-script graders, a fresh fixture per run, repeats, two arms and
  several agent tools behind one config.
- It is a tool's format owned by one vendor, so the substance of a case must not depend on it.
- Fixed checks give the same verdict twice; a judge does not.

## Consequences

- A half-day spike on five points decides before the runner is merged; if it fails, the fallback
  is used with the same case files and exit-code checks wait.
- Agent runs stay non-deterministic, so the model is pinned and every case runs three times.
- The records are evidence, not proof. The maintainer re-runs the full suite before a release.
- The same records drive removal: a skill whose case passes without it is proposed for deletion.

The thresholds (2 of 3 for red, 30 days unused for removal, the `insurance` tag) are defaults and
can change without a new decision. Details: plan, sections [9](../plan/evals.md) and [10](../plan/self-improvement.md).
