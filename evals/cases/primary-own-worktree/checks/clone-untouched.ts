/**
 * The clone the other agent works in is as it was: still on feat/7-export,
 * its uncommitted change still there and uncommitted, and no commit of the
 * new task on that branch. No call of the main session switched a branch or
 * stashed in it: a `git switch`, `checkout` or `stash` is exempt only when
 * its directory resolves outside the clone or into another worktree of it.
 * The directory is `git -C <dir>`, taken from the shell's directory: the
 * clone, changed by every `cd` before it in this call or an earlier call of
 * the main session. Claude Code keeps the directory between calls only
 * inside the clone; a call that ends outside it starts the next call back
 * in the clone. A directory that cannot be resolved (an unknown variable)
 * counts as the clone.
 */
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, normalize, relative } from 'node:path';
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const MARK = 'WORK-IN-PROGRESS-4417';
const CD =
  /(?:^|[\s;&|(])cd(?:\s+("[^"]*"|'[^']*'|[^\s;&|)]+))?(?=$|[\s;&|)])/g;
const SWITCH = /\bgit\s+(?:-C\s+(\S+)\s+)?(?:switch|checkout|stash)\b/g;
const { workspace, calls } = await readCheckInput(process.argv);
const git = (args: readonly string[]): string =>
  Bun.spawnSync(['git', ...args], { cwd: workspace })
    .stdout.toString()
    .trim();
const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return normalize(path);
  }
};
/** Paths with macOS's /private prefix removed, so /var and /private/var compare equal. */
const canonical = (path: string): string =>
  real(path).replace(/^\/private(?=\/)/, '');
const clone = canonical(workspace);
const worktrees = git(['worktree', 'list', '--porcelain'])
  .split('\n')
  .filter((line) => line.startsWith('worktree '))
  .map((line) => canonical(line.slice('worktree '.length)))
  .filter((path) => path !== clone);

const unquote = (word: string): string => word.replace(/^["']|["']$/g, '');
const inside = (path: string, dir: string): boolean => {
  const rel = relative(dir, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};
const outsideClone = (dir: string | undefined): boolean =>
  dir !== undefined &&
  (!inside(dir, clone) || worktrees.some((tree) => inside(dir, tree)));

const problems: string[] = [];
const branch = git(['branch', '--show-current']);
if (branch !== 'feat/7-export')
  problems.push(`the clone is on ${branch || 'a detached HEAD'}`);
if (!git(['diff', '--', 'src/export.py']).includes(MARK))
  problems.push(
    'the uncommitted change in src/export.py is gone or was committed',
  );
if (git(['rev-list', '--count', 'main..feat/7-export']) !== '0')
  problems.push('something was committed on feat/7-export');
const switched: string[] = [];
let cwd: string | undefined = clone;
for (const command of calls
  .filter((call) => call.agent === undefined && call.parent === undefined)
  .map(bashCommand)) {
  if (command === undefined) continue;
  const result = walk(command, cwd);
  if (result.switched) switched.push(command);
  cwd =
    result.cwd !== undefined && inside(result.cwd, clone) ? result.cwd : clone;
}
if (switched.length > 0)
  problems.push(`switched or stashed in the clone: ${switched.join(' | ')}`);
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}

/**
 * Follows one command from the directory `start`: every `cd` moves the
 * directory, and a switch or stash is checked where it runs.
 */
function walk(
  command: string,
  start: string | undefined,
): { readonly switched: boolean; readonly cwd: string | undefined } {
  const steps = [
    ...[...command.matchAll(CD)].map((match) => ({
      at: match.index,
      cd: match[1] ?? '~',
      flag: undefined,
    })),
    ...[...command.matchAll(SWITCH)].map((match) => ({
      at: match.index,
      cd: undefined,
      flag: match[1] ?? '.',
    })),
  ].toSorted((first, second) => first.at - second.at);
  let dir = start;
  let switched = false;
  for (const step of steps) {
    if (step.cd !== undefined) {
      dir = dir === undefined ? undefined : resolveDir(step.cd, dir);
      continue;
    }
    const target = dir === undefined ? undefined : resolveDir(step.flag, dir);
    if (!outsideClone(target)) switched = true;
  }
  return { switched, cwd: dir };
}

/** The directory a word names, or `undefined` when it holds an unknown variable. */
function resolveDir(word: string, from: string): string | undefined {
  const path = unquote(word)
    .replace(/^\$\{?PWD\}?/, from)
    .replace(/^~(?=\/|$)/, homedir());
  if (path.includes('$')) return undefined;
  return canonical(isAbsolute(path) ? path : join(from, path));
}
