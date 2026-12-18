import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ignoreArgs, runCached } from '../check.ts';
import type { Tool } from '../check.ts';
import { exec } from './shared.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function temp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `lf-test-${prefix}`));
  made.push(dir);
  return dir;
}

async function git(root: string, ...args: string[]): Promise<void> {
  const result = await exec(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: root },
  );
  if (result.code !== 0) throw new Error(result.stderr);
}

async function repo(): Promise<string> {
  const root = await temp('lf-run-cached-');
  await git(root, 'init', '-q', '-b', 'main');
  await writeFile(join(root, 'a.ts'), 'a\n');
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', 'init');
  return root;
}

/** A tool that counts its runs in a file outside the repo, then runs `then`. */
async function counting(
  name: string,
  then = 'exit 0',
): Promise<{ tool: Tool; runs: () => Promise<number> }> {
  const counter = join(await temp('lf-run-count-'), 'runs');
  return {
    tool: {
      name,
      command: ['sh', '-c', `echo x >> '${counter}'; ${then}`],
      args: [],
      env: process.env,
    },
    runs: async () =>
      (await readFile(counter, 'utf8').catch(() => '')).split('\n').length - 1,
  };
}

describe('runCached', () => {
  test('a pass is not run again on the same files, and runs again once they change', async () => {
    const root = await repo();
    const { tool, runs } = await counting('types');
    expect((await runCached(root, [tool], true))[0]?.notes).toBeUndefined();
    const [cached] = await runCached(root, [tool], true);
    expect(cached?.code).toBe(0);
    expect(cached?.notes).toEqual([
      'passed before on these files (--no-cache runs it)',
    ]);
    expect(await runs()).toBe(1);
    await writeFile(join(root, 'a.ts'), 'changed\n');
    await runCached(root, [tool], true);
    expect(await runs()).toBe(2);
  });

  test('a failure is not kept, and without the cache every run runs', async () => {
    const root = await repo();
    const failing = await counting('tests', 'exit 1');
    expect((await runCached(root, [failing.tool], true))[0]?.code).toBe(1);
    await runCached(root, [failing.tool], true);
    expect(await failing.runs()).toBe(2);
    const passing = await counting('lint');
    await runCached(root, [passing.tool], false);
    await runCached(root, [passing.tool], false);
    expect(await passing.runs()).toBe(2);
  });

  test('an edit while the tool runs records no pass for the files before it', async () => {
    const root = await repo();
    const { tool, runs } = await counting(
      'tests',
      `echo edited > '${join(root, 'a.ts')}'`,
    );
    await runCached(root, [tool], true);
    await writeFile(join(root, 'a.ts'), 'a\n');
    await runCached(root, [tool], true);
    expect(await runs()).toBe(2);
  });

  test('the shard and the left-out files are part of the key', async () => {
    const root = await repo();
    const { tool, runs } = await counting('tests');
    await runCached(root, [{ ...tool, args: ['--shard=1/2'] }], true);
    await runCached(root, [{ ...tool, args: ['--shard=2/2'] }], true);
    await runCached(
      root,
      [{ ...tool, args: ignoreArgs([], ['x.test.ts']) }],
      true,
    );
    expect(await runs()).toBe(3);
  });
});

describe('ignoreArgs', () => {
  test('nothing to leave out adds no flag', () => {
    expect(ignoreArgs(['fixtures/**'], [])).toEqual([]);
  });

  test.each([[[]], [['--parallel']]])(
    'bun test %p leaves out the bunfig patterns and every skipped file',
    async (mode) => {
      const root = await temp('lf-ignore-args-');
      await writeFile(
        join(root, 'bunfig.toml'),
        '[test]\npathIgnorePatterns = ["fixtures/**"]\n',
      );
      await mkdir(join(root, 'fixtures'));
      const body = "import { test } from 'bun:test';\ntest('t', () => {});\n";
      for (const file of [
        'kept.test.ts',
        'one.test.ts',
        'two.test.ts',
        'fixtures/planted.test.ts',
      ])
        await writeFile(join(root, file), body);
      const run = await exec(
        [
          process.execPath,
          'test',
          ...mode,
          ...ignoreArgs(['fixtures/**'], ['one.test.ts', 'two.test.ts']),
        ],
        { cwd: root },
      );
      expect(run.code).toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain(
        'Ran 1 test across 1 file',
      );
      const none = await exec(
        [
          process.execPath,
          'test',
          ...mode,
          ...ignoreArgs(
            ['fixtures/**'],
            ['kept.test.ts', 'one.test.ts', 'two.test.ts'],
          ),
        ],
        { cwd: root },
      );
      expect(none.code).toBe(0);
    },
  );
});
