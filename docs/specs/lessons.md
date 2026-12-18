---
type: spec
title: Lessons and their rules
status: accepted
date: 2026-12-18
---

# Lessons and their rules

Every lesson becomes a rule, or says why none can hold it. This spec covers the two places where
a lesson is recorded, the `Lesson:` line of a handoff and a file in `docs/lessons/`, and the
checks that hold them. [Self-improvement](../plan/self-improvement.md) says why the loop exists.

## The `Lesson:` line

The handoff section of a pull request description may hold `Lesson:` lines, one per lesson,
beside its `Friction:` line. Each has one of three forms:

```
Lesson: none
Lesson: 'in' counts inherited keys → rule: the lint config bans 'in' on parsed data (#41)
Lesson: the admission CLI fills a field the real webhook does not → no rule possible: only a real cluster shows it; instead a server dry-run on dev in the rollout step
```

- `→` and `->` both count; so do `no rule possible:` and `no-rule:`.
- After `rule:` comes a place: a pull request or issue (`#12`, `repo#12`, `owner/repo#12`, a
  URL), a path or rule id in backticks, or a bare path with a file name. An open pull request
  counts, so no merge waits for the rule's repository. A placeholder is no place: `TBD`,
  `TODO`, `n/a`, `none`, `see below`, `-`, `.` and the like, as the whole text or its first
  word, in backticks or not; `#0`; a bare directory (`later/`); backticks around punctuation
  only.
- After `no rule possible:` comes the reason, in at least three words with letters, and what
  catches the mistake instead; a reason that is or starts with a placeholder (`soon`, `unknown`,
  `I don't know`) is none. The lesson itself needs letters.

The parser is a guard against carelessness, not a judge of intent: a reviewer still reads
whether the named rule really holds the lesson.
- A line that is quoted, a list item or bold counts; one in fenced code or a comment does not.

`pr-body` in `check` and `loopfactory handoff --check` refuse a `Lesson:` line that has text but
neither a rule with a place nor a reason, and an empty one. Where `check.lint` in
`harness.config.ts` is `warn` (the shapes customers get), the refusal is printed as a warning and
`check` passes; an agent's run is always `error`. A body without `Lesson:` lines has nothing to
check; `loopfactory handoff --init` writes `Lesson: none` into the skeleton, and
`loopfactory handoff --write` refuses a bad line at the same level.

## `docs/lessons/`

A lesson with lasting value becomes a file `docs/lessons/<date>-<slug>.md` with this frontmatter:

| Key | Value |
|---|---|
| `type` | `Lesson` |
| `kind` | `boundary`, `contract`, `error-path`, `async`, `authz`, `secret`, `state`, `test-gap`, `perf`, `a11y`, `duplication`, `naming`, `docs`, `process`, `tooling` or `other` |
| `scope` | `generic` (the harness), `template`, `cluster` or `app` |
| `date` | `YYYY-MM-DD`, not after today; required when `enforced_by` names a pull request |
| `enforced_by` | a file path, `<path>#<text>`, or a pull request (`#12`, `repo#12`, `owner/repo#12`, its URL); one or a list of text entries |
| `not_enforced` | `true`, instead of `enforced_by`, with `reason` (at least three words: why no rule holds it yet) and `recheck` (`YYYY-MM-DD`, at most a year ahead) |

The rule `lessons` in `check` is red when a lesson has neither `enforced_by` nor `not_enforced`,
or both; when an entry of `enforced_by` is not text, does not exist, lies outside the repo, is a
directory or is a doc (anything under `docs/lessons/`, any `.md` under `docs/`, any `README.md`,
`AGENTS.md` or `CLAUDE.md`, in any letter case); when a pull request has the number 0; when the
file of
`<path>#<text>` no longer contains the text; when a reason is shorter than three words; and when a
`recheck` date has passed or lies more than a year ahead. Dates are compared in UTC. So a rule
that is deleted later takes its lesson red with it, and a lesson no rule could hold is looked at
again. At `warn` the findings are warnings, as for the `Lesson:` line.

`<path>#<text>` names a rule inside a shared file, such as a lint rule id in a config. The match
is a substring, so pick text that occurs only where the rule is defined: a rule deleted but still
named in a comment keeps the lesson green.

An entry `<name>#<number>` is a pull request unless `<name>` is a path of the repo or has a file
extension (`src/a.ts#12` is a path with text). `check` reads no network: it counts pull requests
in a notice, and once a lesson's `date` is 14 days old it warns, per pull request, to replace it
with the rule's path. A merged pull request proves nothing about the rule staying; a path does.
That stays a warning on purpose: without the network `check` cannot tell an open pull request
from a merged or closed one, and an open one counts (E4). `lessons --open` tells them apart.

## Rules that are not merged yet

`loopfactory lessons --open [--limit <n>]` lists every rule pull request that is not merged: the
pull requests of `enforced_by` in `docs/lessons/`, and those of the `→ rule:` lines in the
handoffs of the repo's last `n` merged pull requests (default 100; the output says how many it
read, and a lesson from an older handoff belongs in `docs/lessons/`). `#12` is the current
repository, `repo#12` the current owner's `repo`. Each line shows the state (`OPEN`, `CLOSED`,
`MISSING` when there is no such pull request; an issue counts as missing), the pull request,
the lesson and where it was written. A merged pull request of a `docs/lessons/` file is listed
as `MERGED … replace it with the rule's path`. Any other `gh` failure (network, login, rate
limit) exits 1.

Up: [specs](index.md).
