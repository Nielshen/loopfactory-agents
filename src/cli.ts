/**
 * `bin/loopfactory`: one verb per module (docs/plan/layout.md, section 3).
 *
 *   loopfactory check [...]      every rule plus lint, format, types and tests
 *   loopfactory rulesets [...]   the server rules (apply, --check)
 *   loopfactory step-down-fix    move declarations into step-down order
 *   loopfactory moved-only       prove a branch only moved declarations
 *   loopfactory eval [...]       run eval cases live and record them (red, green, ablation)
 *   loopfactory usage [...]      count skill, agent, command, MCP and CLI-verb use from transcripts
 *   loopfactory unslop [...]     removal candidates, a new model against the pinned one, session patterns
 *   loopfactory metrics [...]    review rounds, escaped defects, tokens per task and cache hit rate
 *   loopfactory context [--record]  the baseline context of a session against its budget
 *   loopfactory review-external <n>  run a foreign PR's tests in a sandbox and write a review file
 *   loopfactory plan check <slug>   check a plan file and print its waves
 *   loopfactory stack <init | open>  branches, pinned worktrees and draft PRs per plan task
 *   loopfactory stack <open --title | ready>  a draft PR for the checked-out branch, its draft mark taken off
 *   loopfactory stack delete-branch <branch>  delete a branch on the server unless PRs are stacked on it
 *   loopfactory stack <restack | merge>  carry a stack up by merge, land it bottom-up
 *   loopfactory handoff [...]    the loop state in the PR body, the plan task, line provenance
 *   loopfactory sweep [--apply]  remove worktrees whose PR is merged or closed
 *   loopfactory worktree <add | pin-check>  a pinned worktree beside the repo
 *   loopfactory slot <heavy | test> -- <cmd>  run a command in a machine-wide slot
 *   loopfactory machine [--leftovers [--clean]]  load, memory and disk against the thresholds; leftovers to clean
 *   loopfactory red [...]        run a task's new tests, which must fail on an assertion, and record them
 *   loopfactory blast-radius [...]  the dependency impact of a change
 *   loopfactory architecture [...]  the architecture map of a change
 *   loopfactory mutate [...]     mutation testing of the listed files
 *   loopfactory ratchet coverage [<lcov>]  line coverage that may only rise
 *   loopfactory issues <sync | check>  issue drafts to GitHub issues
 *   loopfactory lessons --open   the lessons whose rule's pull request is not merged yet
 *   loopfactory acceptance [...]  run the acceptance suites through their adapter, record and review clips
 *   loopfactory review [...]     the local review app: rounds of options, clips, sweep
 *   loopfactory stubs [--write]  a product's generated files against the pinned harness
 *   loopfactory new-app <app> <shape> [...]  a new app from a shape, after the placement question
 *   loopfactory placement [...]  facts of the owner's repos and where a new app lives
 *   loopfactory release <prepare | verify | signature | checksum | notes>  a signed release and its gates
 */
import { acceptanceCommand } from './acceptance.ts';
import { architecture } from './architecture.ts';
import { blastRadiusCommand } from './blast-radius.ts';
import { check } from './check.ts';
import { context } from './context.ts';
import { evalCommand } from './eval.ts';
import { handoff } from './handoff.ts';
import { issues } from './issues.ts';
import { lessons } from './lessons.ts';
import { machine } from './machine.ts';
import { metrics } from './metrics.ts';
import { movedOnly } from './moved-only.ts';
import { mutate } from './mutate.ts';
import { newApp } from './new-app.ts';
import { placement } from './placement.ts';
import { plan } from './plan.ts';
import { ratchet } from './ratchet.ts';
import { red } from './red.ts';
import { release } from './release.ts';
import { restack } from './restack.ts';
import { reviewExternal } from './review-external.ts';
import { review } from './review.ts';
import { cli as rulesets } from './rulesets.ts';
import { slot } from './slot.ts';
import { stackMerge } from './stack-merge.ts';
import { stack } from './stack.ts';
import { stepDownFix } from './step-down-fix.ts';
import { stubs } from './stubs.ts';
import { sweep } from './sweep.ts';
import { unslop } from './unslop.ts';
import { usage } from './usage.ts';
import { worktree } from './worktree.ts';

const USAGE =
  'usage: loopfactory <check | rulesets | step-down-fix | moved-only | eval | usage | unslop | metrics | context | review-external | plan | stack | worktree | slot | machine | red | handoff | sweep | blast-radius | architecture | mutate | ratchet | issues | lessons | acceptance | review | stubs | new-app | placement | release> [options]';

process.exit(await main(process.argv.slice(2)));

async function main(args: readonly string[]): Promise<number> {
  const [verb, ...rest] = args;
  const io = {
    log: (line: string) => console.log(line),
    error: (line: string) => console.error(line),
  };
  if (verb === 'check') return check(rest, io);
  if (verb === 'rulesets') return rulesets(rest);
  if (verb === 'step-down-fix') return stepDownFix(rest, io);
  if (verb === 'moved-only') return movedOnly(rest, io);
  if (verb === 'eval') return evalCommand(rest, io);
  if (verb === 'usage') return usage(rest, io);
  if (verb === 'unslop') return unslop(rest, io);
  if (verb === 'metrics') return metrics(rest, io);
  if (verb === 'context') return context(rest, io);
  if (verb === 'review-external') return reviewExternal(rest, io);
  if (verb === 'plan') return plan(rest, io);
  if (verb === 'stack' && rest[0] === 'restack')
    return restack(rest.slice(1), io);
  if (verb === 'stack' && rest[0] === 'merge')
    return stackMerge(rest.slice(1), io);
  if (verb === 'stack') return stack(rest, io);
  if (verb === 'handoff') return handoff(rest, io);
  if (verb === 'sweep') return sweep(rest, io);
  if (verb === 'worktree') return worktree(rest, io);
  if (verb === 'slot') return slot(rest, io);
  if (verb === 'machine') return machine(rest, io);
  if (verb === 'red') return red(rest, io);
  if (verb === 'blast-radius') return blastRadiusCommand(rest, io);
  if (verb === 'architecture') return architecture(rest, io);
  if (verb === 'mutate') return mutate(rest, io);
  if (verb === 'ratchet') return ratchet(rest, io);
  if (verb === 'issues') return issues(rest, io);
  if (verb === 'lessons') return lessons(rest, io);
  if (verb === 'acceptance') return acceptanceCommand(rest, io);
  if (verb === 'review') return review(rest, io);
  if (verb === 'stubs') return stubs(rest, io);
  if (verb === 'new-app') return newApp(rest, io);
  if (verb === 'placement') return placement(rest, io);
  if (verb === 'release') return release(rest, io);
  console.error(USAGE);
  return 2;
}
