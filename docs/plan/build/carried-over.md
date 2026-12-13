---
type: plan
title: "Carried-over functions"
---

# Carried-over functions

Until a step lands, the first two apps keep their own scripts, so nothing is missing at any time.

| Function of the predecessor | Place in loopfactory | Step |
|---|---|---|
| Instruction-file rules (branch policy, stop conditions, context rules) | Generic rules in skills; the product's file from the shape, filled by `setup` | 5, 7 |
| Style rules written as prose | Dropped as prose: the shared config enforces them | 2a |
| Four agents | `agents/` | 6 |
| Generated per-tool copies of agents and skills | Dropped: the plugin is the single copy | later |
| Process skills | `skills/process/`, each after its baseline | 5 |
| Docs conventions skill | Checkable part enforced by the docs linter; the skill keeps what a linter cannot see | 2a, 5 |
| Lint, compiler and formatter configs | Exported and extended ([section 4](../coding-standards.md)) | 2a, 7 |
| CI workflows, dependency-update config | Reusable workflow and preset | 1, 7 |
| PR template, findings grouped by decider, risk assessment | Generated template; `code-review` and `handoff` skills | 5, 7 |
| Handoff in the PR body, line provenance, PR-body gate | `handoff`, rules in `check` | 10 |
| Pinned worktrees, branch guard | `worktree`; branch rule in `check`, `main` by ruleset | 2a, 9 |
| Slots for heavy, test and performance runs | `slot`, machine-wide | 9 |
| Restack, stack merge, sweep, affected tests | `stack`, `sweep`, `check --changed` | 10 |
| Acceptance runner, frozen suites, reusable test worlds | Runner and freeze rule in the harness; suites in the product | 11 |
| Guard hook before a frozen acceptance file is edited | Code-owner review on `acceptance/` plus a `check` notice | 2a, 11 |
| Taste and look review app, acceptance videos | `review`, `look-review`; uploads stay a product adapter | 11 |
| Consistency audit, lessons | Folded into `selfcheck`; lessons stay in the product's `docs/lessons/` | 12 |
| Blast radius, architecture map, mutation runner, ratchets, issue-as-code | Harness tools | 13 |
| Repo setup script (labels, merge settings) | `rulesets apply`, run by `new-app` and `setup` | 1, 7 |
| Local hooks (branch, push, commit message, index refresh) | Dropped as hooks; only the secret scan stays | 2a |
| Commit-message linter | The PR-title rule in `check` | 2a |
| Worker report shape | `worker-report` skill, capped at 200 words; reviewer capped at 400 | 5, 6 |
| MCP servers a product uses | Stay in the product; counted by `usage` | 4 |
| Product-specific tools | Stay in the product unchanged | none |

Up: [build plan](index.md).
