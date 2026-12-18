/**
 * Test helpers for the quality tools: a temp git repo on `main` with write
 * and commit helpers, and an output capture. Nothing here reaches the
 * network.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Io } from '../check.ts';
import { exec } from '../check/shared.ts';
import { testPrefix } from '../machine/temp-prefixes.ts';

const made: string[] = [];

/** A git repo with `files` committed on `main`. */
export async function fixtureRepo(
  prefix: string,
  files: Readonly<Record<string, string>> = {},
): Promise<FixtureRepo> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), testPrefix(prefix))),
  );
  made.push(root);
  const env: Record<string, string | undefined> = {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: process.env.TMPDIR,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
  };
  const git = async (...args: string[]): Promise<string> => {
    const result = await exec(
      ['git', '-c', 'core.hooksPath=/dev/null', ...args],
      {
        cwd: root,
        env,
      },
    );
    if (result.code !== 0)
      throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const write = async (
    more: Readonly<Record<string, string>>,
  ): Promise<void> => {
    for (const [path, text] of Object.entries(more)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
  };
  const commit = async (
    message: string,
    more: Readonly<Record<string, string>>,
  ): Promise<void> => {
    await write(more);
    await git('add', '-A');
    await git('commit', '--quiet', '-m', message);
  };
  await git('init', '--quiet', '--initial-branch=main');
  await commit('chore: fixture base', {
    '.gitignore': 'node_modules/\n',
    ...files,
  });
  return { root, env, git, write, commit };
}

/** Removes every repo `fixtureRepo` made; call it in `afterAll`. */
export async function removeFixtures(): Promise<void> {
  await Promise.all(
    made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
}

export function capture(): Captured {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { log: (line) => out.push(line), error: (line) => err.push(line) },
    out,
    err,
  };
}

export interface FixtureRepo {
  readonly root: string;
  readonly env: Record<string, string | undefined>;
  readonly git: (...args: string[]) => Promise<string>;
  readonly write: (files: Readonly<Record<string, string>>) => Promise<void>;
  readonly commit: (
    message: string,
    files: Readonly<Record<string, string>>,
  ) => Promise<void>;
}

export interface Captured {
  readonly io: Io;
  readonly out: string[];
  readonly err: string[];
}
