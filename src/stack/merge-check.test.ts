import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkMergeResult } from './merge-check.ts';
import { StackStop } from './merge-git.ts';
import { tempRepo } from './test-repo.ts';
import type { TempRepo } from './test-repo.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

/** A pushed branch `feat/x` and a `main` that moved past its base; the branch head. */
async function movedMain(): Promise<{ repo: TempRepo; head: string }> {
  const repo = await tempRepo('lf-merge-check-');
  made.push(repo.root);
  await repo.git(['switch', '--quiet', '-c', 'feat/x']);
  await writeFile(join(repo.repo, 'x.txt'), 'x\n');
  await repo.git(['add', '.']);
  await repo.git(['commit', '--quiet', '-m', 'feat: x']);
  await repo.git(['push', '--quiet', 'origin', 'feat/x']);
  const head = await repo.git(['rev-parse', 'HEAD']);
  await repo.git(['switch', '--quiet', 'main']);
  await writeFile(join(repo.repo, 'y.txt'), 'y\n');
  await repo.git(['add', '.']);
  await repo.git(['commit', '--quiet', '-m', 'feat: y (#7)']);
  await repo.git(['push', '--quiet', 'origin', 'main']);
  return { repo, head };
}

/** A check that moves origin's main on its first `moves` runs and counts its runs in `count`. */
function movingCheck(count: string, moves: number): string[][] {
  return [
    [
      'sh',
      '-c',
      [
        `n=$(cat "${count}" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "${count}"`,
        `if [ $n -le ${moves} ]; then`,
        '  c=$(git commit-tree -p origin/main -m "feat: another (#8)" "origin/main^{tree}")',
        '  git push --quiet origin "$c:refs/heads/main"',
        'fi',
      ].join('\n'),
    ],
  ];
}

async function runs(count: string): Promise<number> {
  return Number((await Bun.file(count).text()).trim());
}

describe('checkMergeResult', () => {
  test('checks again while main moves, and merges once a check saw the current main', async () => {
    const { repo, head } = await movedMain();
    const count = join(repo.root, 'count');
    const checked = await checkMergeResult({
      root: repo.repo,
      env: repo.env,
      head,
      number: 1,
      commands: movingCheck(count, 2),
      log: () => undefined,
      maxRounds: 3,
    });
    // Three checks: main moved during the first two, not during the last.
    expect(await runs(count)).toBe(3);
    expect(checked).toBe(await repo.git(['rev-parse', 'origin/main']));
    expect(await repo.git(['worktree', 'list'])).not.toContain(
      'loopfactory-merge-check',
    );
  }, 30_000);

  test('stops after the last round when main keeps moving', async () => {
    const { repo, head } = await movedMain();
    const count = join(repo.root, 'count');
    const stopped = await checkMergeResult({
      root: repo.repo,
      env: repo.env,
      head,
      number: 1,
      commands: movingCheck(count, 99),
      log: () => undefined,
      maxRounds: 3,
    }).catch((error: unknown) => error);
    expect(stopped).toBeInstanceOf(StackStop);
    expect(String(stopped)).toContain('main moved during each of 3 checks');
    expect(await runs(count)).toBe(3);
  }, 30_000);

  test('a check past its deadline is killed with its whole process group', async () => {
    const { repo, head } = await movedMain();
    const marker = join(repo.root, 'grandchild-ran');
    const stopped = await checkMergeResult({
      root: repo.repo,
      env: { ...repo.env, MARKER: marker },
      head,
      number: 1,
      commands: [['sh', '-c', '(sleep 1; touch "$MARKER") & sleep 30']],
      log: () => undefined,
      timeoutMs: 300,
    }).catch((error: unknown) => error);
    expect(String(stopped)).toContain('timed out on #1 merged into main');
    await Bun.sleep(1500);
    expect(await Bun.file(marker).exists()).toBe(false);
  }, 30_000);

  test('a signing setup or a failing hook does not fail the throwaway merge', async () => {
    const { repo, head } = await movedMain();
    await repo.git(['config', 'commit.gpgsign', 'true']);
    await repo.git(['config', 'gpg.program', 'false']);
    const hooks = join(repo.root, 'hooks');
    await mkdir(hooks);
    await writeFile(join(hooks, 'pre-merge-commit'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755,
    });
    await repo.git(['config', 'core.hooksPath', hooks]);
    const checked = await checkMergeResult({
      root: repo.repo,
      env: repo.env,
      head,
      number: 1,
      commands: [['true']],
      log: () => undefined,
    });
    expect(checked).toBe(await repo.git(['rev-parse', 'origin/main']));
  }, 30_000);
});
