/**
 * `loopfactory stack merge` (docs/plan/planning.md, section 8): lands a stack
 * of pull requests bottom-up, up to and including the PR the owner named,
 * when the owner says so.
 *
 *   loopfactory stack merge <pr> [--dry-run] [--repo <owner/name>]
 *
 * Before anything changes it walks down from <pr> to the PR whose base is
 * `main` and refuses unless every PR on the way is open, no draft, from a
 * branch of this repo, by the repo owner or a `trustedAccounts` user ID
 * (docs/plan/security.md, section 14.1; on Forgejo by a member of the owning
 * organisation, `src/stack/trust.ts`), passes the PR-body rules
 * (`handoff --check`), and every branch it will restack is checked out in a
 * clean worktree not pinned to another branch. Bodies without the stack list
 * get it, since after a merge only that list still names the PR above. Then,
 * per PR from the bottom:
 * wait until its checks have finished (up to 30 minutes after a push),
 * squash-merge it only when at least one check ran, all are green, GitHub
 * calls it clean, a trusted user pushed its head and, when another PR merged
 * since its base, `check` passes on its head merged into `origin/main`
 * (`src/stack/merge-check.ts`), and the PR, read once more, is still so
 * (`gh pr merge --squash --match-head-commit`);
 * then restack the PR above it in its own worktree, by merge only:
 *
 *   1. the merged PR's last head is merged in unless it is already there;
 *   2. `main` up to the squash commit (`<squash>^`) is merged in;
 *   3. `git merge -s ours <squash>`: the squash holds work already here;
 *   4. the branch may now differ from the squash only in the PR's own files
 *      (its diff against the PR below): `-s ours` would silently drop
 *      anything else, so the run stops before a push;
 *   5. `origin/main` is merged in, the PR retargeted to `main` if the host has
 *      not, and only then the branch pushed with a plain `git push` (never
 *      forced), so that the checks of the push run for the base it merges into.
 *
 * At the end `handoff --stack` runs for the next bottom PR. `--dry-run`
 * prints the plan and changes nothing. The first problem stops the run and
 * says what is merged, what is restacked and where it stopped; a run again
 * with the same <pr> picks up there.
 *
 * Exit codes: 0 done; 1 stopped; 2 usage error.
 */
import type { Io } from './check.ts';
import { handoff } from './handoff.ts';
import { pullRequestBodyProblems } from './handoff/body-check.ts';
import { listedStack } from './handoff/stack-section.ts';
import { readHarnessConfig } from './harness-config.ts';
import type { HarnessConfig } from './harness-config.ts';
import { HostError } from './host/code-host.ts';
import type { Field, Host, PullRequest } from './host/code-host.ts';
import type { Gh } from './host/github.ts';
import { resolveHost } from './host/resolve.ts';
import { fetchHead, missingLinks, retargeted } from './stack/link.ts';
import { DEFAULT_MERGE_CHECK, checkMergeResult } from './stack/merge-check.ts';
import {
  StackStop,
  listWorktrees,
  mergeIdentity,
  mergeInto,
  orStop,
  worktreeOf,
} from './stack/merge-git.ts';
import { loginHint } from './stack/push.ts';
import { trustOn } from './stack/trust.ts';
import type { Trust } from './stack/trust.ts';
import { git, mainCheckout } from './worktree.ts';
import type { Env } from './worktree.ts';

const USAGE =
  'usage: loopfactory stack merge <pr> [--dry-run] [--repo <owner/name>]';
const MAIN = 'main';
const MAX_STACK = 50;
const POLL_TRIES = 15;
const POLL_MS = 2000;
/** `gh pr merge` waits for GitHub's merge, longer than an ordinary `gh` call. */
const MERGE_TIMEOUT_MS = 120_000;
/** How long a pushed PR's checks may take: 90 polls of 20 s, 30 minutes. */
const CHECK_TRIES = 90;
const CHECK_POLL_MS = 20_000;
const VIEW_FIELDS = [
  'number',
  'state',
  'isDraft',
  'isCrossRepository',
  'baseRefName',
  'headRefName',
  'headRefOid',
  'mergeable',
  'mergeStateStatus',
  'mergeCommit',
  'body',
  'checks',
  'checkCount',
] as const satisfies readonly Field[];
/** The merge states in which GitHub merges without a red or pending check. */
const MERGE_READY = new Set(['CLEAN', 'HAS_HOOKS']);

export async function stackMerge(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
  deps: MergeDeps = {},
): Promise<number> {
  const options = parseMergeArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const ghEnv =
    options.repo === undefined ? env : { ...env, GH_REPO: options.repo };
  const root = await mainCheckout(cwd, env);
  if (root === undefined) {
    io.error(`stack merge: ${cwd} is not in a git repo`);
    return 1;
  }
  const { repo } = options;
  const sleep = deps.sleep ?? ((ms) => Bun.sleep(ms));
  const config = await readHarnessConfig(root);
  const { trustedAccounts } = config;
  let host: Host;
  try {
    host = await resolveHost({ cwd: root, env, repo, sleep, trustedAccounts });
  } catch (error) {
    if (!(error instanceof HostError)) throw error;
    io.error(`stack merge: ${error.message}`);
    return 1;
  }
  const state = new MergeRun(
    { cwd: root, env: ghEnv },
    host,
    config,
    sleep,
    io,
    deps.mergeTimeoutMs ?? MERGE_TIMEOUT_MS,
    deps.mergeCheck ?? DEFAULT_MERGE_CHECK,
  );
  let current: Step | undefined;
  try {
    const { steps, next, links } = await state.plan(options.pr);
    const { onlyHead } = deps;
    const { kind, pr } = steps[0] ?? {};
    const isIt = pr?.number === options.pr && pr.headRefOid === onlyHead;
    if (onlyHead !== undefined && !(kind === 'merge' && isIt))
      throw new StackStop(
        `#${options.pr} is not on ${MAIN} with the commit ${onlyHead.slice(0, 12)} that was checked; run again`,
      );
    if (options.dryRun) {
      io.log('stack merge: plan (dry run, nothing changes):');
      for (const [index, step] of steps.entries())
        io.log(`  ${index + 1}. ${describe(step)}`);
      if (next !== undefined)
        io.log(`  ${steps.length + 1}. handoff --stack --pr ${next.number}`);
      if (steps.length === 0) io.log('  nothing to merge or restack');
      if (links.length > 0)
        io.log(
          `  before the first merge or retarget the stack list goes into ${links.map((link) => `#${link.number}`).join(', ')}`,
        );
      return 0;
    }
    let below: PrView | undefined;
    let head: string | undefined;
    for (const step of steps) {
      current = step;
      if (step.kind === 'restack') {
        below ??= await state.mustView(step.below);
        head = await state.restack(step, below);
      } else {
        below = await state.merge(step.pr.number, head ?? step.pr.headRefOid);
        head = undefined;
      }
    }
    current = undefined;
    if (next !== undefined) {
      const stackArgs = ['--stack', '--pr', String(next.number)];
      if (options.repo !== undefined) stackArgs.push('--repo', options.repo);
      if ((await handoff(stackArgs, io, root, env)) !== 0)
        throw new StackStop(`handoff --stack --pr ${next.number} failed`);
    }
    for (const line of state.progress()) io.log(`stack merge: ${line}`);
    io.log(
      next === undefined
        ? 'stack merge: the stack is fully merged.'
        : `stack merge: next bottom PR: #${next.number} (${next.headRefName}).`,
    );
    return 0;
  } catch (error) {
    if (!(error instanceof StackStop)) throw error;
    io.error(
      [
        `stack merge: ${error.message}`,
        ...(current === undefined ? [] : [`Stopped at: ${describe(current)}.`]),
        ...state.progress(),
        ...(state.changedAnything()
          ? [
              `After fixing it, run loopfactory stack merge ${options.pr} again; it picks up where it stopped.`,
            ]
          : []),
      ].join('\n'),
    );
    return 1;
  }
}

export function parseMergeArgs(
  args: readonly string[],
): MergeOptions | undefined {
  let pr: number | undefined;
  let dryRun = false;
  let repo: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    const value = args[index + 1];
    if (arg === '--dry-run') dryRun = true;
    else if (
      arg === '--repo' &&
      value !== undefined &&
      /^[\w.-]+\/[\w.-]+$/.test(value)
    ) {
      repo = value;
      index += 1;
    } else if (/^#?[1-9]\d*$/.test(arg) && pr === undefined)
      pr = Number(arg.replace('#', ''));
    else return undefined;
  }
  return pr === undefined ? undefined : { pr, dryRun, repo };
}

function describe(step: Step): string {
  return step.kind === 'merge'
    ? `merge #${step.pr.number} (${step.pr.headRefName}) into ${MAIN} as a squash, after check on the merge result if ${MAIN} moved`
    : `restack #${step.pr.number} (${step.pr.headRefName}) in ${step.worktree} onto the squash of #${step.below}`;
}

/** The state of one run: what it merged and restacked so far. */
class MergeRun {
  private readonly merged: number[] = [];
  private readonly restacked: number[] = [];
  /** The PRs of the stack while one of them lacks the stack list. */
  private unlinked: readonly PrView[] = [];
  private readonly gh: Gh;
  private readonly host: Host;
  private readonly trust: Trust;
  private readonly config: HarnessConfig;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly io: Io;
  private readonly mergeTimeoutMs: number;
  private readonly mergeCheck: readonly (readonly string[])[];

  constructor(
    gh: Gh,
    host: Host,
    config: HarnessConfig,
    sleep: (ms: number) => Promise<void>,
    io: Io,
    mergeTimeoutMs: number,
    mergeCheck: readonly (readonly string[])[],
  ) {
    this.gh = gh;
    this.host = host;
    this.trust = trustOn(host, gh, config.trustedAccounts, {
      sleep,
      tries: POLL_TRIES,
      pollMs: POLL_MS,
    });
    this.config = config;
    this.sleep = sleep;
    this.io = io;
    this.mergeTimeoutMs = mergeTimeoutMs;
    this.mergeCheck = mergeCheck;
  }

  /** Every check that needs no change, then the steps in order. */
  async plan(target: number): Promise<Plan> {
    await this.gitOk(this.gh.cwd, ['fetch', '--quiet', 'origin']);
    const { below, chain, next } = await this.walk(target);
    if (chain.length > 0 || next !== undefined) await this.trust.prepare();
    for (const view of chain) await this.trust.refuseAuthor(view.number);
    const first = chain[0] ?? next;
    // The merged PR below the first open one still has to be taken in.
    const pending =
      below !== undefined &&
      first !== undefined &&
      !(await this.squashIn(below, first));
    for (const view of chain) {
      if (view.isDraft)
        throw new StackStop(
          `#${view.number} is a draft; mark it ready for review when it is done`,
        );
      const problems = pullRequestBodyProblems(
        view.body,
        this.config.prBody,
        view.number === target ? next === undefined : false,
      );
      if (problems.length > 0)
        throw new StackStop(
          `the body of #${view.number} fails handoff --check:\n${problems.map((problem) => `  ${problem}`).join('\n')}`,
        );
    }
    const bottom = chain[0];
    if (bottom !== undefined && !pending) this.mergeable(bottom, false);
    const worktrees = await listWorktrees(this.gh.cwd, this.gh.env);
    const steps: Step[] = [];
    const restack = async (view: PrView, from: PrView): Promise<void> => {
      const worktree = await worktreeOf(
        view.headRefName,
        worktrees,
        this.gh.env,
      );
      await this.refuseUnpushed(worktree, view, from);
      // Restack pushes this head on and the merge check may run it: its
      // pusher must be trusted too, not only the pusher of the restack.
      await this.trust.refusePusher({
        number: view.number,
        branch: view.headRefName,
        head: view.headRefOid,
      });
      steps.push({ kind: 'restack', pr: view, below: from.number, worktree });
    };
    // Before a merge the bases still tell the stack; after it only the lists do.
    const linked = [...(pending ? [below] : []), ...chain];
    if (next !== undefined && linked.length > 0) linked.push(next);
    const links = await missingLinks(linked, this.gh.cwd);
    if (links.length > 0) this.unlinked = linked;
    if (pending) await restack(first, below);
    for (const [index, view] of chain.entries()) {
      steps.push({ kind: 'merge', pr: view });
      const upper = chain[index + 1] ?? next;
      if (upper !== undefined) await restack(upper, view);
    }
    return { steps, next, links };
  }

  /**
   * Squash-merges `number` once GitHub shows `head` and its checks have
   * finished; a red check or a merge state other than clean stops.
   */
  async merge(number: number, head: string): Promise<PrView> {
    // First of all, since a workflow may run again when a body changes.
    await this.link();
    await this.settled(number, (view) => view.headRefOid === head);
    const ready = await this.checked(number, head);
    this.mergeable(ready, true);
    await this.trust.refusePusher({
      number,
      branch: ready.headRefName,
      head,
    });
    // Only now, with author and pusher trusted, may the PR's code run.
    await checkMergeResult({
      root: this.gh.cwd,
      env: this.gh.env,
      head,
      number,
      commands: this.mergeCheck,
      log: (line) => this.io.log(line),
    });
    // That can take minutes, and the host merges into whatever base the PR has
    // now, whatever its checks say: it is judged again, with finished checks.
    this.mergeable(await this.checked(number, head), true);
    await this.cancelScheduled(number);
    const answer = await orStop(
      this.host.mergePullRequest(number, head, this.mergeTimeoutMs),
      ({ command, detail }) =>
        `${command} failed (required checks or reviews may be pending; run again once they pass):\n${detail}`,
    );
    // A merge whose answer does not come back may still have happened: read the state.
    const timedOut = answer === 'timed out';
    const view = await this.settled(
      number,
      (found) => found.mergeCommit !== undefined,
    ).catch((error: unknown) => {
      if (!timedOut) throw error;
      throw new StackStop(
        `${this.host.name === 'GitHub' ? `gh pr merge ${number}` : `the merge of #${number}`} timed out after ${this.mergeTimeoutMs / 1000} s and ${this.host.name} does not show #${number} merged; check it on ${this.host.name}, then run again`,
      );
    });
    if (view.state !== 'MERGED' || view.mergeCommit === undefined)
      throw new StackStop(
        `#${number} shows ${view.state} without a merge commit`,
      );
    this.merged.push(number);
    this.io.log(
      `stack merge: merged #${number} as ${view.mergeCommit.slice(0, 12)}`,
    );
    return view;
  }

  async restack(step: RestackStep, below: PrView): Promise<string> {
    const { worktree: dir, pr: view } = step;
    const branch = view.headRefName;
    const squash = below.mergeCommit;
    if (squash === undefined)
      throw new StackStop(`#${below.number} has no merge commit to restack on`);
    const env = this.gh.env;
    await this.gitOk(dir, ['fetch', '--quiet', 'origin']);
    const before = await this.gitOk(dir, ['rev-parse', 'HEAD']);
    if (
      (
        await git(
          ['merge-base', '--is-ancestor', view.headRefOid, before],
          dir,
          env,
        )
      ).code !== 0
    )
      throw new StackStop(
        `${branch} in ${dir} lacks the head of #${view.number} on ${this.host.name} (${view.headRefOid}); pull it first`,
      );
    await this.refuseUnpushed(dir, view, below);
    const identity = await mergeIdentity(this.config.agent, dir, env);
    const merge = (ref: string, message: string, strategy?: string[]) =>
      mergeInto({
        dir,
        env,
        ref,
        message,
        identity,
        ...(strategy === undefined ? {} : { strategy }),
      });
    await merge(
      below.headRefOid,
      `Merge the last head of #${below.number} into ${branch}`,
    );
    await merge(
      `${squash}^`,
      `Merge ${MAIN} up to the squash of #${below.number} into ${branch}`,
    );
    await merge(
      squash,
      `Record the squash of #${below.number} in ${branch}: its work is here`,
      ['-s', 'ours'],
    );
    // The PR's own files: its diff against the PR below, from git. GitHub's
    // file list is the diff against the current base, which after a
    // retarget to main holds the parent's files too.
    const own = new Set(
      lines(
        await this.gitOk(dir, [
          'diff',
          '--name-only',
          `${below.headRefOid}...${view.headRefOid}`,
        ]),
      ),
    );
    const foreign = lines(
      await this.gitOk(dir, ['diff', '--name-only', squash, 'HEAD']),
    ).filter((file) => !own.has(file));
    if (foreign.length > 0)
      throw new StackStop(
        [
          `after git merge -s ours ${squash.slice(0, 12)}, ${branch} differs from ${MAIN} in files that are not #${view.number}'s own:`,
          ...foreign.map((file) => `  ${file}`),
          `-s ours would drop them. Nothing is pushed; the merges are local in ${dir}.`,
          `Bring the missing work in, push it for review, and run again; or drop the merges with git -C ${dir} reset --keep ${before}.`,
        ].join('\n'),
      );
    await merge(`origin/${MAIN}`, `Merge origin/${MAIN} into ${branch}`);
    const head = await this.gitOk(dir, ['rev-parse', 'HEAD']);
    const remote =
      (
        await git(['config', `branch.${branch}.remote`], dir, env)
      ).stdout.trim() || 'origin';
    if ((await this.mustView(view.number)).baseRefName !== MAIN) {
      const wrongBase = `the base of #${view.number} cannot be set to ${MAIN}; nothing is pushed, the merges are local in ${dir}`;
      await this.link();
      // On main a scheduled merge would land there: it goes first.
      await this.cancelScheduled(view.number);
      await orStop(
        this.host.editPullRequest(view.number, { base: MAIN }),
        () => wrongBase,
      );
      if ((await this.mustView(view.number)).baseRefName !== MAIN)
        throw new StackStop(wrongBase);
    }
    await this.cancelScheduled(view.number);
    await this.gitOk(dir, ['push', remote, branch]);
    this.restacked.push(view.number);
    this.io.log(
      `stack merge: restacked #${view.number} (${branch}) in ${dir} onto the squash of #${below.number}`,
    );
    return head;
  }

  async mustView(ref: string | number): Promise<PrView> {
    const view = await this.view(ref);
    if (view === undefined) throw new StackStop(`there is no PR ${ref}`);
    return view;
  }

  progress(): string[] {
    const list = (numbers: readonly number[]): string =>
      numbers.length === 0
        ? 'nothing'
        : numbers.map((number) => `#${number}`).join(', ');
    return [
      `Merged: ${list(this.merged)}.`,
      `Restacked: ${list(this.restacked)}.`,
    ];
  }

  changedAnything(): boolean {
    return this.merged.length + this.restacked.length > 0;
  }

  /** The chain from the bottom to `target`, the merged PR below it, and the PR above `target`. */
  private async walk(target: number): Promise<{
    below: PrView | undefined;
    chain: PrView[];
    next: PrView | undefined;
  }> {
    const top = await this.mustView(target);
    if (top.state === 'MERGED')
      return { below: top, chain: [], next: await this.above(top) };
    if (top.state !== 'OPEN')
      throw new StackStop(`#${target} is ${top.state}; only open PRs merge`);
    const chain = [guarded(top)];
    let below: PrView | undefined;
    let current = top;
    while (current.baseRefName !== MAIN) {
      if (chain.length >= MAX_STACK)
        throw new StackStop(`the stack under #${target} is too deep`);
      const parent = await this.view(current.baseRefName);
      if (parent?.state === 'MERGED') {
        below = parent;
        break;
      }
      if (parent?.state !== 'OPEN')
        throw new StackStop(
          `#${target} is not in the bottom chain of a stack: the base of #${current.number}, ${current.baseRefName}, has ${parent === undefined ? 'no PR' : `only the ${parent.state} PR #${parent.number}`}`,
        );
      if (chain.some((view) => view.number === parent.number))
        throw new StackStop(`the stack under #${target} loops`);
      chain.unshift(guarded(parent));
      current = parent;
    }
    below ??= await this.mergedBelow(chain[0] ?? top);
    return { below, chain, next: await this.above(top) };
  }

  /** The open PR stacked on `view`, if any. */
  private async above(view: PrView): Promise<PrView | undefined> {
    const children = await orStop(
      this.host.pullRequestsOnto(view.headRefName, ['number']),
      (error) => error.message,
    );
    if (children.length > 1)
      throw new StackStop(
        `${view.headRefName} has several open PRs on top (${children.map((child) => `#${child.number}`).join(', ')}); a stack is one line`,
      );
    const number =
      children[0]?.number ??
      (view.state === 'MERGED'
        ? await orStop(
            retargeted(view, MAIN, this.host, this.gh),
            (error) => error.message,
          )
        : undefined);
    return number === undefined
      ? undefined
      : guarded(await this.mustView(number));
  }

  /** The merged PR right below `bottom` (base main) in its stack list. */
  private async mergedBelow(bottom: PrView): Promise<PrView | undefined> {
    const stack = listedStack(bottom.body);
    const index = stack.indexOf(bottom.number);
    const number = index > 0 ? stack[index - 1] : undefined;
    if (number === undefined) return undefined;
    const below = await this.view(number);
    return below?.state === 'MERGED' ? below : undefined;
  }

  /** Whether `view`'s head on GitHub holds `below`'s squash commit. */
  private async squashIn(below: PrView, view: PrView): Promise<boolean> {
    if (below.mergeCommit === undefined)
      throw new StackStop(`#${below.number} is merged but has no merge commit`);
    const ancestor = await git(
      ['merge-base', '--is-ancestor', below.mergeCommit, view.headRefOid],
      this.gh.cwd,
      this.gh.env,
    );
    return ancestor.code === 0;
  }

  /**
   * Refuses a PR that cannot be squash-merged into main now. `final`: right
   * before the merge, when only a clean state with green checks passes;
   * before that, pending checks still pass.
   */
  private mergeable(view: PrView, final: boolean): void {
    if (view.state !== 'OPEN')
      throw new StackStop(`#${view.number} is ${view.state}, not open`);
    if (view.baseRefName !== MAIN)
      throw new StackStop(
        `the base of #${view.number} is ${view.baseRefName}, not ${MAIN}; only the bottom PR merges`,
      );
    if (view.isDraft) throw new StackStop(`#${view.number} is a draft`);
    if (view.mergeable === 'CONFLICTING')
      throw new StackStop(`#${view.number} conflicts with ${MAIN}`);
    if (view.checks === 'failure')
      throw new StackStop(
        `a check of #${view.number} failed; fix it, then run again`,
      );
    if (view.mergeStateStatus === 'BLOCKED')
      throw new StackStop(
        `${this.host.name} blocks merging #${view.number} for now: required checks are pending or failing, or a review is missing. Run again once they pass.`,
      );
    if (final && view.checkCount === 0)
      throw new StackStop(
        `no check ran on the head of #${view.number}; stack merge lands only green checks`,
      );
    if (final && !MERGE_READY.has(view.mergeStateStatus))
      throw new StackStop(
        `#${view.number} is ${view.mergeStateStatus || 'in an unknown state'}, not clean: a check is red or pending, or the branch is behind; run again once it is clean`,
      );
  }

  /** Writes the stack lists: with a PR merged and the next on main, nothing else names both. */
  private async link(): Promise<void> {
    // Read again: a body may have changed while the checks ran.
    const views: PrView[] = [];
    for (const { number } of this.unlinked)
      views.push(await this.mustView(number));
    for (const { number, body } of await missingLinks(views, this.gh.cwd)) {
      await orStop(
        this.host.editPullRequest(number, { body }),
        ({ message }) =>
          `the stack list cannot be written into #${number}, and without it a run again would not find the stack, so this one goes no further:\n${message}`,
      );
      this.io.log(`stack merge: wrote the stack list into #${number}`);
    }
    this.unlinked = [];
  }

  /**
   * Ends a merge of `number` that somebody scheduled on Forgejo: it survives
   * a push, and Forgejo would merge without any of the checks here.
   */
  private async cancelScheduled(number: number): Promise<void> {
    if (this.host.name !== 'Forgejo') return;
    const cancelled = await orStop(
      this.host.cancelScheduledMerge(number),
      (error) =>
        `cannot tell that no merge of #${number} is scheduled, or cancel it; Forgejo would merge it by itself:\n${error.message}`,
    );
    if (cancelled)
      this.io.log(
        `stack merge: cancelled the merge of #${number} that was scheduled on Forgejo for when its checks pass`,
      );
  }

  /** `number` once the checks of `head` have finished, or at once when it is closed. */
  private async checked(number: number, head: string): Promise<PrView> {
    const view = await this.settled(
      number,
      (found) =>
        found.state !== 'OPEN' ||
        found.headRefOid !== head ||
        (found.checks !== 'pending' && found.mergeStateStatus !== 'UNKNOWN'),
      CHECK_TRIES,
      CHECK_POLL_MS,
    ).catch(() => {
      throw new StackStop(
        `the checks of #${number} have not finished; run again once they have`,
      );
    });
    if (view.state === 'OPEN' && view.headRefOid !== head)
      throw new StackStop(
        `#${number} got another head, ${view.headRefOid.slice(0, 12)}, during its check; run again`,
      );
    return view;
  }

  /** `number` once `ready` holds for it, polling a few times. */
  private async settled(
    number: number,
    ready: (view: PrView) => boolean,
    tries = POLL_TRIES,
    pollMs = POLL_MS,
  ): Promise<PrView> {
    let view = await this.mustView(number);
    for (let tried = 1; tried < tries && !ready(view); tried += 1) {
      await this.sleep(pollMs);
      view = await this.mustView(number);
    }
    if (!ready(view))
      throw new StackStop(
        `${this.host.name} does not show #${number} as expected yet; run again`,
      );
    return view;
  }

  /**
   * Refuses when the branch in `dir` has commits that are neither on GitHub,
   * nor in main, nor in the PR below: unreviewed work must not be pushed and
   * merged along. Restack merge commits of a resumed run pass.
   */
  private async refuseUnpushed(
    dir: string,
    view: PrView,
    below: PrView,
  ): Promise<void> {
    await fetchHead(below, { cwd: dir, env: this.gh.env });
    const unpushed = await this.gitOk(dir, [
      'rev-list',
      '--no-merges',
      '--oneline',
      'HEAD',
      '--not',
      view.headRefOid,
      `origin/${MAIN}`,
      below.headRefOid,
    ]);
    if (unpushed !== '')
      throw new StackStop(
        [
          `${view.headRefName} in ${dir} has commits that are not on ${this.host.name}:`,
          ...lines(unpushed).map((line) => `  ${line}`),
          'Push them for review first (or drop them), then run again.',
        ].join('\n'),
      );
  }

  private async view(ref: string | number): Promise<PrView | undefined> {
    return orStop(
      this.host.pullRequest(ref, VIEW_FIELDS),
      ({ command, detail }) => `${command} failed:\n${detail}`,
    );
  }

  private async gitOk(dir: string, args: readonly string[]): Promise<string> {
    const result = await git(args, dir, this.gh.env);
    if (result.code !== 0)
      throw new StackStop(
        `git ${args.join(' ')} failed in ${dir}:\n${result.stderr.trim()}${loginHint(this.host.name, result.stderr)}`,
      );
    return result.stdout.trim();
  }
}

/** `view`, unless its branch is one the run must never merge or push. */
function guarded(view: PrView): PrView {
  if (view.isCrossRepository)
    throw new StackStop(
      `#${view.number} comes from a fork; stack merge handles only this repository's branches`,
    );
  if (view.headRefName === MAIN || view.headRefName === '')
    throw new StackStop(`#${view.number} has no feature head branch`);
  return view;
}

function lines(text: string): string[] {
  return text.split('\n').filter((line) => line !== '');
}

export interface MergeDeps {
  /** Merge only the named PR, straight into `main`, with this head; else stop before any change. */
  readonly onlyHead?: string;
  /** Waits between polls of GitHub; replaced in tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** How long `gh pr merge` may take; default `MERGE_TIMEOUT_MS`. */
  readonly mergeTimeoutMs?: number;
  /** The check of a merge result, command by command; default `bun run check` after an install. */
  readonly mergeCheck?: readonly (readonly string[])[];
}

interface MergeOptions {
  readonly pr: number;
  readonly dryRun: boolean;
  readonly repo: string | undefined;
}

interface Plan {
  readonly steps: readonly Step[];
  /** The bottom PR once the run is done; undefined when nothing is left. */
  readonly next: PrView | undefined;
  /** The bodies that lack the stack list, with it. */
  readonly links: Awaited<ReturnType<typeof missingLinks>>;
}

type Step = MergeStep | RestackStep;

interface MergeStep {
  readonly kind: 'merge';
  readonly pr: PrView;
}

interface RestackStep {
  readonly kind: 'restack';
  readonly pr: PrView;
  /** The merged PR below it, whose squash commit it takes in. */
  readonly below: number;
  readonly worktree: string;
}

/** What a run reads of each PR. */
type PrView = Pick<PullRequest, (typeof VIEW_FIELDS)[number]>;
