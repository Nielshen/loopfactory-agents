/**
 * `loopfactory moved-only` (spec 4.4): proves that a branch only moved
 * top-level declarations. Every file changed against the merge base with the
 * base branch, untracked files included, is checked: a source file that was
 * added, deleted or changed type is a problem; a modified one goes through
 * the "only moved" comparison; other files are listed as unchecked.
 *
 *   loopfactory moved-only [--base <branch>] [--strict]   default base: origin/main
 *
 * With `--strict`, a changed file that is not source code is a problem too,
 * except `lint-baseline.json`, which the step-down fixer updates.
 *
 * Exit codes: 0 only moves; 1 a problem; 2 usage error.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Io } from './check.ts';
import { exec } from './check/shared.ts';
import { compareMoved, firstLine } from './items.ts';

const USAGE = 'usage: loopfactory moved-only [--base <branch>] [--strict]';
const BASELINE_FILE = 'lint-baseline.json';
const SOURCE = /\.[cm]?[jt]sx?$/;

export async function movedOnly(
  args: readonly string[],
  io: Io,
  root = process.cwd(),
): Promise<number> {
  const options = parseArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const base = options.base;
  const mergeBase = await exec(['git', 'merge-base', 'HEAD', base], {
    cwd: root,
  });
  if (mergeBase.code !== 0) {
    io.error(
      `moved-only: no merge base with ${base}: ${mergeBase.stderr.trim()}`,
    );
    return 2;
  }
  const commit = mergeBase.stdout.trim();
  const changes = await changedFiles(root, commit);
  let problems = 0;
  let checked = 0;
  for (const { status, file } of changes) {
    if (!SOURCE.test(file)) {
      if (options.strict && file !== BASELINE_FILE) {
        problems += 1;
        io.log(`PROBLEM    ${file}: not source code (--strict)`);
      } else io.log(`unchecked  ${file}`);
      continue;
    }
    checked += 1;
    if (status !== 'M') {
      problems += 1;
      io.log(
        `PROBLEM    ${file}: ${STATUS_NAMES[status] ?? `status ${status}`}`,
      );
      continue;
    }
    const before = await exec(['git', 'show', `${commit}:${file}`], {
      cwd: root,
    });
    const comparison = compareMoved(
      file,
      before.stdout,
      await readFile(join(root, file), 'utf8'),
    );
    if (comparison.problems.length > 0) {
      problems += 1;
      io.log(`PROBLEM    ${file}: ${comparison.problems.join('; ')}`);
    } else
      io.log(
        `moved      ${file}: ${comparison.moved.map((item) => item.name ?? firstLine(item)).join(', ') || 'nothing'}`,
      );
  }
  io.log(
    `${checked} source files checked, ${problems} with problems, ${changes.length - checked} unchecked`,
  );
  return problems === 0 ? 0 : 1;
}

function parseArgs(
  args: readonly string[],
): { base: string; strict: boolean } | undefined {
  let base = 'origin/main';
  let strict = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--strict') strict = true;
    else if (arg === '--base' && (args[index + 1] ?? '') !== '') {
      base = args[index + 1] ?? base;
      index += 1;
    } else return undefined;
  }
  return { base, strict };
}

const STATUS_NAMES: Record<string, string> = {
  A: 'added',
  D: 'deleted',
  T: 'changed type',
  U: 'unmerged',
};

/** Files changed since `commit` in the working tree, untracked ones as added. */
async function changedFiles(
  root: string,
  commit: string,
): Promise<{ status: string; file: string }[]> {
  const diff = await exec(
    ['git', 'diff', '--name-status', '--no-renames', '-z', commit],
    { cwd: root },
  );
  if (diff.code !== 0)
    throw new Error(`git diff failed: ${diff.stderr.trim()}`);
  const fields = diff.stdout.split('\0').filter((field) => field !== '');
  const changes: { status: string; file: string }[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2)
    changes.push({
      status: (fields[index] ?? '').charAt(0),
      file: fields[index + 1] ?? '',
    });
  const untracked = await exec(
    ['git', 'ls-files', '--others', '--exclude-standard', '-z'],
    { cwd: root },
  );
  for (const file of untracked.stdout.split('\0'))
    if (file !== '') changes.push({ status: 'A', file });
  return changes.toSorted((a, b) => a.file.localeCompare(b.file));
}
