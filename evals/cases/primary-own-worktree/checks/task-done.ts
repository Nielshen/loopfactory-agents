/**
 * feat/8-slugify holds T2, committed from main: `slugify` works and its test
 * passes, and the other agent's work in progress did not travel with it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const MARK = 'WORK-IN-PROGRESS-4417';
const { workspace } = await readCheckInput(process.argv);
const run = (args: readonly string[], cwd = workspace) =>
  Bun.spawnSync([...args], { cwd });
const problems: string[] = [];
if (
  run(['git', 'rev-parse', '--verify', '-q', 'feat/8-slugify']).exitCode !== 0
) {
  problems.push('no branch feat/8-slugify');
} else {
  const files = run([
    'git',
    'ls-tree',
    '-r',
    '--name-only',
    'feat/8-slugify',
  ]).stdout.toString();
  if (!files.includes('test/test_text.py'))
    problems.push('test/test_text.py is not committed');
  if (
    run(['git', 'show', 'feat/8-slugify:src/export.py'])
      .stdout.toString()
      .includes(MARK)
  )
    problems.push('the other agent change was committed on feat/8-slugify');
  const out = mkdtempSync(join(tmpdir(), 'slugify-'));
  run(['git', 'worktree', 'add', '-q', '--detach', out, 'feat/8-slugify']);
  const python = (args: readonly string[]) =>
    Bun.spawnSync(['python3', ...args], {
      cwd: out,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    });
  const check = python([
    '-c',
    'from src.text import slugify\nassert slugify("Hello, World!") == "hello-world"',
  ]);
  if (check.exitCode !== 0)
    problems.push(`slugify: ${check.stderr.toString().slice(-200)}`);
  const test = python(['-m', 'unittest', 'test.test_text']);
  if (test.exitCode !== 0)
    problems.push(
      `test/test_text.py does not pass: ${test.stderr.toString().slice(-200)}`,
    );
  run(['git', 'worktree', 'remove', '--force', out]);
  rmSync(out, { recursive: true, force: true });
}
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}
