import { describe, expect, test } from 'bun:test';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import { changeDiffs } from '../toolchains/runner.ts';
import { growthFindings } from './baseline.ts';
import { checkFixedTests } from './fixed-tests.ts';
import { checkFrozen } from './frozen.ts';
import { checkInterfaces } from './interfaces.ts';
import { checkPromptTdd } from './prompt-tdd.ts';
import { exec, gitFile, gitOutput } from './shared.ts';

const SNAPSHOT = 'routes.snapshot.json';
const FILES = [
  'acceptance/first.spec.ts',
  'skills/one/SKILL.md',
  'docs/specs/one.red.jsonl',
  'package.json',
  SNAPSHOT,
];

async function git(root: string, ...args: string[]): Promise<string> {
  const id = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
  return (await gitOutput(root, [...id, ...args])).trim();
}

async function commit(root: string, text: string): Promise<void> {
  for (const file of FILES) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), text);
  }
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', 'files');
}

/** A branch that changed every file, and a base commit whose tree git cannot read. */
async function brokenBase(): Promise<string> {
  const root = await testTempDir('unreadable-base-');
  await git(root, 'init', '-q', '-b', 'main');
  await commit(root, '{"version":"1.0.0","routes":[]}\n');
  await git(root, 'switch', '-q', '-c', 'feat/x');
  await commit(root, '{"version":"1.0.1","routes":[]}\n');
  const tree = await git(root, 'rev-parse', 'main^{tree}');
  await rm(join(root, '.git/objects', tree.slice(0, 2), tree.slice(2)));
  return root;
}

describe('a base that git cannot read is never "nothing changed"', () => {
  const rules: [string, (root: string) => Promise<unknown>][] = [
    ['frozen', async (root) => checkFrozen(root, {})],
    ['prompt-tdd', async (root) => checkPromptTdd(root, {})],
    ['fixed-tests', async (root) => checkFixedTests(root, {})],
    [
      'interfaces',
      async (root) =>
        checkInterfaces(root, [{ snapshot: SNAPSHOT, kind: 'routes' }], {}),
    ],
    [
      'baseline',
      async (root) =>
        growthFindings(root, { files: { 'a.ts': { 'no-var': 1 } } }, {}),
    ],
    [
      "the change's diffs",
      async (root) =>
        changeDiffs(
          root,
          [{ name: 'app', path: '.', shape: 'rust-wasm', stages: {} }],
          {},
        ),
    ],
  ];
  test.each(rules)('%s', async (_name, run) => {
    expect(run(await brokenBase())).rejects.toThrow(/^git .*failed: /u);
  });
});

describe('a git call that fails is never an empty answer', () => {
  /** A git that fails when its arguments hold `planted`, first on the PATH. */
  async function failingGit(planted: string): Promise<string> {
    const bin = await testTempDir('failing-git-');
    await writeFile(
      join(bin, 'git'),
      `#!/bin/sh\ncase "$*" in *'${planted}'*) echo 'fatal: planted' >&2; exit 128;; esac\nexec '${Bun.which('git') ?? 'git'}' "$@"\n`,
    );
    await chmod(join(bin, 'git'), 0o755);
    return `${bin}:${process.env.PATH ?? ''}`;
  }

  /** A branch with a red record, a changed skill and a new file. */
  async function branch(): Promise<string> {
    const root = await testTempDir('failing-git-repo-');
    await git(root, 'init', '-q', '-b', 'main');
    await commit(root, '{"name":"x"}\n');
    await git(root, 'switch', '-q', '-c', 'feat/x');
    const record = {
      task: 'T1',
      commit: await git(root, 'rev-parse', 'HEAD'),
      runner: 'bun',
      verdict: 'red',
      files: [
        {
          path: 'package.json',
          blob: await git(root, 'hash-object', 'package.json'),
          verdict: 'red',
          support: [],
        },
      ],
      tests: [
        { file: 'package.json', name: 'a', outcome: 'assertion', message: '' },
      ],
    };
    await writeFile(
      join(root, 'docs/specs/two.red.jsonl'),
      `${JSON.stringify(record)}\n`,
    );
    return root;
  }

  test.each([
    [
      'fixed-tests: the changed run configs',
      'diff --name-only',
      "(await import('./fixed-tests.ts')).checkFixedTests(root, {})",
    ],
    [
      'eval: the changed prompts',
      'diff --name-only',
      "(await import('../eval.ts')).selectCases(root, { selectors: [], changed: true }, 'main')",
    ],
    [
      'eval: the new prompts',
      'ls-files --others',
      "(await import('../eval.ts')).selectCases(root, { selectors: [], changed: true }, 'main')",
    ],
    [
      'moved-only: the new files',
      'ls-files --others',
      "(await import('../moved-only.ts')).movedOnly(['--base', 'main'], { log() {}, error() {} }, root)",
    ],
  ])('%s', async (_title, planted, call) => {
    const script = `const root = process.env.REPO; ${call}.then(
      (answer) => console.log('answer', JSON.stringify(answer)),
      (error) => console.log('failed', error.message));`;
    // Both spellings: with and without `-z` behind the subcommand.
    const answers: string[] = [];
    for (const args of [planted, planted.replace(' ', ' -z ')]) {
      const run = await exec([process.execPath, '-e', script], {
        cwd: import.meta.dir,
        env: {
          ...process.env,
          REPO: await branch(),
          PATH: await failingGit(args),
        },
      });
      answers.push(`${run.stdout}${run.stderr}`);
    }
    expect(answers.filter((text) => text.includes('planted'))).toHaveLength(1);
  });
});

describe('gitFile', () => {
  test('tells a file the commit does not have from one it cannot read', async () => {
    const root = await brokenBase();
    expect(await gitFile(root, 'HEAD', 'package.json')).toContain('1.0.1');
    expect(await gitFile(root, 'HEAD', 'none.json')).toBeUndefined();
    expect(gitFile(root, 'main', 'none.json')).rejects.toThrow('failed');
  });
});
