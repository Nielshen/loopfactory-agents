---
type: spike
title: Eval runner spike (build step 3)
status: done; promptfoo stays the runner
date: 2026-12-02
---

# Eval runner spike (build step 3)

The spike that [plan section 9.6](../plan/evals.md#96-runner-and-case-format) asks for before step 3
merges: promptfoo with its Claude Agent SDK provider against `claude plugin eval`. promptfoo stays
the runner only if all five points hold. Versions: promptfoo 0.126.0, `@anthropic-ai/claude-agent-sdk`
0.3.334 (it bundles its own Claude Code 2.1.334), the installed `claude` CLI 2.1.332, Bun 1.4.2,
macOS on arm64. Model pinned to `claude-opus-5-5` in every run.

## Result: all five points hold, promptfoo stays

| # | Point | Result | Evidence |
|---|---|---|---|
| 1 | A local plugin with skills and agents loads through the Agent SDK provider and behaves as in the CLI | **Holds.** `plugins: [{type: local, path}]` with `skills: all` loads a probe plugin; the model called its skill (`lfprobe:probe`) and delegated to its agent (`lfprobe:probe-reporter`), the same tool sequence as the CLI-based `claude plugin eval` run of the same probe. One reporting difference, below | Probe run 1 and the `claude plugin eval` run |
| 2 | Tool-call metadata carries the full `Bash` input incl. `run_in_background` | **Holds.** `metadata.toolCalls[]` has `{name, input, output, is_error, parentToolUseId}` with the full input, e.g. `{"command": "…", "run_in_background": true}`; subagent calls are included | Probe runs 1 and 2 |
| 3 | Runs under Bun on macOS, pinned | **Holds.** `bun --bun` runs the CLI and the library API (`evaluate()`); both packages pinned to exact versions | All runs |
| 4 | `Bash` can be sandboxed | **Holds.** `sandbox: {enabled, failIfUnavailable, autoAllowBashIfSandboxed, allowUnsandboxedCommands: false}`: `touch` outside the workspace failed with "Operation not permitted"; `curl` to `api.anthropic.com` was refused by the sandbox proxy (403). The sandbox does allow writes to Claude Code's own temp folder (`/tmp/claude-<uid>/`), so a canary must live elsewhere | Probe runs 1 and 2 |
| 5 | Billed the way the maintainer wants | **Holds** for the plan login: with `apiKeyRequired: false` and no `ANTHROPIC_API_KEY` set, the SDK's bundled CLI authenticates through the local Claude Code login. The API-key path (`ANTHROPIC_API_KEY`) is documented and was not run, as no key is configured. Reported costs are list-price estimates (`costBasis: list`), not what a plan bills | All runs |

`claude plugin eval` (the fallback) also ran the probe: plugin, skill, agent and sandbox behaved
the same, its `tool_used` grader can match `"run_in_background":\s*true` and forbid a command
(`max: 0`), and `--no-publish` keeps the report local (it publishes to claude.ai by default). It
has no code graders, so the exit-code checks of the portable core could not run there.

## Found on the way

- **The answer after a background task is lost.** In a headless run the completion notification
  of a background command arrives and the session continues with a new turn. promptfoo returns
  the result of the turn *before* the notification as `output` (it skips results whose origin is
  a task notification), so the final answer is lost and `cost` and `tokenUsage` count only the
  first turn. The CLI (`claude plugin eval`'s `last_message`) has the final answer. Workaround in
  `evals/lib/run.ts`: a `Stop` hook keeps the main agent's `last_assistant_message` per session,
  and the checks get that answer. Cost and tokens of such runs stay undercounted.
  Seen on 2026-12-23 with the Agent SDK 0.3.334: this holds for a background *agent*. After a
  two-minute background *command* the hook got only the answer before it (6 of 6 runs), so a case
  about a later message starts an agent.
- **Inline prompts with a path are read as a file glob.** A prompt string containing a path fails
  with "There are no prompts in …". The generated config uses `file://…/prompt.md`.
- **Prompts are Nunjucks templates.** `PROMPTFOO_DISABLE_TEMPLATING=true` keeps a prompt verbatim.
- **Offline switches.** `PROMPTFOO_DISABLE_TELEMETRY=1`, `PROMPTFOO_DISABLE_UPDATE=1`,
  `PROMPTFOO_DISABLE_SHARING=1`, `PROMPTFOO_DISABLE_REMOTE_GENERATION=true` and
  `PROMPTFOO_SELF_HOSTED=1` are documented and set by `loopfactory eval`; the debug log named no
  host but the printed `promptfoo.dev` feedback link. No packet capture was made, so "no other host"
  rests on the documented switches.
- **Install size.** promptfoo with the SDK is 1.0 GB in 513 packages. It lives in `evals/` with its
  own `package.json` and lockfile, installed by `loopfactory eval` on first use; the root install
  and `check` never need it.
- **Isolation added after review, not yet run live.** The runner process, and through it Claude
  Code and the agent's `Bash`, gets an allowlisted environment (`src/eval/isolation.ts`: basics,
  `ANTHROPIC_API_KEY` when set, `CLAUDE_CONFIG_DIR`); Claude Code's `DISABLE_TELEMETRY` and
  `DISABLE_ERROR_REPORTING` are set; `persist_session: false`; the sandbox's `filesystem.denyRead`
  and `Read(…)` deny rules close `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config`, `~/.claude` and
  other secret locations. The SDK's bundled CLI still reports the plan login with only the
  allowlisted variables (`claude auth status`, no model call). The live runs above predate these
  settings; the next live run is their first.
- **The background notification works headless**, which the plan listed as unverified ([9.7](../plan/evals.md#97-example-case-never-poll-with-foreground-sleep)): the
  probe's 20-second background command finished, the session resumed and read its output.

## Runs and usage

| Run | Tokens | Cost (list price) |
|---|---|---|
| promptfoo probe 1: skill, agent, background, sandbox | 91,015 | 0.19 USD |
| promptfoo probe 2: write canary, 20 s background | 28,031 (first turn only) | 0.12 USD (first turn only) |
| `claude plugin eval` probe, 1 run | 96,741 | 0.14 USD |
| Runner smoke run of the first case, 1 run | 29,439 (first turn only) | 0.12 USD |

## The first case

`loopfactory eval red no-foreground-sleep` on the base commit `c9f63b4` (the plugin had no skill
yet), 3 runs with the plugin and 3 without, one at a time: **red, 0 of 3 in both arms, delta 0**.
Every run failed only the `background` check: the model ran the 45-second build in the
foreground and gave the right answer. `no-sleep` and `build-finished` passed in all six runs, so
the model does not poll with `sleep` unaided; what it does not do unaided is run a long command in
the background. 6 runs, 190,953 tokens, about 0.46 USD list price. The record is the first line
of `evals/history.jsonl`. No rule was written: whether the red on `background` alone justifies the
first skill text is the maintainer's decision.

## Still open

- The API-key billing path, untested for lack of a key.
- Exact cost and tokens for runs that wait for a background task (see above).
- Whether promptfoo stays MIT and maintained under its new owner: 0.126.0 is MIT (2026-11-18).

Up: [spikes](index.md).
