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
      await gh.git(['push', '--quiet', 'origin', 'feat/cart']);
      await gh.addPr({
        title: 'feat: a cart',
        body: BODY,
        baseRefName: 'main',
        headRefName: 'feat/cart',
        checks: [{ name: 'check', status: 'COMPLETED', conclusion: 'FAILURE' }],
      });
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
      await gh.git(['push', '--quiet', 'origin', 'feat/cart']);
      const number = await gh.addPr({
        title: 'feat: a cart',
        body: BODY,
        baseRefName: 'main',
        headRefName: 'feat/cart',
        checks: [],
      });
      expect((await run()).lines[0]).toContain('no check ran on the head');
      const appears = async (): Promise<void> =>
        gh.update({
          number,
          pr: {
            checks: [
              { name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' },
            ],
          },
        });
      expect((await run(GREEN, 'feat: a cart', appears)).code).toBe(0);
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
