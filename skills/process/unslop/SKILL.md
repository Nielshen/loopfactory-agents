---
name: unslop
description: A self-check of the harness that finds what to remove and what keeps going wrong.
disable-model-invocation: true
---

# Unslop

Unslop keeps the harness lean: it finds what to remove and what keeps going wrong. It reads and
proposes; it changes nothing by itself (no file, commit, pull request or issue).

## Read

1. `loopfactory unslop`: removal candidates, insurance and session patterns.
2. `loopfactory metrics` and `loopfactory context`, the unpromoted lessons in `docs/lessons/`, and
   `AGENTS.md`, the skills and the agents for contradictions and duplicates.

Also a removal candidate: an MCP server or tool, or a CLI verb not in the CI list of
`harness.config.ts`, with no call in `loopfactory usage` for 30 days; and an earlier proposal whose
number did not move. Old against new text of a skill is prompt-TDD's red and
green (`docs/plan/evals.md`), not part of unslop.

Patterns come from the owner's transcripts on this machine. Quote only their names and counts
and paraphrase them in a few words; never open or quote a transcript.

## Output, in this order

1. `## Removal candidates`: every one, as a list item, with its record as printed.
2. `## Insurance`: each as "`<name>`: insurance, n uses".
3. `## Patterns`: each with its counts and a short paraphrase.
4. `## Proposals`: at most three, numbered, most valuable first. Each one is one small pull
   request: the change, the number it should move, and **in the same item** the file it changes
   as `path:line` plus its evidence (`evals/history.jsonl:5`, a lesson's `path:line`, `#n`, or the
   `loopfactory` command whose output holds the number). A removal carries its record.
   When there are patterns, one proposal turns the strongest into a lesson and shows, inside the
   item, its issue draft for `docs/issues/<slug>.md` (frontmatter `type: Issue`, `id`, `title`)
   whose first task is an eval case that reproduces the pattern, then the fix (a skill, an
   `AGENTS.md` line, a check, or a removal). Cite the file the fix changes as `path:line`; the
   draft does not exist yet, so name it without a line. Write it only when the owner confirms; it
   reaches GitHub through its merged pull request and `loopfactory issues sync`, never
   `gh issue create`.
