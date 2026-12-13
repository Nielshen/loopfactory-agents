---
type: plan
title: "Principles: mega lean"
---

# Principles: mega lean

**The lean rule.** No new skill, hook or rule without a real failure and an eval showing it helps;
remove what the model no longer needs. A real failure is a lesson, an escaped defect or a pattern
that `/loopfactory:unslop` found; the eval is the red and green record of [section 9](evals.md);
the removal is the deletion rule of [section 10](self-improvement.md), run by the regular unslop
cycle and on every new model.

The practices below follow poteto (Lauren Tan, React compiler core team; the `pstack` plugin) and
Matt Pocock (`mattpocock/skills`). Read on 2026-12-12.

| # | Practice | Source |
|---|---|---|
| 1 | Add a skill or a check only when the same failure shows up twice | [pstack: make it yours](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/09-make-it-yours.md) |
| 2 | Fix in this order: architecture, then types, lint and CI, then tests; a written rule comes last, because nothing fails when an agent skips it | same |
| 3 | Delete prose that a check already enforces; never keep it beside the check | [pstack: no-prose](https://github.com/cursor/plugins/blob/main/pstack/skills/no-prose/SKILL.md) |
| 4 | Prune what is left with an ablation against a prune rule fixed in advance, and delete what fails it | same |
| 5 | When in doubt, delete; keep only prose that changes a decision | [pstack: authoring a skill](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/authoring-a-skill.md) |
| 6 | Test a skill edit blind: the eval prompt reads like an organic user request, and grading comes from the transcript, not a self-report | [pstack: eval](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/eval.md) |
| 7 | Fix a misbehaving skill in its own pull request, not mid-task | [pstack: make it yours](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/09-make-it-yours.md) |
| 8 | Skills are small, easy to adapt and composable; one skill calls another through the Skill tool, not a file path | [mattpocock/skills](https://github.com/mattpocock/skills/blob/main/README.md), [invocation](https://github.com/mattpocock/skills/blob/main/.agents/invocation.md) |
| 9 | Deleting is the default fix: a line the model already obeys costs context and says nothing; delete whole sentences | [writing-for-agents](https://github.com/mattpocock/skills/blob/main/skills/productivity/writing-for-agents/SKILL.md) |
| 10 | Do not restate the environment (scripts, config, layout) that one lookup finds | same |
| 11 | A skill only the owner fires is user-invoked and costs no context; trigger wording belongs only in model-invoked descriptions | [skill mechanics](https://github.com/mattpocock/skills/blob/main/skills/productivity/writing-for-agents/SKILL-MECHANICS.md) |
| 12 | `AGENTS.md` stays as small as possible: capabilities and pointers, not file paths, never generated | [A complete guide to AGENTS.md](https://www.aihero.dev/a-complete-guide-to-agents-md) |

Up: [plan](index.md).
