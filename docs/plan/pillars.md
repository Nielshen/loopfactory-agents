---
type: plan
title: "Pillars"
---

# 2. Pillars

1. **Test-driven loop.** Acceptance sentences become failing tests first; the agent iterates until
   they pass ([section 7](tdd-loop.md)).
2. **Evals as tests for prompts.** A skill or agent text changes only after an eval case has failed
   on the old text, and merges only when the case passes three runs of three on the new text
   ([section 9](evals.md)).
3. **Self-improvement, including removal.** The harness measures normal work and its own use,
   proposes changes as small PRs, and proposes deleting what is unused or no longer needed
   ([section 10](self-improvement.md)).

Three rules hold everywhere:

- **Not too lean.** No function of the predecessor harness is dropped without a measured reason
  ([section 18](build/index.md) lists each one with its new place).
- **Enforced, not written down.** A rule that a tool can check lives in that tool's config. `check`
  is red locally and in CI for the same reasons; server-side rules cover what a local check cannot;
  local hooks are the exception ([ADR 0005](../decisions/0005-enforcement-check-and-rulesets.md)).
- **Inherit, not copy.** Every shared piece is referenced from the harness at one pinned tag
  ([section 5](inheritance.md)).

Kept from the predecessor: `AGENTS.md` as the single instruction file, the Agent Skills format,
frozen acceptance sentences, independent tests, blind review, and lessons promoted to the strongest
layer that can hold them.

## Prior art

Two widely used skill packs were read through the GitHub API on 2026-12-02.

| Source | Adopted | Not adopted |
|---|---|---|
| [mattpocock/skills](https://github.com/mattpocock/skills) | The plugin as a read-only, self-updating bundle. A setup skill that runs once, explores the repo and writes repo facts into `docs/agents/*.md` with a pointer block in `AGENTS.md`. Only skills that produce wrong output without those facts name the setup skill. A skill composes another by name ("Call the Skill tool with `x`"), never by file path. Mechanical findings become checks, judgement goes to the reviewer. A frontmatter check in CI | Changesets and a release workflow (one maintainer: a tag and the plugin version are enough). Per-tool manifests (later). The absence of behaviour evals |
| [obra/superpowers](https://github.com/obra/superpowers) | A skill owns its helper scripts and role prompts in its own folder. Skill bodies describe actions, never tool names; one mapping file per tool. A `description` says only when to use the skill, never its workflow. Before writing a skill, watch an agent fail without it. A diagnosis skill whose every finding cites `path:line` and whose every number comes from a transcript or a command. User instructions outrank skills. Live evals of whole sessions, kept apart from PR checks | Session-start injection of a meta skill (it costs context in every session). Many tool manifests |

Up: [plan](index.md).
