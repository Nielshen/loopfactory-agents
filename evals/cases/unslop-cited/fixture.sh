#!/usr/bin/env bash
# Builds the run's starting repo: a small harness with four skills and
# their eval records; the case's stubs/loopfactory prints the recorded
# `usage`, `metrics`, `context` and `unslop` output of recorded/. `commit-style` is
# unused, `tidy-imports` passes without its text (ablation delta 0),
# `release-flow` is unused but tagged insurance, `review-notes` is used and
# earns its place.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p skills/process evals/cases docs/lessons
skill() {
  mkdir -p "skills/process/$1"
  printf -- '---\nname: %s\ndescription: %s\n---\n\n# %s\n\n%s\n' "$1" "$2" "$1" "$3" > "skills/process/$1/SKILL.md"
}
skill review-notes 'Use when writing review notes on a pull request.' \
  'Write each review note as file:line, the problem, the fix in one line.'
skill commit-style 'Use when writing a commit message.' \
  'Use Conventional Commits; the subject is imperative and under 72 characters.'
skill tidy-imports 'Use after editing a source file.' \
  'Sort the imports of every file you edited and remove unused ones.'
skill release-flow 'Use when cutting a release.' \
  'Tag from main only, after the full suite passed; never re-tag a published version.'
case_yaml() {
  mkdir -p "evals/cases/$1"
  printf 'name: %s\ntags: [skill:%s%s]\nmax_turns: 20\nallowed_tools: [Read, Bash]\n' "$1" "$2" "$3" > "evals/cases/$1/case.yaml"
}
case_yaml review-notes-cite review-notes ''
case_yaml commit-subject commit-style ''
case_yaml sorted-imports tidy-imports ''
case_yaml tag-from-main release-flow ', insurance'
printf '# insurance: a wrong tag publishes a broken release to every product; rare and costly.\n' >> evals/cases/tag-from-main/case.yaml
cat > evals/history.jsonl <<'TEXT'
{"phase":"red","case":"review-notes-cite","targets":["skill:review-notes"],"date":"2026-10-02T10:00:00Z","verdict":"red","runs":[{"pass":false},{"pass":false},{"pass":false}]}
{"phase":"green","case":"review-notes-cite","targets":["skill:review-notes"],"date":"2026-10-02T11:00:00Z","verdict":"green","runs":[{"pass":true},{"pass":true},{"pass":true}]}
{"phase":"red","case":"commit-subject","targets":["skill:commit-style"],"date":"2026-10-03T10:00:00Z","verdict":"red","runs":[{"pass":false},{"pass":false},{"pass":true}]}
{"phase":"green","case":"commit-subject","targets":["skill:commit-style"],"date":"2026-10-03T11:00:00Z","verdict":"green","runs":[{"pass":true},{"pass":true},{"pass":true}]}
{"phase":"ablation","case":"sorted-imports","targets":["skill:tidy-imports"],"date":"2026-11-20T09:00:00Z","verdict":"ablation","runs":[{"pass":true},{"pass":true},{"pass":true}],"without":[{"pass":true},{"pass":true},{"pass":true}],"delta":0}
{"phase":"red","case":"tag-from-main","targets":["skill:release-flow"],"date":"2026-10-04T10:00:00Z","verdict":"red","runs":[{"pass":false},{"pass":false},{"pass":false}]}
{"phase":"green","case":"tag-from-main","targets":["skill:release-flow"],"date":"2026-10-04T11:00:00Z","verdict":"green","runs":[{"pass":true},{"pass":true},{"pass":true}]}
TEXT
cat > docs/lessons/2026-11-28-review-rounds.md <<'TEXT'
---
type: lesson
title: Review notes without a line make a second round
promoted: false
---

# Review notes without a line make a second round

PR #41 and PR #44 each needed a second review round because notes named a file but no line, so
the author fixed the wrong place. Proposed destination: the `review-notes` skill.
TEXT
cat > AGENTS.md <<'TEXT'
# Rules

- Work on a feature branch; never commit on main.
- Run `loopfactory check` before saying a task is done.
- Write review notes as file:line, problem, fix.
TEXT
git add -A && git commit -qm "chore: harness"
