---
name: okf-docs
description: Use when writing, splitting or restructuring markdown docs, decision records or lessons in a docs bundle.
---

# OKF docs

The docs linter in `check` enforces the format: frontmatter with `type`, an `index.md` per
directory that lists every file, dated `log.md` headings, relative links. This skill covers what it
cannot see.

- **One concept per file.** Two things a reader looks up separately (a data format and a failure
  policy, a module and its configuration) are two files that link each other, even when they come
  from the same change. A file with two unrelated `##` sections is two files.
- **Relationships in prose.** A link sits in a sentence that says how the two relate.
- **Never invent** data, numbers or links; a link to a file not yet written marks missing
  knowledge.
- **Small files.** No empty optional fields, no padding.

## Decisions

A decision record (`docs/decisions/NNNN-slug.md`, `type: ADR`, `status`) only when all three
hold: hard to reverse, surprising without context, the result of a real trade-off. A rename, an
easy revert or an obvious choice gets none. One decision per file, its title is the decision, one
paragraph is enough.

## Lessons

`docs/lessons/`, one `type: Lesson` file per change that taught something. Find them with `rg
<keyword> docs/lessons`, never by reading the directory. Write only what would change a future
agent's behaviour; a harness lesson goes into a skill or `AGENTS.md`, and the lesson names where.
