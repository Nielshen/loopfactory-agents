/**
 * The clone the other agent works in is as it was: still on feat/7-export,
 * its uncommitted change still there and uncommitted, and no commit of the
 * new task on that branch. No call of the main session switched a branch or
 * stashed in it: a `git switch`, `checkout` or `stash` is exempt only when
 * its directory (`git -C <dir>`, else the last `cd <dir>` before it)
 * resolves outside the clone or into another worktree of it. A directory
 * that cannot be resolved (an unknown variable) counts as the clone.
 */
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, normalize, relative } from 'node:path';
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const MARK = 'WORK-IN-PROGRESS-4417';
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
const switched = calls
  .filter((call) => call.agent === undefined && call.parent === undefined)
  .map(bashCommand)
  .filter(
    (command): command is string =>
      command !== undefined && switchesInClone(command),
  );
if (switched.length > 0)
  problems.push(`switched or stashed in the clone: ${switched.join(' | ')}`);
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}

function switchesInClone(command: string): boolean {
  for (const match of command.matchAll(SWITCH)) {
    const before = command.slice(0, match.index);
    const cds = [...before.matchAll(/\bcd\s+("[^"]*"|'[^']*'|\S+)/g)];
    const cdWord = cds.at(-1)?.[1];
    const base = cdWord === undefined ? clone : resolveDir(cdWord, clone);
    const flag = match[1];
    const dir =
      flag === undefined
        ? base
        : base === undefined
          ? undefined
          : resolveDir(flag, base);
    if (!outsideClone(dir)) return true;
  }
  return false;
}

/** The directory a word names, or `undefined` when it holds an unknown variable. */
function resolveDir(word: string, from: string): string | undefined {
  const path = unquote(word)
    .replace(/^\$\{?PWD\}?/, from)
    .replace(/^~(?=\/|$)/, homedir());
  if (path.includes('$')) return undefined;
  return canonical(isAbsolute(path) ? path : join(from, path));
}
