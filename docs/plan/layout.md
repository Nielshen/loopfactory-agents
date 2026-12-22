---
type: plan
title: "Layout"
---

# 3. Layout

```
loopfactory/
  .claude-plugin/{plugin,marketplace}.json   version equals the git tag
  skills/process/…        spec, plan, tdd-loop, parallel-dispatch, code-review, handoff,
                          github-workflow, untrusted-content, setup, new-app, unslop, …
  skills/domain/…         generic tool knowledge (section 12)
  skills/in-progress/…    not shipped
  agents/                 planner, implementer, test-implementer, reviewer
  plugins/startup/        the opt-in second plugin `loopfactory-startup`: startup skills and the
                          analyst agent, its own .claude-plugin/plugin.json
  bin/loopfactory         check, red, plan, stack, worktree, slot, handoff, acceptance, review,
                          sweep, metrics, usage, unslop, eval, issues, mutate, blast-radius, placement,
                          rulesets, stubs, context, release, …
  src/                    one module per verb, each with tests
  src/lint-rules/         the own Oxlint rules (JS plugin)
  src/remark-okf/         the three docs lint rules
  k8s/                    later: the `Platform` interface and the generic constructs (section 16)
  rules/                  later: the security rule catalog, one directory per rule (section 17)
  config/                 exported: oxlint, oxfmt, tsconfig.base.json, remark, knip
  renovate/default.json   the Renovate preset product repos extend
  .github/workflows/      check.yml and release.yml, reusable (`workflow_call`)
  shapes/                 repo base plus project compositions (section 5)
  evals/cases/<case>/     prompt.md, fixture.sh, checks/, case.yaml (section 9)
  evals/scenarios/<name>/ whole-session cases, same layout
  evals/lib/              the adapter between the runner and the check scripts
  evals/package.json      the runner's own dependencies, installed by `eval` on demand
  evals/history.jsonl     red, green and ablation records
  docs/                   the harness's own docs, in OKF
  tools/claude-code.md    action-to-tool mapping; one file per tool later

product repo
  AGENTS.md               facts and pointers, under 100 lines; one pointer line per project
  harness.config.ts       product block, projects, stage commands, slots, suites, ratchet files,
                          context budget
  oxlint.config.ts, tsconfig.json, oxfmt and remark config   each extends the harness export
  lint-baseline.json      only in a repo that existed before; may only shrink
  .github/workflows/check.yml   about ten lines that call the reusable workflow
  renovate.json           extends the harness preset
  docs/                   OKF bundle: index.md, agents/harness.md (written by setup),
                          specs/<slug>.md and <slug>.plan.yaml, adr/, lessons/
  acceptance/             frozen suites
  .agents/skills/         product skills; .claude/skills links to it
  .claude/settings.json   marketplace and plugin, pinned by tag
  <project>/AGENTS.md     optional, facts of one project, under 50 lines
  .mcp.json               only if the product adds MCP servers itself
```

A **product** is one repo. It may hold several **projects** (app, server, deploy, packages) as
workspaces. [Section 6](placement.md) says when a new app becomes a new product and when a project of an existing
one.

**One check.** `loopfactory check` runs every rule (branch, secrets, private content, frozen tests,
PR title and body, ratchets, workflow lint, docs linter, lint baseline and loosenings, pins, stubs,
unused code, prompt TDD, context budget) plus the product's lint, types and affected tests. `bun run check` calls
it locally; CI calls the same command, on ready pull requests and on `main` only: a draft runs it
locally, and marking it ready starts CI. Every rule in it is pure code: no model call, the same
result locally and in CI. CI runs it in parts as parallel jobs (`--only rules`, `--only static`,
`--only tests --shard <i>/<n>`, the shard count from `check.testShards` in `harness.config.ts`);
the job `check` gathers them. Test files run side by side, and lint, format, types and tests that
passed on the same files are not run again (`src/check/result-cache.ts`). On a pull request, test
files whose declared inputs did not change are skipped (`check.testInputs`,
`src/check/test-inputs.ts`); `main` runs them all.

**No MCP server.** A CLI costs no context until it is called and runs in CI without an agent, while
an MCP server adds its tool schemas to every session. Products add MCP servers themselves in their
own `.mcp.json`; the usage count of [section 10](self-improvement.md) covers those tools too.

**Docs format: OKF, enforced by a docs linter.** The
[Open Knowledge Format](https://github.com/GoogleCloudPlatform/open-knowledge-format) (`SPEC.md`
version 0.2, read at commit `8a8ff87b`) is the docs format of this repo and of every shape. The
bundle root is `docs/`. The spec requires one thing of a concept file: parseable YAML frontmatter
with a non-empty `type`. `index.md` and `log.md` are reserved names; an `index.md` carries no
frontmatter, except that the bundle root may state `okf_version`.

| Rule | Source | Enforced by |
|---|---|---|
| Every `.md` under `docs/` except `index.md` and `log.md` has parseable frontmatter with a non-empty `type` | OKF 0.2 | Own rule `okf-type` |
| `index.md` has no frontmatter (root: only `okf_version`); `log.md` date headings are `YYYY-MM-DD` | OKF 0.2 | Own rule `okf-index` |
| Every link to a local file or heading resolves, in the case the disk has | House rule | Own rule `okf-link` |
| Every directory under `docs/` has an `index.md` that links each file and subdirectory in it | House rule | Own rule `okf-index` |
| Links between docs are relative (`./x.md`, `../adr/0001.md`) | House rule | Own rule `okf-link` resolves them; a link starting with `/` is reported by `okf-index` |

The linter is **remark** with `remark-frontmatter` and three own rules (written with
`unified-lint-rule`, with tests). A lint rule sees one file at
a time, so the directory rule works from both sides: on an `index.md` it reports entries that are
missing or point nowhere, and on a concept file it reports a directory without an `index.md` or an
index that does not list the file. No Markdown style rules are switched on; the formatter handles
style. `check` runs the linter on `docs/` with every warning fatal.

`okf-link` replaced `remark-validate-links` and `unified-engine`: they brought 134 packages, and as
wired here never checked a heading in another file.

Considered and not used: `remark-lint-frontmatter-schema` (stale, four extra dependencies, and its
source appears to pass a file that has no frontmatter at all) and `markdownlint-cli2` (active, but
all of our rules would be add-ons).

Outside the docs rule, because they are not in the bundle or have their own format: `README.md`,
`AGENTS.md`, `CONTRIBUTING.md`, `SECURITY.md`, `LICENSE`, every `SKILL.md` and agent file, eval
case files, and PR and issue templates.

Up: [plan](index.md).
