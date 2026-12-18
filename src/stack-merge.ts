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
 * (docs/plan/security.md, section 14.1), passes the PR-body rules
 * (`handoff --check`), and every branch it will restack is checked out in a
 * clean worktree not pinned to another branch. Then, per PR from the bottom:
 * wait until its checks have finished (up to 30 minutes after a push),
 * squash-merge it only when at least one check ran, all are green, GitHub
 * calls it clean and a trusted user pushed its head
 * (`gh pr merge --squash --match-head-commit`), and restack the PR above it
 * in its own worktree, by merge only:
 *
 *   1. the merged PR's last head is merged in unless it is already there;
 *   2. `main` up to the squash commit (`<squash>^`) is merged in;
 *   3. `git merge -s ours <squash>`: the squash holds work already here;
 *   4. the branch may now differ from the squash only in the PR's own files
 *      (its diff against the PR below): `-s ours` would silently drop
 *      anything else, so the run stops before a push;
 *   5. `origin/main` is merged in, the branch pushed with a plain `git push`
 *      (never forced), and the PR retargeted to `main` if GitHub has not.
 *
 * At the end `handoff --stack` runs for the next bottom PR. `--dry-run`
 * prints the plan and changes nothing. The first problem stops the run and
 * says what is merged, what is restacked and where it stopped; a run again
 * with the same <pr> picks up there.
 *
 * Exit codes: 0 done; 1 stopped; 2 usage error.
 */
import type { Io } from './check.ts';
import { TIMED_OUT, isRecord } from './check/shared.ts';
import { handoff } from './handoff.ts';
import { pullRequestBodyProblems } from './handoff/body-check.ts';
import { NO_PR, run as runGh } from './handoff/gh.ts';
import type { Gh } from './handoff/gh.ts';
import { listedStack } from './handoff/stack-section.ts';
import { readHarnessConfig } from './harness-config.ts';
import type { HarnessConfig } from './harness-config.ts';
import {
  StackStop,
  listWorktrees,
  mergeIdentity,
  mergeInto,
  worktreeOf,
} from './stack/merge-git.ts';
import {
  refuseForeignAuthor,
  refuseForeignPusher,
  trustedIds,
} from './stack/trust.ts';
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
const VIEW_FIELDS =
  'number,state,isDraft,isCrossRepository,baseRefName,headRefName,headRefOid,mergeable,mergeStateStatus,mergeCommit,body,statusCheckRollup';
/** The merge states in which GitHub merges without a red or pending check. */
const MERGE_READY = new Set(['CLEAN', 'HAS_HOOKS']);
const FAILED = new Set([
  'FAILURE',
  'ERROR',
  'CANCELLED',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
  'STALE',
]);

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
  const state = new MergeRun(
    { cwd: root, env: ghEnv },
    await readHarnessConfig(root),
    deps.sleep ?? ((ms) => Bun.sleep(ms)),
    io,
    deps.mergeTimeoutMs ?? MERGE_TIMEOUT_MS,
  );
  let current: Step | undefined;
  try {
    const { steps, next } = await state.plan(options.pr);
    if (options.dryRun) {
      io.log('stack merge: plan (dry run, nothing changes):');
      for (const [index, step] of steps.entries())
        io.log(`  ${index + 1}. ${describe(step)}`);
      if (next !== undefined)
        io.log(`  ${steps.length + 1}. handoff --stack --pr ${next.number}`);
      if (steps.length === 0) io.log('  nothing to merge or restack');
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

/** A PR as `gh pr view --json` describes it; throws on an invalid answer. */
export function parseView(json: string): PrView {
  const view: unknown = JSON.parse(json);
  if (!isRecord(view) || typeof view.number !== 'number')
    throw new StackStop('gh returned an invalid PR');
  const text = (value: unknown, key: string): string => {
    const field = isRecord(value) ? value[key] : undefined;
    return typeof field === 'string' ? field : '';
  };
  const squash = text(view.mergeCommit, 'oid');
  return {
    number: view.number,
    state: text(view, 'state'),
    isDraft: view.isDraft === true,
    isCrossRepository: view.isCrossRepository === true,
    baseRefName: text(view, 'baseRefName'),
    headRefName: text(view, 'headRefName'),
    headRefOid: text(view, 'headRefOid'),
    mergeable: text(view, 'mergeable'),
    mergeStateStatus: text(view, 'mergeStateStatus'),
    mergeCommit: squash === '' ? undefined : squash,
    body: text(view, 'body'),
    checks: checksOf(view.statusCheckRollup),
    checkCount: Array.isArray(view.statusCheckRollup)
      ? view.statusCheckRollup.length
      : 0,
  };
}

/**
 * The checks of a PR head in one word: `failure` when any check failed,
 * `pending` while any runs or waits, `success` otherwise (none counts).
 */
export function checksOf(rollup: unknown): Checks {
  const items = Array.isArray(rollup) ? rollup.filter(isRecord) : [];
  const word = (item: Record<string, unknown>, key: string): string => {
    const value = item[key];
    return typeof value === 'string' ? value.toUpperCase() : '';
  };
  if (
    items.some(
      (item) =>
        FAILED.has(word(item, 'conclusion')) || FAILED.has(word(item, 'state')),
    )
  )
    return 'failure';
  const pending = items.some((item) =>
    'status' in item
      ? word(item, 'status') !== 'COMPLETED'
      : ['PENDING', 'EXPECTED', ''].includes(word(item, 'state')),
  );
  return pending ? 'pending' : 'success';
}

function describe(step: Step): string {
  return step.kind === 'merge'
    ? `merge #${step.pr.number} (${step.pr.headRefName}) into ${MAIN} as a squash`
    : `restack #${step.pr.number} (${step.pr.headRefName}) in ${step.worktree} onto the squash of #${step.below}`;
}

/** The state of one run: what it merged and restacked so far. */
class MergeRun {
  private readonly merged: number[] = [];
  private readonly restacked: number[] = [];
  private trusted: ReadonlySet<number> = new Set();
  private readonly gh: Gh;
  private readonly config: HarnessConfig;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly io: Io;
  private readonly mergeTimeoutMs: number;

  constructor(
    gh: Gh,
    config: HarnessConfig,
    sleep: (ms: number) => Promise<void>,
    io: Io,
    mergeTimeoutMs: number,
  ) {
    this.gh = gh;
    this.config = config;
    this.sleep = sleep;
    this.io = io;
    this.mergeTimeoutMs = mergeTimeoutMs;
  }

  /** Every check that needs no change, then the steps in order. */
  async plan(target: number): Promise<Plan> {
    await this.gitOk(this.gh.cwd, ['fetch', '--quiet', 'origin']);
    const { below, chain, next } = await this.walk(target);
    if (chain.length > 0)
      this.trusted = await trustedIds(this.gh, this.config.trustedAccounts);
    for (const view of chain)
      await refuseForeignAuthor(this.gh, view.number, this.trusted);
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
      steps.push({ kind: 'restack', pr: view, below: from.number, worktree });
    };
    if (pending) await restack(first, below);
    for (const [index, view] of chain.entries()) {
      steps.push({ kind: 'merge', pr: view });
      const upper = chain[index + 1] ?? next;
      if (upper !== undefined) await restack(upper, view);
    }
    return { steps, next };
  }

  /**
   * Squash-merges `number` once GitHub shows `head` and its checks have
   * finished; a red check or a merge state other than clean stops.
   */
  async merge(number: number, head: string): Promise<PrView> {
    await this.settled(number, (view) => view.headRefOid === head);
    const ready = await this.settled(
      number,
      (view) =>
        view.checks !== 'pending' && view.mergeStateStatus !== 'UNKNOWN',
      CHECK_TRIES,
      CHECK_POLL_MS,
    ).catch(() => {
      throw new StackStop(
        `the checks of #${number} have not finished; run again once they have`,
      );
    });
    this.mergeable(ready, true);
    await refuseForeignPusher({
      gh: this.gh,
      number,
      branch: ready.headRefName,
      head,
      trusted: this.trusted,
      sleep: this.sleep,
      tries: POLL_TRIES,
      pollMs: POLL_MS,
    });
    const merged = await runGh(
      this.gh,
      ['pr', 'merge', String(number), '--squash', '--match-head-commit', head],
      this.mergeTimeoutMs,
    );
    // A merge whose answer does not come back may still have happened: read the state.
    const timedOut = merged.code === TIMED_OUT;
    if (merged.code !== 0 && !timedOut)
      throw new StackStop(
        `gh pr merge ${number} failed (required checks or reviews may be pending; run again once they pass):\n${merged.stderr.trim()}`,
      );
    const view = await this.settled(
      number,
      (found) => found.mergeCommit !== undefined,
    ).catch((error: unknown) => {
      if (!timedOut) throw error;
      throw new StackStop(
        `gh pr merge ${number} timed out after ${this.mergeTimeoutMs / 1000} s and GitHub does not show #${number} merged; check it on GitHub, then run again`,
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
        `${branch} in ${dir} lacks the head of #${view.number} on GitHub (${view.headRefOid}); pull it first`,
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
    await this.gitOk(dir, ['push', remote, branch]);
    if ((await this.mustView(view.number)).baseRefName !== MAIN) {
      const edited = await runGh(this.gh, [
        'pr',
        'edit',
        String(view.number),
        '--base',
        MAIN,
      ]);
      if (
        edited.code !== 0 ||
        (await this.mustView(view.number)).baseRefName !== MAIN
      )
        throw new StackStop(
          `#${view.number} is pushed, but its base is not ${MAIN}`,
        );
    }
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
    const listed = await runGh(this.gh, [
      'pr',
      'list',
      '--base',
      view.headRefName,
      '--state',
      'open',
      '--json',
      'number',
    ]);
    if (listed.code !== 0)
      throw new StackStop(`gh pr list: ${listed.stderr.trim()}`);
    const parsed: unknown = JSON.parse(listed.stdout);
    const children = Array.isArray(parsed)
      ? parsed.flatMap((entry: unknown) =>
          isRecord(entry) && typeof entry.number === 'number'
            ? [entry.number]
            : [],
        )
      : [];
    if (children.length > 1)
      throw new StackStop(
        `${view.headRefName} has several open PRs on top (${children.map((number) => `#${number}`).join(', ')}); a stack is one line`,
      );
    let number = children[0];
    if (number === undefined && view.state === 'MERGED') {
      // A merged PR's child is retargeted to main: its stack list names it.
      const stack = listedStack(view.body);
      const index = stack.indexOf(view.number);
      number = index < 0 ? undefined : stack[index + 1];
    }
    if (number === undefined) return undefined;
    const child = await this.mustView(number);
    if (child.state !== 'OPEN') return undefined;
    if (child.baseRefName !== view.headRefName && child.baseRefName !== MAIN)
      return undefined;
    // A child taken from the editable stack list must hold the merged PR's
    // head; an unrelated PR on main is not restacked onto it.
    if (child.baseRefName !== view.headRefName) {
      const holds = await git(
        ['merge-base', '--is-ancestor', view.headRefOid, child.headRefOid],
        this.gh.cwd,
        this.gh.env,
      );
      if (holds.code !== 0) return undefined;
    }
    return guarded(child);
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
        `GitHub blocks merging #${view.number} for now: required checks are pending or failing, or a review is missing. Run again once they pass.`,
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
        `GitHub does not show #${number} as expected yet; run again`,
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
    const known = await git(
      ['cat-file', '-e', `${below.headRefOid}^{commit}`],
      dir,
      this.gh.env,
    );
    if (known.code !== 0)
      await this.gitOk(dir, [
        'fetch',
        '--quiet',
        'origin',
        `pull/${below.number}/head`,
      ]);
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
          `${view.headRefName} in ${dir} has commits that are not on GitHub:`,
          ...lines(unpushed).map((line) => `  ${line}`),
          'Push them for review first (or drop them), then run again.',
        ].join('\n'),
      );
  }

  private async view(ref: string | number): Promise<PrView | undefined> {
    const result = await runGh(this.gh, [
      'pr',
      'view',
      String(ref),
      '--json',
      VIEW_FIELDS,
    ]);
    if (result.code === 0) return parseView(result.stdout);
    if (NO_PR.test(result.stderr)) return undefined;
    throw new StackStop(`gh pr view ${ref} failed:\n${result.stderr.trim()}`);
  }

  private async gitOk(dir: string, args: readonly string[]): Promise<string> {
    const result = await git(args, dir, this.gh.env);
    if (result.code !== 0)
      throw new StackStop(
        `git ${args.join(' ')} failed in ${dir}:\n${result.stderr.trim()}`,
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
  /** Waits between polls of GitHub; replaced in tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** How long `gh pr merge` may take; default `MERGE_TIMEOUT_MS`. */
  readonly mergeTimeoutMs?: number;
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

export interface PrView {
  readonly number: number;
  readonly state: string;
  readonly isDraft: boolean;
  /** The head branch lives in a fork. */
  readonly isCrossRepository: boolean;
  readonly baseRefName: string;
  readonly headRefName: string;
  readonly headRefOid: string;
  readonly mergeable: string;
  /** CLEAN, BLOCKED, BEHIND, DIRTY, UNSTABLE, UNKNOWN… */
  readonly mergeStateStatus: string;
  /** The squash commit of a merged PR. */
  readonly mergeCommit: string | undefined;
  readonly body: string;
  readonly checks: Checks;
  /** How many checks and statuses the head has. */
  readonly checkCount: number;
}

type Checks = 'success' | 'pending' | 'failure';
