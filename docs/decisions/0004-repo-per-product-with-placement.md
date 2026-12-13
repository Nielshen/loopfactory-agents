---
type: decision
title: One repo per product, with a placement step
status: accepted
date: 2026-12-02
---

# 0004. One repo per product, with a placement step

## Context

One monorepo for all apps would give atomic changes and shared config packages. The question was
whether that outweighs its costs for unrelated apps built by one person with many parallel agent
sessions.

## Decision

One repo per **product**. A product repo may hold several projects as workspaces. Before a new app
is created, a placement step compares it with the existing repos and recommends "own repo" (the
default) or "project in an existing repo" (`new-app --into <repo>`); the owner confirms.

The rule:

- **Hard gates.** The data and secrets boundary: a repo with private data is never a host, and
  private data never shares a repo with code that may go public. The stack fits the host's
  install.
- **Strong reasons** (one needed): shared source that changes together, or the same product.
- **Costs to weigh, not gates.** A visibility difference (a project can be split out with its
  history later, at the price of the extraction and a scrub of that path's history), an own
  release rhythm, added worktree size.
- **Not reasons.** Same stack, same owner, same shape, shared lint config.

Shared code has three tiers: a best practice for apps in general goes into the harness; code
specific to one app stays in its product repo; the few things two repos share go into their own
small package repo, pinned by tag in both, and only once a second consumer exists.

## Reasons

1. **Claude Code configures per repository root.** One root instruction file, one settings file
   with the plugin pin, permissions and MCP list, and one skill tree apply to everything in the
   repo, including every task worktree. Unrelated apps would share all of it.
2. **Worktree size on a CPU-bound laptop.** Every task worktree carries the whole repo and its
   whole install, and that cost multiplies with parallel tasks.

Further: rulesets and required checks are per repository, and a path-filtered workflow cannot be a
required check; each product keeps its own tags, release rhythm, issues and blast radius.

## Consequences

- `harness.config.ts` gains a `product` block and a `projects` list; shapes split into repo pieces
  and project pieces; `check --changed` maps a diff to projects.
- Sessions start at the repository root, never in a project subdirectory.
- Slots lock machine-wide, outside every repo, because several repos share one machine.
- The facts about private repos stay on the machine; a public repo's record names only public
  repos.

Details: [plan, section 6](../plan/placement.md).
