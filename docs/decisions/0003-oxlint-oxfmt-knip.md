---
type: decision
title: Oxlint, oxfmt and knip as the code tools
status: accepted
date: 2026-12-02
---

# 0003. Oxlint, oxfmt and knip as the code tools

## Context

Coding standards should reach every repo as shared configuration that a tool enforces. The older
setup needed a linter with many plugins, a separate formatter with plugins, a commit-message
linter with a hook, and a second TypeScript version kept only for the linter's parser.

## Decision

- **Oxlint** with type-aware rules is the linter. The shared config is written for it alone.
- **oxfmt** is the formatter. It also sorts `package.json` and, if it can express the wanted
  grouping, imports; otherwise the own rule `import-groups` is built.
- **knip** reports unused files, exports and dependencies as a rule in `check`.
- **TypeScript 7 only.** The commit-message linter is replaced by a PR-title rule in `check`.
- Own rules live in one Oxlint JS plugin, specified in
  [specs/lint-rules.md](../specs/lint-rules.md).
- Rule choices: the strict type rules are on from the first release; `switch` and `enum` are
  banned; step-down order holds for functions and for types; `null` is banned with explicit
  loosenings. A rule that forces a fixed alias for chosen imports is not adopted.
- An existing repo adopts the rules through a baseline of counts per file and rule that may only
  shrink. A base rule is loosened only through a `loosen()` line with a reason, which `check`
  prints.

## Reasons

- One project for linter and formatter, one release rhythm, one editor extension, and far fewer
  packages per repo.
- Type-aware linting runs on the TypeScript 7 implementation, so one compiler is enough.
- Agents leave dead code behind; knip is the code-side twin of pruning unused skills.
- Strict rules are cheap in a new repo and costly to switch on later.

## Consequences

- Oxlint's JS-plugin API is alpha. If an own rule does not run there, that rule alone runs under
  ESLint as a named fallback, and the repo declares it.
- oxfmt is 0.x: it is pinned, and a bump is one reformat commit.
- Oxlint has no suppression file, so the baseline ratchet is own code in `check`.
- Nothing here was run yet. A spike in build step 2 measures speed, differing findings, the
  plugin API, import grouping and knip under Bun, and can reopen single points.

Details: [plan, section 4](../plan/coding-standards.md).
