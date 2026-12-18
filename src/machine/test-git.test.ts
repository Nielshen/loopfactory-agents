import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';
import { fixtureRepo } from '../quality/test-repo.ts';
import { withoutGitMaintenance } from './test-git.ts';
import { testTempDir } from './test-temp.ts';

const SETTINGS = { 'maintenance.auto': 'false', 'gc.auto': '0' };

test('the settings go after the GIT_CONFIG entries an env has', () => {
  expect(withoutGitMaintenance({ PATH: '/bin' })).toEqual({
    PATH: '/bin',
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'maintenance.auto',
    GIT_CONFIG_VALUE_0: 'false',
    GIT_CONFIG_KEY_1: 'gc.auto',
    GIT_CONFIG_VALUE_1: '0',
  });
  expect(
    withoutGitMaintenance({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'url.file:///x/.insteadOf',
      GIT_CONFIG_VALUE_0: 'https://github.com/',
    }),
  ).toMatchObject({
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: 'url.file:///x/.insteadOf',
    GIT_CONFIG_KEY_1: 'maintenance.auto',
    GIT_CONFIG_KEY_2: 'gc.auto',
  });
});

test('git in a test reads them, from the preload and from fixtureRepo', async () => {
  const repo = await fixtureRepo('test-git-config-');
  for (const env of [process.env, repo.env])
    for (const [key, value] of Object.entries(SETTINGS)) {
      const read = await exec(['git', 'config', '--get', key], {
        cwd: repo.root,
        env,
      });
      expect(read.stdout.trim()).toBe(value);
    }
});

test('a commit in a test starts no git maintenance, which would outlive it', async () => {
  const repo = await fixtureRepo('test-git-commit-');
  const traces = await testTempDir('test-git-trace-');
  const commit = async (
    name: string,
    env: Record<string, string | undefined>,
  ): Promise<string> => {
    const trace = join(traces, name);
    const result = await exec(
      [
        'git',
        '-c',
        'core.hooksPath=/dev/null',
        'commit',
        '--quiet',
        '--allow-empty',
        '-m',
        name,
      ],
      { cwd: repo.root, env: { ...env, GIT_TRACE: trace } },
    );
    expect(result.code).toBe(0);
    return readFile(trace, 'utf8');
  };
  const settings = /^GIT_CONFIG_(?:COUNT|KEY_|VALUE_)/;
  const bare = Object.fromEntries(
    Object.entries(repo.env).filter(([key]) => !settings.test(key)),
  );
  const identity = Object.fromEntries(
    Object.entries(repo.env).filter(([key]) =>
      /^GIT_(?:AUTHOR|COMMITTER)_/.test(key),
    ),
  );
  // The control: without the settings, git starts it (git 2.29 and later).
  expect(await commit('bare', bare)).toContain('maintenance run --auto');
  expect(await commit('fixture', repo.env)).not.toContain('maintenance run');
  // process.env carries the preload's settings; the rest keeps it hermetic.
  const inherited = {
    ...process.env,
    ...identity,
    HOME: repo.root,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  expect(await commit('inherited', inherited)).not.toContain('maintenance run');
});
