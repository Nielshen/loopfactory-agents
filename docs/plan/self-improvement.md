---
type: plan
title: "Pillar: self-improvement and pruning"
---

# 10. Pillar: self-improvement and pruning

No benchmark, no service, no database. Two commands read what exists.

**`loopfactory metrics`** prints a table for a date range:

| Number | Source | Convention needed |
|---|---|---|
| Review rounds per PR | `gh`: GitHub reviews by others; and the session transcripts on this machine: each `Agent` call of a reviewer (`reviewer`, `<plugin>:reviewer`) whose session sat on the PR's branch in its repo, since reviews usually run as subagents. Reviews with no commit between them are one round. Also the commits after the first review | none; a review run from a session on another branch, or on another machine, is not seen |
| Escaped defects per cause | Merged `fix:` PRs | A `Caused-by: #123` line in the fix PR (`Caused-by: unknown` when no PR is to blame), checked by `check` |
| Tokens per task | Claude Code session transcripts on this machine, matched by branch | none; "unknown" where missing |
| Prompt-cache hit rate per repo, day, session and agent type | The usage fields of the same transcripts: cache read against cache write and uncached input | none |
| Recommendation taken | The PR's Findings section | Each owner decision carries `recommended: A`, `chosen: A` |

**`loopfactory usage`** counts how often each part of the harness is used, from the Claude Code
session transcripts on the machine:

| Counted | Read from the transcript |
|---|---|
| Skills | `Skill` tool calls, by the `skill` input |
| Agents | `Agent` tool calls, by agent type |
| Commands | Slash commands typed by the user |
| MCP tools | Tool calls named `mcp__<server>__<tool>`, per server and tool |
| CLI verbs | `Bash` calls whose command starts `loopfactory <verb>` or a script that maps to it |

It prints counts per item, per repo and per 30-day window, and never any transcript text. Because
old transcripts may be deleted, each run appends the daily counts to a file in the user's state
directory, outside every repo; only numbers from it are quoted in a PR. CLI verbs that run only in
CI are named in `harness.config.ts` and exempt.

**Why prune.** An unused skill still costs context in every session through its description, an
unused agent through its listing, an unused MCP server through all its tool schemas. And a rule the
model no longer needs is noise that can steer it wrong.

**Baseline context has a budget.** `loopfactory context` prints what a session costs before the
first prompt: every skill's name and description, every agent's listing, every command, and the
`AGENTS.md` files of the repo, one line per item, largest first, with a total. It is pure code: it
reads the files that are loaded into every session and counts their characters, shown also as
estimated tokens. `--record` appends date, harness tag and total to `evals/context.jsonl`. The
budget is one number in `harness.config.ts` (`contextBudget`); the rule `context-budget` in `check`
is red when the total is above it. The harness measures itself with the plugin plus the
`AGENTS.md` of a fixture app; a product measures the plugin at its pin plus its own skills and
`AGENTS.md`. Raising the budget is a one-line diff the owner reviews, so every new skill, agent
and description pays against a visible number. The self-check quotes the total against the
previous range. Built in [step 5b](build/step-05b-context-budget.md), directly after the first
skills ship.

**The deletion rule**, applied by `/loopfactory:unslop` (defaults, reversible):

| Finding | Action |
|---|---|
| The item's case passes without it (ablation shows Δ = 0) | Removal PR, regardless of how often it is used |
| Not used for 30 days (in a repo with sessions on at least 10 of those days, and shipped for at least 30) | Removal PR |
| Rarely or never used, **but** tagged `insurance` with a reason (the failure is rare and costly: untrusted content, the release flow, data loss) | Stays. Listed once per self-check as "insurance, n uses" |
| An MCP server or tool of the product with no call in 30 days | PR against the product's `.mcp.json` |
| A CLI verb with no call in 30 days, shipped for at least 30 and run by no workflow (`loopfactory unslop` lists it; `src/unslop/verbs.ts`) | Removal PR for the verb and its module |

"Unused" alone leads to a removal PR even when the case would fail without the item; only an
explicit `insurance` tag with a reason exempts it. The owner can decline a removal PR by adding
that tag.

**On every new model** the owner or the release step runs `loopfactory unslop --model <id>`
directly: it runs the full suite with and without the plugin on it (`eval ablation --all`) and
lists each case on the pinned and the new model, marking what passes without help for removal,
with its record. It is code, so the skill carries no instructions for it (see the
[process-skills spike](../spikes/process-skills.md#unslop-new-model-retired)). The pin moves only
when the suite with the plugin is green on the new model.

**Session mining.** `loopfactory unslop` also mines the owner's transcripts on this machine for
repeated corrections (the owner restating or correcting the same instruction across sessions, and
reverts) and inefficiency loops (a failing command run again unchanged, one file read five times or
more, a tool call that waited five minutes or more). A pattern counts when it shows up in two
sessions or more; the output holds its name (two letter-only words, a command head or a file's
base name) and counts, never transcript text, a path or an argument. Two words can still be a
name or a word-only secret, so the output stays on the machine; a draft paraphrases. A pattern the owner confirms becomes a lesson: an issue draft whose fix
starts with an eval case.

**`/loopfactory:unslop`**, the regular cycle that keeps the harness lean
([principles](principles.md)), run when the owner asks, combines: Claude Code's prompt
audit over `AGENTS.md`, skills and agents; the unpromoted lessons, each with a proposed
destination; the metrics table against the previous range; `evals/history.jsonl`; the usage
table; and the `context` total against its budget. Every finding cites a file and line or a PR, and every number comes from a command. Output:
the full list of removal candidates, the patterns, and at most three proposals as small PRs against
the harness or the product, each with the number it should move. An improvement proposal starts
with its eval case; a removal proposal carries its ablation or usage record. A proposal whose
number did not move by the next run is listed for removal. Old against new text of a skill is not
compared here: that is prompt-TDD's red and green ([section 9](evals.md)). Unslop changes nothing
by itself.

**Lesson → rule.** A lesson that names no rule changes nothing, so each `Lesson:` line of a
handoff names the rule that holds it, or the reason no rule can, and each file in `docs/lessons/`
does the same in its frontmatter; `check` refuses a lesson without either, and a lesson whose rule
was deleted. `loopfactory lessons --open` lists the rules whose pull request is not merged yet.
The [lessons spec](../specs/lessons.md) has the format.

**Unused code** is the code-side twin: knip runs in `check` ([section 4.1](coding-standards.md#41-tools)), because agents leave
dead code behind.

Up: [plan](index.md).
