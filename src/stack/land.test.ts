import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stack } from '../stack.ts';
import { fakeGithub } from './fake-github.ts';
import type { FakeGithub } from './fake-github.ts';
import { land } from './land.ts';

const BODY =
  '## Summary\n\nx\n\n## Findings\n\nNone.\n\n<!-- handoff:start -->\n## Handoff\n\nState: ready.\nFriction: none\n<!-- handoff:end -->\n';
const SLOW = 30_000;
const GREEN = [['true']];
const check = (conclusion: string): Record<string, string> => ({
  name: 'check',
  status: 'COMPLETED',
  conclusion,
});

/** A branch `feat/cart` with one commit, checked out in the repo. */
async function branch(): Promise<Fixture> {
  const gh = await fakeGithub('lf-stack-land-');
  await gh.git(['switch', '--quiet', '-c', 'feat/cart']);
  await commit(gh, gh.repo, 'cart.ts', 'feat: cart');
  const body = join(gh.root, 'body.md');
  await writeFile(body, BODY);
  const env = { ...gh.env, LOOPFACTORY_STATE_DIR: join(gh.root, 'state') };
  const run = async (
    mergeCheck: readonly (readonly string[])[] = GREEN,
    title = 'feat: a cart',
    sleep = async (): Promise<void> => Promise.resolve(),
  ): Promise<{ code: number; lines: string[] }> => {
    const lines: string[] = [];
    const io = {
      log: (l: string) => lines.push(l),
      error: (l: string) => lines.push(l),
    };
    const args = ['--title', title, '--body', body];
    const deps = { mergeCheck, sleep };
    return { code: await land(args, io, gh.repo, env, deps), lines };
  };
  return { gh, body, run };
}

async function commit(
  gh: FakeGithub,
  dir: string,
  file: string,
  message: string,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, file), `${message}\n`);
  await gh.git(['add', '.'], dir);
  await gh.git(['commit', '--quiet', '-m', message], dir);
}

/** The branch pushed, with an open pull request on `main` unless `pr` says otherwise. */
async function opened(
  gh: FakeGithub,
  pr: Partial<Parameters<FakeGithub['addPr']>[0]> = {},
): Promise<number> {
  await gh.git(['push', '--quiet', 'origin', 'feat/cart']);
  return gh.addPr({
    title: 'feat: a cart',
    body: BODY,
    baseRefName: 'main',
    headRefName: 'feat/cart',
    ...pr,
  });
}

/** Another pull request merged since: `main` on the origin holds `file`. */
async function moveMain(gh: FakeGithub, file: string): Promise<void> {
  const dir = join(gh.root, 'other');
  await gh.git(['worktree', 'add', '--quiet', '-b', 'other', dir, 'main']);
  await commit(gh, dir, file, 'feat: other');
  await gh.git(['push', '--quiet', 'origin', 'other:main'], dir);
}

describe('stack land', () => {
  test(
    'merges main in, checks, opens the pull request and merges it: one line',
    async () => {
      const { gh, run } = await branch();
      await moveMain(gh, 'other.ts');
      const seen = [['sh', '-c', 'test -f other.ts && test -f cart.ts']];
      expect(await run(seen)).toEqual({
        code: 0,
        lines: ['stack land: #1 merged: feat: a cart'],
      });
      const [pr] = (await gh.state()).prs;
      expect(pr).toMatchObject({ state: 'MERGED', title: 'feat: a cart' });
      await gh.git(['fetch', '--quiet', 'origin']);
      expect(await gh.git(['show', 'origin/main:cart.ts'])).toBe('feat: cart');
      // Never a draft: its skipped checks would stay on the head.
      expect((await gh.calls()).flat()).not.toContain('--draft');
      // Once more: the branch holds nothing new.
      expect(await run()).toEqual({
        code: 1,
        lines: ['stack land: nothing to land: main holds all of feat/cart'],
      });
      expect((await gh.state()).prs).toHaveLength(1);
    },
    SLOW,
  );

  test(
    'a red check stops before anything is pushed and shows its output',
    async () => {
      const { gh, run } = await branch();
      const red = [['sh', '-c', 'echo "FAIL  types"; exit 1']];
      const { code, lines } = await run(red);
      expect(code).toBe(1);
      expect(lines.join('\n')).toContain('fails:\nFAIL  types');
      expect((await gh.state()).prs).toEqual([]);
      expect(await gh.git(['ls-remote', 'origin', 'feat/cart'])).toBe('');
      // Fixed: the same call goes on.
      expect((await run()).code).toBe(0);
    },
    SLOW,
  );

  test(
    'a conflict is undone and named',
    async () => {
      const { gh, run } = await branch();
      await moveMain(gh, 'cart.ts');
      expect(await run()).toEqual({
        code: 1,
        lines: [
          'stack land: conflicts with main (the merge is undone) in:\ncart.ts',
        ],
      });
      expect(await gh.git(['status', '--porcelain'])).toBe('');
    },
    SLOW,
  );

  test(
    'a red check on the host leaves the pull request open',
    async () => {
      const { gh, run } = await branch();
      await opened(gh, { checks: [check('FAILURE')] });
      const { code, lines } = await run();
      expect(code).toBe(1);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toStartWith('stack land: stack merge: ');
      expect((await gh.state()).prs[0]?.state).toBe('OPEN');
    },
    SLOW,
  );

  test(
    'waits for the first check of a new pull request, and lands nothing without one',
    async () => {
      const { gh, run } = await branch();
      // What a draft leaves behind: skipped is not run.
      const number = await opened(gh, { checks: [check('SKIPPED')] });
      expect((await run()).lines[0]).toContain('no check ran on the head');
      const appears = async (): Promise<void> =>
        gh.update({ number, pr: { checks: [check('SUCCESS')] } });
      expect((await run(GREEN, 'feat: a cart', appears)).code).toBe(0);
    },
    SLOW,
  );

  test(
    'refuses a stacked pull request and a draft before the check, and merges nothing',
    async () => {
      const { gh, run } = await branch();
      await gh.git(['push', '--quiet', 'origin', 'main:feat/base']);
      await gh.addPr({
        title: 'feat: base',
        body: BODY,
        baseRefName: 'main',
        headRefName: 'feat/base',
      });
      const number = await opened(gh, { baseRefName: 'feat/base' });
      const never = [['sh', '-c', 'echo checked; exit 1']];
      expect(await run(never)).toEqual({
        code: 1,
        lines: [
          'stack land: #2 is stacked on feat/base, not on main; land a stack with stack merge',
        ],
      });
      await gh.update({ number, pr: { baseRefName: 'main', isDraft: true } });
      expect((await run(never)).lines[0]).toContain('#2 is a draft');
      const states = (await gh.state()).prs.map((pr) => pr.state);
      expect(states).toEqual(['OPEN', 'OPEN']);
    },
    SLOW,
  );

  test(
    'lands only the commit it checked',
    async () => {
      const { gh, run } = await branch();
      const add = 'echo x > late.ts; git add .; git commit --quiet -m late';
      const late = await run([['sh', '-c', add]]);
      expect(late.code).toBe(1);
      expect(late.lines[0]).toContain('changed during the check');
      expect(await gh.git(['ls-remote', 'origin', 'feat/cart'])).toBe('');
      const edit = await run([['sh', '-c', 'echo y > late.ts']]);
      expect(edit.lines[0]).toContain('uncommitted changes');
      await gh.git(['checkout', '--quiet', 'late.ts']);

      // Somebody pushes while the host's checks run.
      const number = await opened(gh, { checks: [] });
      const other = join(gh.root, 'other');
      await gh.git(['worktree', 'add', '--quiet', '--detach', other]);
      let isPushed = false;
      const push = async (): Promise<void> => {
        if (isPushed) return;
        isPushed = true;
        await commit(gh, other, 'theirs.ts', 'feat: theirs');
        await gh.git(['push', '--quiet', 'origin', 'HEAD:feat/cart'], other);
        await gh.update({ number, pr: { checks: [check('SUCCESS')] } });
      };
      const theirs = await run(GREEN, 'feat: a cart', push);
      expect(theirs.code).toBe(1);
      expect(theirs.lines[0]).toContain('is not on main with the commit');
      expect((await gh.state()).prs[0]?.state).toBe('OPEN');
    },
    SLOW,
  );

  test(
    'waits while a required check is pending, and stops on a block that stays',
    async () => {
      const { gh, run } = await branch();
      const number = await opened(gh, {
        mergeStateStatus: 'BLOCKED',
        checks: [{ name: 'check', status: 'IN_PROGRESS' }],
      });
      let polls = 0;
      // Longer than a new pull request may go without a check; then a moment
      // in which the check is green and the host still blocks.
      const finishes = async (): Promise<void> => {
        polls += 1;
        if (polls === 15)
          await gh.update({ number, pr: { checks: [check('SUCCESS')] } });
        if (polls === 17)
          await gh.update({ number, pr: { mergeStateStatus: 'CLEAN' } });
      };
      expect((await run(GREEN, 'feat: a cart', finishes)).code).toBe(0);
      expect(polls).toBe(17);

      const blocked = await branch();
      await opened(blocked.gh, { mergeStateStatus: 'BLOCKED' });
      const { code, lines } = await blocked.run();
      expect(code).toBe(1);
      expect(lines[0]).toContain('GitHub blocks merging #1');
    },
    2 * SLOW,
  );

  test(
    'gives an open pull request the title and body of the call',
    async () => {
      const { gh, run } = await branch();
      await opened(gh, { title: 'feat: old', body: 'old' });
      expect((await run()).lines).toEqual([
        'stack land: #1 merged: feat: a cart',
      ]);
      const [pr] = (await gh.state()).prs;
      expect(pr).toMatchObject({ title: 'feat: a cart', body: BODY });
    },
    SLOW,
  );

  test(
    'a long red output is shown from its first failure on',
    async () => {
      const { run } = await branch();
      const long =
        'echo "ok    secrets"; echo "FAIL  tests (exit 1)"; echo "  (fail) adds up"; seq 100; exit 1';
      const { lines } = await run([['sh', '-c', long]]);
      expect(lines[0]).toContain(
        ':\nFAIL  tests (exit 1)\n  (fail) adds up\n1',
      );
      expect(lines[0]).not.toContain('secrets\n');
    },
    SLOW,
  );

  test(
    'refuses uncommitted work, a wrong title or body, main, and a wrong call',
    async () => {
      const { gh, body, run } = await branch();
      expect((await run(GREEN, 'a cart')).code).toBe(1);
      await writeFile(body, '## Summary\n\nx\n');
      expect((await run()).lines.join('\n')).toContain('Findings');
      await writeFile(join(gh.repo, 'new.ts'), 'x\n');
      expect((await run()).lines[0]).toContain('uncommitted changes');
      await gh.git(['stash', '--quiet', '--include-untracked']);
      await gh.git(['switch', '--quiet', 'main']);
      expect((await run()).lines).toEqual([
        'stack land: main is no branch to land',
      ]);
      expect((await gh.state()).prs).toEqual([]);
      const io = { log: () => undefined, error: () => undefined };
      expect(await stack(['land'], io, gh.repo, gh.env)).toBe(2);
    },
    SLOW,
  );
});

interface Fixture {
  readonly gh: FakeGithub;
  readonly body: string;
  readonly run: (
    mergeCheck?: readonly (readonly string[])[],
    title?: string,
    sleep?: () => Promise<void>,
  ) => Promise<{ code: number; lines: string[] }>;
}
