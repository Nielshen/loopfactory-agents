---
type: plan
title: "Later, not now"
---

# 19. Later, not now

- Variants in parallel worktrees with a comparison view.
- One evidence layout for Android and services; the web path comes with [step 11](build/step-11-acceptance-review.md).
- Other agent tools: headless launch, per-tool manifests. The eval cases already run on other
  agents by switching the provider; nothing else is prepared.
- Exporting the cases as Harbor tasks, once a case needs a container or a public benchmark is
  wanted.
- Platform and deploy: the `platform` and `service` shapes, the constructs, the security rule
  catalog and the capabilities (sections [16](platform.md) and [17](security-rules.md), steps [16](build/step-16-deploy-checks.md) to [21](build/step-21-capabilities.md)).
- More shapes (`expo-android`, a Rust library beside `rust-wasm`), an npm release, the official marketplace.
- `placement extract` for splitting a project out of its host.
- A closed set for the crates of a `rust-wasm` workspace (H5 review, 2026-12-18): `crate-layers`
  reads each non-component crate's full transitive dependency set from `cargo metadata` and
  holds it to a per-layer allow-list in `rust.layers`. That replaces the open `bans.deny` list of
  carriers in `deny.toml`, which only names crates and needed a new entry for each variant a
  review found (`wstd`, `wasi`, `wit-bindgen-rt`, `hyper`, …).
- A task cache (for example Turborepo) inside a product, only if a product's `check --changed`
  time shows the need. A shared package repo, only at the second consumer.
- A weekly news radar as a self-check input.
- Prompt-cache efficiency (owner idea, 2026-12-03): `loopfactory metrics` measures the hit rate
  ([section 10](self-improvement.md)); a first count on 2026-12-03: main session 99 % read,
  subagents 97 %, so the target is keeping it there, not a rescue. Still open: the self-check flags
  a drop and names its cause; skills and agent briefs put stable text first and variable parts
  last, and nothing time-stamped or per-run sits in `AGENTS.md`, skill descriptions or agent
  prompts. A rule only goes in with a measured effect on the rate.
- Known gaps of the run guard (review of #62): a download still reaches a shell or an interpreter
  through a group or subshell (`{ curl …; } | sh`, `(curl …) | sh`, `curl … | (sh)`), an
  interpreter's own forms (`python3 -c "$(curl …)"`, `bun -e "$(curl …)"`, `python3 <(curl …)`,
  `node <(curl …)`, `curl … | bun run -`), a here-string (`bash <<< "$(curl …)"`), a variable
  (`X=$(curl …); eval "$X"` or `sh -c "$X"`), and `curl … |` before `xargs -0 sh -c`,
  `source /dev/stdin`, `fish` or `busybox sh`. The guard stops slips; close one when it happens.
- The `stubs` rule reads only `bunfig.toml`: a repository's `.npmrc`, or a `.env` that gives
  `$NPM_TOKEN` another name, still sends the token to another host during `bun install`.
- To evaluate (owner idea, 2026-12-03): a fresh context per task and a few hooks that force a
  step after certain tasks. Candidates: a `Stop` hook that blocks ending a turn while `check` is
  red or the PR handoff is missing (runs once per turn, so cheap); a `PostToolUse` hook on
  commits or on edits under `skills/` and `agents/` that runs the matching cheap check; a
  command that writes the handoff and then recommends `/clear` before the next task (Claude
  cannot run `/clear` itself; subagents already start fresh). Each candidate goes in only with
  an eval case that shows it helps and a measured cost per turn, because local hooks made the
  previous harness slow. The first one that passed this bar is the report-cap hook on
  `SubagentStop` ([step 6](build/step-06-agents.md), the
  [ADR 0005 amendment](../decisions/0005-enforcement-check-and-rulesets.md#amendment-2026-12-04-one-plugin-hook-the-report-cap)).

Dropped: an own benchmark, per-tool agent sync, local hooks except the secret scan, the report cap and the secret guard, every money
cap, an MCP server of the harness, one monorepo for all apps, a rule that forces a fixed local
alias for chosen imports.

Up: [plan](index.md).
