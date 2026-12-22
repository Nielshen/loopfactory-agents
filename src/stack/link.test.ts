import { describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { handoff } from '../handoff.ts';
import { listedStack } from '../handoff/stack-section.ts';
import { stackMerge } from '../stack-merge.ts';
import { fakeGithub } from './fake-github.ts';
import type { FakeGithub } from './fake-github.ts';
import { missingLinks } from './link.ts';

const SLOW = 60_000;
const BODY =
  '## Summary\n\nx\n\n## Findings\n\nNone.\n\n<!-- handoff:start -->\n## Handoff\n\nState: ready.\nFriction: none\n<!-- handoff:end -->\n';
const SILENT = { log: (): void => undefined, error: (): void => undefined };

/** `feat/a` (PR #1) under `feat/b` (PR #2), each in a worktree of its own. */
async function pair(isRetargeting: boolean): Promise<FakeGithub> {
  const gh = await fakeGithub('lf-link-', { retarget: isRetargeting });
  for (const [name, base] of [
    ['a', 'main'],
    ['b', 'feat/a'],
  ] as const) {
    const dir = join(gh.root, name);
    const branch = `feat/${name}`;
    await gh.git(['worktree', 'add', '--quiet', '-b', branch, dir, base]);
    await commit(gh, name, `${name}.ts`);
    await gh.addPr({
      title: `feat: ${name}`,
      body: BODY,
      baseRefName: base,
      headRefName: branch,
    });
  }
  return gh;
}

async function commit(
  gh: FakeGithub,
  name: string,
  file: string,
): Promise<void> {
  const dir = join(gh.root, name);
  await writeFile(join(dir, file), 'export {};\n');
  await gh.git(['add', '.'], dir);
  await gh.git(['commit', '--quiet', '-m', `feat: ${file}`], dir);
  await gh.git(['push', '--quiet', 'origin', `feat/${name}`], dir);
}

/** The exit code of `stack merge <pr>` and all it printed. */
async function merge(gh: FakeGithub, pr: string): Promise<string> {
  const said: string[] = [];
  const say = (line: string): number => said.push(line);
  const code = await stackMerge(
    [pr],
    { log: say, error: say },
    gh.repo,
    gh.env,
    {
      sleep: async () => Promise.resolve(),
      mergeCheck: [['git', 'status']],
    },
  );
  return `${code} ${said.join('\n')}`;
}

/** Merges #1 while every push fails: #2 is on `main` then, without a restack. */
async function mergeWithoutPush(gh: FakeGithub): Promise<string> {
  const nowhere = join(gh.root, 'nowhere');
  await gh.git(['config', 'remote.origin.pushurl', nowhere]);
  const said = await merge(gh, '1');
  await gh.git(['config', '--unset', 'remote.origin.pushurl']);
  return said;
}

const bases = async (gh: FakeGithub): Promise<string[]> =>
  (await gh.state()).prs.map((pr) => `${pr.state} ${pr.baseRefName}`);

describe('a push that fails after the merge', () => {
  test.each([
    { isListed: false, isRetargeting: false, again: '1' },
    { isListed: false, isRetargeting: true, again: '1' },
    { isListed: true, isRetargeting: false, again: '1' },
    { isListed: true, isRetargeting: true, again: '1' },
    { isListed: false, isRetargeting: false, again: '2' },
    { isListed: false, isRetargeting: true, again: '2' },
    { isListed: true, isRetargeting: false, again: '2' },
  ])(
    'is made up for by a run again: %o',
    async ({ isListed, isRetargeting, again }) => {
      const gh = await pair(isRetargeting);
      if (isListed) {
        const args = ['--stack', '--pr', '2'];
        expect(await handoff(args, SILENT, gh.repo, gh.env)).toBe(0);
        // The PR above lacks the last commit of the one below.
        await commit(gh, 'a', 'late.ts');
      }
      const failed = await mergeWithoutPush(gh);
      expect(failed).toStartWith('1 ');
      expect(failed).toContain('Stopped at: restack #2');
      expect(failed.includes('wrote the stack list into #1')).toBe(!isListed);
      expect(await bases(gh)).toEqual(['MERGED main', 'OPEN main']);
      const second = await merge(gh, again);
      expect(second).toStartWith('0 ');
      expect(second).toContain('stack merge: restacked #2 (feat/b)');
      if (again === '1') {
        expect(second).toEndWith('stack merge: next bottom PR: #2 (feat/b).');
        expect(await merge(gh, '2')).toStartWith('0 ');
      }
      expect(await bases(gh)).toEqual(['MERGED main', 'MERGED main']);
    },
    SLOW,
  );

  test(
    'is found by the commits when the lists are gone',
    async () => {
      const gh = await pair(false);
      await mergeWithoutPush(gh);
      for (const number of [1, 2])
        await gh.update({ number, pr: { body: BODY } });
      const again = await merge(gh, '1');
      expect(again).toContain('stack merge: restacked #2 (feat/b)');
      expect(again).not.toContain('fully merged');
    },
    SLOW,
  );
});

test(
  'nothing is merged when a list cannot be written',
  async () => {
    const gh = await pair(false);
    await gh.update({
      number: 2,
      pr: { body: `${BODY}<!-- stack:start -->\n` },
    });
    const said = await merge(gh, '1');
    expect(said).toStartWith('1 stack merge: the body of #2 takes no stack');
    expect(await bases(gh)).toEqual(['OPEN main', 'OPEN feat/a']);
  },
  SLOW,
);

test('the bases win over a list that says something else', async () => {
  const pr = (number: number, body = BODY) => ({
    number,
    body,
    headRefName: `feat/${number}`,
  });
  const written = async (...prs: ReturnType<typeof pr>[]) =>
    missingLinks(prs, import.meta.dir);
  const [first] = await written(pr(5), pr(9));
  expect(listedStack(first?.body ?? '')).toEqual([5, 9]);
  expect(await written(pr(5, first?.body), pr(9, first?.body))).toEqual([]);
  // #7 was between them once; #3 and #11 stay where they were.
  const old = (first?.body ?? '')
    .replace('1. **#5**', '1. #3\n2. **#5**')
    .replace('2. #9', '3. #7\n4. #9\n5. #11');
  expect(listedStack(old)).toEqual([3, 5, 7, 9, 11]);
  const lists = (await written(pr(5, old), pr(9))).map(({ body }) =>
    listedStack(body),
  );
  expect(lists).toEqual([
    [3, 5, 9, 11],
    [3, 5, 9, 11],
  ]);
  expect(await written(pr(5))).toEqual([]);
});
