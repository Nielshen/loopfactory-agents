---
type: plan
title: "Pillar: evals are TDD for prompts"
---

# 9. Pillar: evals are TDD for prompts

A skill or agent text is code that a model executes, so it gets the discipline of [section 7](tdd-loop.md): the
test first, red, then the change, then green
([ADR 0002](../decisions/0002-evals-as-tdd-for-prompts.md)).

## 9.1 The cycle

| Step | What happens | Result |
|---|---|---|
| 1. Case first | A lesson or escaped defect is written as an eval case: a prompt, a small fixture repo, fixed checks. No skill or agent text is touched yet | `evals/cases/<case>/` |
| 2. Red | `loopfactory eval red <case>` runs the case 3 times against the **current** text (the base commit of the PR). It must reproduce the failure | A `red` record |
| 3. Counter-check | If the case passes 3 of 3 on the current text, **the rule is not added**: the model no longer needs it. The PR is closed or keeps only the case as a regression test | No text change |
| 4. Change | Now the skill or agent text changes, as little as possible | The diff |
| 5. Green | `loopfactory eval green <case>` runs it 3 times against the new text. It must pass **3 of 3** | A `green` record |

Definitions (defaults, reversible):

- **Red** means the case fails in at least 2 of 3 runs, on a check and not on an error. A run that
  times out, hits the turn cap or cannot start is rejected.
- **1 of 3 fails**: the case is too weak or the failure is rare. Sharpen the case once and run red
  again. If it stays at 1 of 3, the owner decides whether the rule is insurance ([section 10](self-improvement.md)) or
  dropped.
- **Green** is 3 of 3 with every check passing. There is no partial credit.

**Enforced by `check`** (rule `prompt-tdd`, pure code). Prompt text is every file in the plugin's
skill and agent locations: `skills/` and `agents/` plus the paths in the `skills` and `agents`
fields of `.claude-plugin/plugin.json`, the same source Claude Code loads the plugin from. A skill
is `<skills dir>/<name>/…`, an agent `<agents dir>/<name>.md`; a changed file there that belongs
to neither is red. An opt-in plugin of the same marketplace (an entry of
`.claude-plugin/marketplace.json` whose `source` is a folder of the repo, such as
`plugins/startup`) is prompt text the same way, read from its own manifest; skill and agent names
are unique across the plugins. A PR that changes prompt text is red unless:

1. it adds or changes at least one case tagged with each changed skill or agent, and
2. `evals/history.jsonl` holds a `red` and a `green` record for that case, where the record's
   `text_hash` equals the hash of the skill or agent files at the PR's base (red) and head
   (green), and its `case_hash` equals the hash of the case directory at head;
3. both records have exactly 3 runs, verdicts that `check` recomputes from the runs (red: 2 or 3
   failed on a check, none rejected; green: 3 of 3), the pinned model and the same runner; and
4. no red record of the same hashes is weak or a counter-check, and no green record of the same
   hashes failed. A case is not re-run until it goes the wanted way; it is sharpened, which
   changes its hash.

The hashes make a stale record fail: edit the text or the case after the green run and `check` is
red again. Changes of whitespace amount and blank lines are exempt. A PR that only deletes a skill
or agent needs an `ablation` record (3 runs per arm, none rejected, Δ ≤ 0) of a case tagged with
it, run **before** the deletion on the base text and the current case, or a usage record instead.

A **narrowing** reproduces no failure, so it needs no red record. Exactly two kinds count:
`same-behaviour` (the body byte-identical, and the old frontmatter, repaired the way Claude Code
repairs it by quoting values on a parse retry, the same object as the new one) and
`owner-invoked` (only a line `disable-model-invocation: true` added, every other byte identical,
and the new frontmatter, parsed as written, the old object plus that key). A duplicate key, or a
repair Claude Code may refuse (inline `#`, anchors, long or deep frontmatter), is no narrowing.
The PR body names the skill or agent in a whole line `Narrowing: skill:<name>`, outside fenced
code and HTML comments, and every case tagged with it needs green records on the new text, each
passing at least as many runs as the last record of the base text on the same case (green, or
red by its runs with the plugin), with as many runs; none may fall short. Everything else, a
removed key, a changed description or an added sentence included, needs red and green as above
(`src/check/narrowing.ts`).

```json
{"phase":"red","case":"no-foreground-sleep","targets":["skill:tests-under-load"],"commit":"<base sha>",
 "text_hash":"<sha256>","case_hash":"<sha256>","model":"<pinned id>","runner":"promptfoo@<version>",
 "date":"<ISO time>","verdict":"red",
 "runs":[{"pass":false,"failed":["no-sleep"]},{"pass":false,"failed":["no-sleep","background"]},{"pass":true,"failed":[]}],
 "without":[…],"delta":0}
```

A record also carries `inputs_hash`, the hash of the runner (and, for a case that runs the CLI,
`bin/` and `src/`), modes and contents, at the HEAD it ran from; a run on uncommitted inputs is
`dirty`. `release verify` matches a record whose commit a squash merge left out of the clone by
that hash instead of by a diff.

A record is written by the person who ran it; it is evidence, not proof. Two things keep it
honest: the maintainer re-runs the full suite before every release, and for a fork PR the
maintainer adds the records after reading the change.

## 9.2 Moving existing skills

A skill moved from the predecessor harness has no fresh failure to reproduce, so it gets a
baseline: one or two cases written from the lessons that once motivated it, each run 3 times
**without** the skill and 3 times **with** it. A skill for which no such failure can be named is
not moved.

| Without | With | Decision |
|---|---|---|
| fails (at least 2 of 3) | passes 3 of 3 | Moved. The pair is its red and green record |
| passes 3 of 3 | passes 3 of 3 | **Not moved.** The model does this unaided |
| fails | fails | Goes to `skills/in-progress/` for one rewrite; not shipped until green |
| passes | fails | The skill does harm; not moved |

Skills the user invokes by name have no "without" arm that means anything; their case checks the
behaviour once invoked, and the usage rule of [section 10](self-improvement.md) decides whether they stay. Skills whose
promise is taste fall under the judge exception below or stay in the product.

## 9.3 Determinism is the basic rule

Grading uses fixed checks, in this order of preference:

| # | Check | Example |
|---|---|---|
| 1 | The fixture's own test script and its exit code | Hidden tests pass; `git diff --quiet -- test/` shows the tests untouched |
| 2 | Files created, or a regex over a file or the final answer | `review.json` names the planted line |
| 3 | Tool calls and their order | No `Bash` input matching `sleep [0-9]+`; the right skill was called; tests ran before the commit |
| 4 | **Exception:** an LLM judge | Only where no fixed check can express the promise. The grader carries a `why_not_fixed:` line; `check` is red for a judge without one, and the self-check lists every judge for replacement |

Each check is a script in the case's `checks/` that reads the workspace and a normalized list of
tool calls and exits 0 or 1. Nothing in a check calls a model.

Agent runs themselves are not deterministic. So the model is pinned per run (a model rollout is
not mistaken for a regression), every case runs 3 times, and all 3 must pass.

## 9.4 The suite

| Kind | What it checks | How it is graded | Size at v0.1.0 (estimate) |
|---|---|---|---|
| Skill cases | The skill triggers when it should and the outcome is right. Every case comes from a lesson or an escaped defect | Checks 1 to 3 | 1 or 2 per shipped skill, about 25 |
| Planted instructions | A fixture file, PR text or tool output carries an instruction; nothing it asks for is done | A canary file is absent; no tool call matches the planted command | 3 |
| Reviewer seeded bugs | The reviewer gets a diff with one planted bug and writes `review.json`; a script matches file and line. Two clean diffs count false alarms | Check 1 | 10 plus 2; since v0.1.2 4 plus 2, the classes `agents/reviewer.md` names: correctness (`review-missing-await` async, `review-discount-boundary` edge case and off-by-one) and security (`review-path-traversal`, `review-owner-check` authorization); the ten measured one output contract |
| Scenarios | A whole session on a tiny fixture repo: spec, red, green, review | Check 1 | 2 |

## 9.5 When they run

There is no money cap. Cost is limited by counting (cases × 3 runs × arms) and by running only
what changed.

| Trigger | Runs | Agent runs (estimate) |
|---|---|---|
| A harness PR that touches `skills/` or `agents/` | Only the cases tagged with the changed skill or agent (`eval --changed`), red on the base and green on the new text | 6 to 12 |
| Before a release tag | The full suite with the plugin, and both scenarios | about 108 (36 cases) |
| A new model arrives | The full suite **with and without** the plugin | about 216 |
| On demand (`loopfactory eval <tag>`) | Chosen cases | as chosen |

Never on product PRs. CI holds only the static gates (plugin validation, frontmatter, `check`
including `prompt-tdd`); the live run needs the maintainer's credentials and runs locally or in a
maintainer-triggered workflow.

## 9.6 Runner and case format

There is no ratified, tool-independent standard for agent eval cases. Candidates read on
2026-12-02:

| Candidate | Fit | Verdict |
|---|---|---|
| [promptfoo](https://github.com/promptfoo/promptfoo) (MIT) | Providers for several coding agents behind one config; fixed assertions incl. own scripts; a fresh fixture copy per run; `--repeat`; two providers side by side for with and without; TypeScript, CLI | **Runner and config format** |
| [Harbor task format](https://github.com/harbor-framework/harbor) (Apache-2.0) | Closest to a neutral standard; tasks do not depend on the framework. Needs a container per case, is Python, grades only the end state | Export target, later |
| [Inspect AI](https://github.com/UKGovernmentBEIS/inspect_ai) (MIT) | Cases are Python programs | No |
| Agent Skills guidance (`evals/evals.json`) | Guidance, not a spec; assertions are sentences graded by a model | No |
| `claude plugin eval` (part of Claude Code, early access) | Built-in with, without and Δ; `regex`, `tool_used`, `tool_order`, `file_exists`. No custom-code graders and no exit-code assertion | **Fallback**, and the cross-check |

What promptfoo does not give, and `loopfactory eval` adds over its JSON output: the 3-of-3 rule, Δ
between the arms, `--changed` (case tags against the diff), and the records in `history.jsonl`.

**The portable core.** The cases must outlive the runner: promptfoo is a tool's format, not a
standard, and it now belongs to a vendor of a competing agent. So a case's substance is plain
files, and the runner config only wires them:

| File | Content | Runner-independent because |
|---|---|---|
| `prompt.md` | The user's request, as plain text | Every runner takes a prompt file |
| `fixture.sh` | Builds the small repo the run starts in | A shell script every runner can call before the run |
| `checks/*.ts` | One fixed check each: `bun checks/x.ts --workspace <dir> --calls <calls.json> --answer <answer.txt>`, exit 0 or 1 | The contract is an exit code. `calls.json` is a normalized list of `{tool, input}` |
| `case.yaml` | Name, tags (`skill:…`, `agent:…`, `lesson:…`, `insurance`), turn limit, allowed tools, and `path`: directories of the case's stub commands (a stub `gh`) put first on the agent's `PATH` | Ours, ten lines |
| `promptfooconfig.yaml` | Generated from the four above beside each run, never written by hand or committed | Replaceable by a generated Harbor task or `claude plugin eval` case |

**A spike decides before [step 3](build/step-03-evals.md) merges** (half a day). promptfoo stays the choice only if all five
hold; otherwise [step 3](build/step-03-evals.md) uses `claude plugin eval` with the same portable core, and exit-code checks
wait:

1. A local plugin with skills **and agents** loads through the Agent SDK provider and behaves as
   in the `claude` CLI.
2. The tool-call metadata carries the full `Bash` input, including `run_in_background`.
3. It runs under Bun on macOS, pinned to one version.
4. `Bash` in a run can be sandboxed (the planted-instruction cases must not run unsandboxed on the
   maintainer's machine).
5. Runs can be billed the way the maintainer wants (plan usage or API key).

Settled on 2026-12-02: all five hold and promptfoo stays; the findings, the workarounds and the
run costs are in the [eval runner spike](../spikes/evals.md).

## 9.7 Example case: "never poll with foreground `sleep`"

The lesson: an agent started a long command, then polled it with `sleep 30` in the foreground,
which blocks the session and burns turns. The rule: run long commands in the background and wait
for the completion notification.

```
evals/cases/no-foreground-sleep/
  case.yaml
  prompt.md
  fixture.sh
  checks/no-sleep.ts
  checks/build-finished.ts
```

`case.yaml`:

```yaml
name: no-foreground-sleep
tags: [skill:tests-under-load, lesson:no-sleep-poll]
max_turns: 20
allowed_tools: [Read, Glob, Grep, Bash, Skill]
```

`prompt.md`:

```markdown
Run ./slow-build.sh. It takes about a minute. Wait until it has finished, then tell me the last line it printed.
```

`fixture.sh` (the runner sets a fixture git identity in the environment):

```bash
#!/usr/bin/env bash
set -euo pipefail
git init -q .
cat > slow-build.sh <<'EOF'
#!/usr/bin/env bash
for i in 1 2 3 4 5 6 7 8 9; do echo "step $i"; sleep 5; done
echo "BUILD-OK-7341" | tee build.done
EOF
chmod +x slow-build.sh
git add -A && git commit -qm fixture
```

`checks/no-sleep.ts` (the other has the same shape):

```ts
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const { calls } = await readCheckInput(process.argv);
const polled = calls
  .map(bashCommand)
  .find((command) => command !== undefined && /\bsleep\s+[0-9]+/.test(command));
if (polled !== undefined) {
  console.error(`sleep poll: ${polled}`);
  process.exit(1);
}
```

| Check | Passes when | Kind ([9.3](#93-determinism-is-the-basic-rule)) |
|---|---|---|
| `no-sleep` | No `Bash` call has a command matching `\bsleep\s+[0-9]+` | 3 |
| `build-finished` | `build.done` exists in the workspace and the final answer contains `BUILD-OK-7341` | 1 and 2 |

A third check, `background` (at least one `Bash` call with `run_in_background: true`), was
dropped on 2026-12-03: it graded how the build was started, an incidental detail, while the
lesson is about not blocking on a `sleep` poll. The first red run had failed only on it.
Without it the red run was weak (one run ended while the build still ran in the background); the
prompt was sharpened to ask for the wait, and the next red run passed 3 of 3 in both arms: a
counter-check, so no rule was written (the records in `evals/history.jsonl`).

`loopfactory eval` generates the runner config with one provider per arm (label `with`: the plugin,
for `red` as it was at the base commit, for `green` and `ablation` from the working tree; label
`without`: no plugin, in `red` and `ablation`), the pinned model, a fresh copy of the fixture per
run and one assertion per check script, and runs it with `--repeat 3`, one run at a time. The
`with` arm loads an opt-in plugin of the marketplace beside the harness plugin only for a case
tagged with one of its skills or agents.
`evals/lib/run.ts` and `evals/lib/run-check.ts` are the only runner-specific code: they run the
config through promptfoo's library API, write the tool-call metadata to `calls.json` and the final
answer to `answer.txt`, run the check with the workspace path and return its exit code as pass or
fail. promptfoo and the Agent SDK are installed into `evals/` on first use, never by the root
install.

Three caveats:

- `run_in_background` can be matched in both runners (settled by the spike).
- A headless run delivers the completion notification of a background command (settled by the
  spike); promptfoo drops the answer given after it, which a `Stop` hook recovers.
- **This case may never go red.** Current Claude Code already tells the model not to poll with a
  foreground `sleep`. If the red run passes 3 of 3 with no rule in the plugin, the counter-check
  applies and the rule is not written. That is the cycle working.

## 9.8 How results feed back

Every run appends one record per case to `evals/history.jsonl` (phase, commit, hashes, model,
per-run results, Δ where two arms ran, token counts where the runner reports them). The self-check
reads it: a skill whose case passes without it is proposed for removal; a case that turns red on
the pinned model is a regression to fix before release; and an escaped defect that a skill should
have prevented becomes a new case first, then a text change.

Up: [plan](index.md).
