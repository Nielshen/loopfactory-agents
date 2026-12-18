# loopfactory build plan

loopfactory is one repo that is a Claude Code plugin: skills, four thin agents, the command line
tool `bin/loopfactory`, shared lint, format and TypeScript configs, and an eval suite. This plan
says how it is built. It is split so that a reader loads only the part a task needs: one file per
section, one file per build step. Steps 1, 2a, 2b, 3 and 4 are built; facts about outside tools
were read from their docs on 2026-12-02, and [section 20](unverified.md) lists what is still
unverified and which build step checks it.

The main decisions are recorded as short ADRs in [decisions](../decisions/index.md). The lint rules
have their own behaviour spec in [specs/lint-rules.md](../specs/lint-rules.md).

## Pillars

1. **Test-driven loop.** Acceptance sentences become failing tests first; the agent iterates until
   they pass ([section 7](tdd-loop.md)).
2. **Evals as tests for prompts.** A skill or agent text changes only after an eval case has failed
   on the old text ([section 9](evals.md)).
3. **Self-improvement, including removal.** The harness measures normal work and its own use and
   proposes changes and deletions as small PRs ([section 10](self-improvement.md)).

The three rules that hold everywhere are in [section 2](pillars.md). Above them, one principle:
mega lean ([principles](principles.md)): no new skill, hook or rule without a real failure and an
eval showing it helps; remove what the model no longer needs.

## Parts

- [1. What it is](what-it-is.md): the plugin with its CLI, and who uses it first.
- [2. Pillars](pillars.md): the three pillars in full, the three rules that hold everywhere, and prior art.
- [3. Layout](layout.md): the repo layout of the harness and of a product, the one `check`, and the OKF docs
  linter.
- [4. Coding standards](coding-standards.md): lint, format and compiler tools, the exported configs, baselines and
  loosening.
- [5. Inheritance](inheritance.md): how a product references every shared piece at one pinned tag.
- [6. Placement: repo per product](placement.md): the rule, the placement step and `new-app --into`.
- [7. Pillar: the test-driven loop](tdd-loop.md): sentences become red tests, the loop runs to green, tests
  stay fixed.
- [8. Planning and parallel work](planning.md): the plan file, `plan check`, stacks, parallel workers,
  slots and short agent reports.
- [9. Pillar: evals are TDD for prompts](evals.md): the cycle, the suite, when it runs, the runner and the
  case format.
- [10. Pillar: self-improvement and pruning](self-improvement.md): metrics, usage counts, the baseline
  context budget, the deletion rule and the self-check.
- [11. Harness skills, product skills and domain skills](skills.md): extend, override, promote.
- [12. Domain skills](domain-skills.md): what a domain skill is and which ones ship first.
- [13. Open source](open-source.md): private first, the scrub review and what going public needs.
- [14. Security: untrusted contributions and prompt injection](security.md): the threats and their enforcement,
  the open decision on agents and merging, and the rule for secrets.
- [15. Workspace and autonomy](workspace.md): what an agent session may reach and do.
- [16. Platform and deploy](platform.md): prescribed tools, provider slots, the deploy contract, constructs;
  built after v0.1.0.
- [17. Security rule catalog](security-rules.md): one file per rule, three enforcement targets, Kyverno.
- [18. Build plan](build/index.md): the build steps, one file each, with done-criteria, tests and
  eval cases; and the carried-over functions.
- [19. Later, not now](later.md): what is deliberately not built now, and what was dropped.
- [20. Unverified](unverified.md): facts read from docs and not yet run, each with the step that settles it.

Up: [docs](../index.md).
