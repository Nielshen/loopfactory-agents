import { describe, expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import { changeDiffs } from '../toolchains/runner.ts';
import { growthFindings } from './baseline.ts';
import { checkFixedTests } from './fixed-tests.ts';
import { checkFrozen } from './frozen.ts';
import { checkInterfaces } from './interfaces.ts';
import { checkPromptTdd } from './prompt-tdd.ts';
import { gitFile, gitOutput } from './shared.ts';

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

describe('gitFile', () => {
  test('tells a file the commit does not have from one it cannot read', async () => {
    const root = await brokenBase();
    expect(await gitFile(root, 'HEAD', 'package.json')).toContain('1.0.1');
    expect(await gitFile(root, 'HEAD', 'none.json')).toBeUndefined();
    expect(gitFile(root, 'main', 'none.json')).rejects.toThrow('failed');
  });
});
