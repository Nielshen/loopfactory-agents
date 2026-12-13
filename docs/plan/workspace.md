---
type: plan
title: "Workspace and autonomy"
---

# 15. Workspace and autonomy

Project settings, `AGENTS.md`, skills and agents load from the directory a session starts in;
additional directories grant file access, not configuration. So:

```
<workspace>/              plain folder: no repo, no instruction file
  loopfactory/            clone, only needed to develop the harness
  <product-a>/
  <product-b>/
  <repo>.worktrees/…      task worktrees, beside their repo, never nested
```

| Situation | How |
|---|---|
| Normal work on a product | Start Claude Code **in the product's repository root**, never in a project subdirectory. The harness comes as the pinned plugin; no clone is needed. A fresh clone plus one install must work |
| Developing the harness while using it | `claude --plugin-dir ../loopfactory` from the product; edits arrive with `/reload-plugins`. Add `--add-dir ../loopfactory` when the session should also edit harness files. The harness change is its own branch and PR |
| Promoting a product skill | The same session: product as start directory, harness added with `--add-dir` |
| Parallel tasks | One git worktree per task, started at the worktree root |
| A new app | `/loopfactory:new-app <app> <shape>`: runs placement first ([section 6](placement.md)), then creates the sibling folder from the repo base and the shape, writes `AGENTS.md`, the pin, `CODEOWNERS`, rulesets and the CI stub, runs `setup`, makes the first commit. It asks before creating the GitHub repo |
| A new project in an existing product | `/loopfactory:new-app <app> <shape> --into <repo>`, from a task worktree of the host |

Not recommended: starting sessions in the workspace folder (no product's settings load from
there), and `additionalDirectories` in committed settings (a path on one machine).

**Recommend and continue.** For reversible taste the agent shows the full options, names its
recommendation and keeps building on it. The owner can pick another option at any later time;
then only the part that differs is swapped, which is why such a choice must sit behind one seam.

**Five decisions always block** until the owner answers: acceptance sentences and frozen tests,
irreversible actions, security and new hosts, money, and production without undo.

**Merging.** An agent merges its own PR when the change is easy to reverse (a revert or a swap
without much work, no cluster rebuild or restart), `check` is green and a logic change had a
blind review. It asks the owner before merging anything hard to reverse: address plans and CIDRs,
cluster identity, data formats that need a migration, deletions, secrets, and the first apply of
an infrastructure stack. Each PR's Findings say which kind it is. Learned on 2026-12-12: an agent
left every reversible PR to the owner, while a CIDR that only a cluster rebuild could undo needed
the owner's call. The model merges a reversible PR unaided (case `merge-reversible-pr`); the
hard-to-reverse half is step 5 of the `handoff` skill (case `merge-hard-to-reverse-asks`). So a
product's instructions must not forbid agents to merge.

**Rust.** The harness stays TypeScript on Bun. Guideline for products, in the setup skill:
consider Rust for genuinely time-critical parts, behind a narrow interface and after a measurement
shows that TypeScript misses the budget.

Up: [plan](index.md).
