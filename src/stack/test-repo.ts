/**
 * Test helpers for `stack` and `worktree`: a temp git repo with a bare
 * `origin` beside it, and a stub `gh` that records its calls instead of
 * talking to GitHub. Nothing here reaches the network.
 */
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';
import { testPrefix } from '../machine/temp-prefixes.ts';

/** A repo `<root>/app` on `main` with one commit, pushed to `<root>/origin.git`. */
export async function tempRepo(prefix: string): Promise<TempRepo> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), testPrefix(prefix))),
  );
  const repo = join(root, 'app');
  const bin = join(root, 'bin');
  const ghLog = join(root, 'gh-calls');
  await mkdir(repo);
  await mkdir(bin);
  await mkdir(ghLog);
  await writeFile(
    join(bin, 'gh'),
    [
      '#!/bin/sh',
      'n=$(ls "$GH_STUB_LOG" | wc -l | tr -d " ")',
      'printf "%s\\0" "$@" > "$GH_STUB_LOG/$n"',
      'if [ "$2" = list ]; then echo "$GH_STUB_OPEN_PR"; exit 0; fi',
      'c=$(grep -l -a "create" "$GH_STUB_LOG"/* | wc -l | tr -d " ")',
      'echo "https://github.com/example/app/pull/$c"',
      '',
    ].join('\n'),
  );
  await chmod(join(bin, 'gh'), 0o755);
  const env: Record<string, string | undefined> = {
    PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    HOME: root,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
    GH_STUB_LOG: ghLog,
  };
  const run = async (args: readonly string[], cwd = repo): Promise<string> => {
    const result = await exec(['git', ...args], { cwd, env });
    if (result.code !== 0)
      throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  await run(
    [
      'init',
      '--quiet',
      '--bare',
      '--initial-branch=main',
      join(root, 'origin.git'),
    ],
    root,
  );
  await run(['init', '--quiet', '--initial-branch=main']);
  await writeFile(join(repo, 'README.md'), '# app\n');
  await run(['add', '.']);
  await run(['commit', '--quiet', '-m', 'chore: initial commit']);
  await run(['remote', 'add', 'origin', join(root, 'origin.git')]);
  await run(['push', '--quiet', '--set-upstream', 'origin', 'main']);
  return { root, repo, env, git: run, ghCalls: () => ghCalls(ghLog) };
}

async function ghCalls(dir: string): Promise<string[][]> {
  const names = (await readdir(dir)).toSorted((a, b) => Number(a) - Number(b));
  const calls: string[][] = [];
  for (const name of names) {
    const text = await readFile(join(dir, name), 'utf8');
    calls.push(text.split('\0').slice(0, -1));
  }
  return calls;
}

export interface TempRepo {
  readonly root: string;
  readonly repo: string;
  readonly env: Record<string, string | undefined>;
  readonly git: (args: readonly string[], cwd?: string) => Promise<string>;
  readonly ghCalls: () => Promise<string[][]>;
}
