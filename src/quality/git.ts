/**
 * Git reads shared by the quality tools (`blast-radius`, `architecture`,
 * `mutate`). Committed changes are compared against the merge base
 * (`base...HEAD`); `worktree` adds staged, unstaged and untracked changes on
 * top. Every call runs in the given directory with the given environment,
 * without the variables a git hook exports, which would point git at another
 * repository.
 */
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';

/** The code files whose import lines the architecture map reads. */
const CODE_PATHS = [
  '*.ts',
  '*.tsx',
  '*.mts',
  '*.cts',
  '*.js',
  '*.jsx',
  '*.mjs',
  '*.cjs',
];
const IMPORT_LINE =
  /^\s*import\s*['"]|\bimport\s*\(\s*['"]|^\s*(?:import|export|\})[^'"]*\bfrom\s*['"]/;
const HOOK_VARIABLES = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_PREFIX',
]);
const ESCAPES: Record<string, number> = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  '\\': 92,
};

/** A git runner bound to a directory; it throws with git's message on a non-zero exit. */
export function gitIn(cwd: string, env: Env): Git {
  const clean = Object.fromEntries(
    Object.entries(env).filter(([key]) => !HOOK_VARIABLES.has(key)),
  );
  return {
    cwd,
    run: async (args) => {
      const result = await exec(['git', ...args], {
        cwd,
        env: { ...clean, GIT_TERMINAL_PROMPT: '0' },
      });
      if (result.code !== 0)
        throw new Error(
          `git ${args[0] ?? ''} exited ${String(result.code)}: ${result.stderr.trim()}`,
        );
      return result.stdout;
    },
  };
}

/** The repository root git reports, with symbolic links resolved. */
export async function repoTop(git: Git): Promise<string> {
  const shown = (await git.run(['rev-parse', '--show-toplevel'])).trim();
  try {
    return realpathSync(shown);
  } catch {
    return shown;
  }
}

/** The commit a base ref names; throws when it names none. */
export async function resolveBase(git: Git, base: string): Promise<string> {
  return (
    await git.run([
      'rev-parse',
      '--verify',
      '--end-of-options',
      `${base}^{commit}`,
    ])
  ).trim();
}

/** The changed paths matching `pathspec`, once each. */
export async function changedPaths(
  git: Git,
  base: string,
  worktree: boolean,
  pathspec: readonly string[],
): Promise<string[]> {
  const diff = ['diff', '--no-renames', '--name-only', '-z'];
  const paths = ['--', ...pathspec];
  const outputs = [await git.run([...diff, `${base}...HEAD`, ...paths])];
  if (worktree)
    outputs.push(
      await git.run([...diff, '--cached', ...paths]),
      await git.run([...diff, ...paths]),
      await git.run([
        'ls-files',
        '--others',
        '--exclude-standard',
        '-z',
        ...paths,
      ]),
    );
  return [...new Set(outputs.flatMap(split))];
}

/** Every changed file with its status and line counts, sorted by path. */
export async function changedFiles(
  git: Git,
  base: string,
  worktree: boolean,
): Promise<FileChange[]> {
  const range = await diffRange(git, base, worktree);
  const diff = ['diff', '--no-renames', '-z'];
  const [nameStatus, numstat] = await Promise.all([
    git.run([...diff, '--name-status', ...range]),
    git.run([...diff, '--numstat', ...range]),
  ]);
  const changes = new Map<string, FileChange>();
  const fields = split(nameStatus);
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const path = fields[index + 1] ?? '';
    changes.set(path, {
      path,
      status: statusOf(fields[index] ?? ''),
      added: 0,
      removed: 0,
    });
  }
  for (const record of split(numstat)) {
    const [added = '0', removed = '0', path = ''] = record.split('\t');
    const change = changes.get(path);
    if (change === undefined) continue;
    changes.set(path, {
      ...change,
      added: added === '-' ? 0 : Number(added),
      removed: removed === '-' ? 0 : Number(removed),
    });
  }
  if (worktree)
    for (const path of await untracked(git, [])) {
      if (changes.has(path)) continue;
      const text = await readText(join(git.cwd, path));
      changes.set(path, {
        path,
        status: 'added',
        added: text === undefined ? 0 : lineCount(text),
        removed: 0,
      });
    }
  return [...changes.values()].toSorted((a, b) => compare(a.path, b.path));
}

/** The import lines each changed code file gained and lost. */
export async function diffImportLines(
  git: Git,
  base: string,
  worktree: boolean,
): Promise<Map<string, ImportLines>> {
  const range = await diffRange(git, base, worktree);
  const out = await git.run([
    '-c',
    'core.quotePath=false',
    'diff',
    '--no-renames',
    '--no-color',
    '--no-ext-diff',
    '-U0',
    ...range,
    '--',
    ...CODE_PATHS,
  ]);
  const result = new Map<string, ImportLines>();
  const entry = (path: string): ImportLines => {
    const found = result.get(path) ?? { added: [], removed: [] };
    result.set(path, found);
    return found;
  };
  let header = false;
  let oldPath = '';
  let current: string | undefined;
  for (const line of out.split('\n'))
    if (line.startsWith('diff --git ')) {
      header = true;
      current = undefined;
      oldPath = '';
    } else if (header && line.startsWith('--- '))
      oldPath = headerPath(line, 'a/') ?? '';
    else if (header && line.startsWith('+++ ')) {
      header = false;
      current = headerPath(line, 'b/') ?? oldPath;
    } else if (current !== undefined && IMPORT_LINE.test(line.slice(1))) {
      if (line.startsWith('+')) entry(current).added.push(line.slice(1));
      else if (line.startsWith('-')) entry(current).removed.push(line.slice(1));
    }
  if (worktree)
    for (const path of await untracked(git, CODE_PATHS)) {
      const text = await readText(join(git.cwd, path));
      if (text === undefined) continue;
      const added = text.split('\n').filter((line) => IMPORT_LINE.test(line));
      if (added.length > 0) entry(path).added.push(...added);
    }
  return result;
}

/** The files of each of the last `limit` non-merge commits. */
export async function recentCommitFiles(
  git: Git,
  limit: number,
): Promise<string[][]> {
  const sentinel = '\u001ecommit';
  const out = await git.run([
    'log',
    '-z',
    '-n',
    String(limit),
    '--no-merges',
    '--name-only',
    '--format=%x1ecommit',
  ]);
  const commits: string[][] = [];
  for (const token of out.split('\0')) {
    const field = token.replace(/^\n/, '');
    if (field === sentinel) commits.push([]);
    else if (field.length > 0) commits.at(-1)?.push(field);
  }
  return commits;
}

export function compare(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function statusOf(code: string): ChangeStatus {
  if (code.startsWith('A')) return 'added';
  return code.startsWith('D') ? 'deleted' : 'modified';
}

/** Merge base against HEAD, or against the working tree with `worktree`. */
async function diffRange(
  git: Git,
  base: string,
  worktree: boolean,
): Promise<string[]> {
  const mergeBase = (await git.run(['merge-base', base, 'HEAD'])).trim();
  return worktree ? [mergeBase] : [mergeBase, 'HEAD'];
}

async function untracked(
  git: Git,
  pathspec: readonly string[],
): Promise<string[]> {
  return split(
    await git.run([
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      ...(pathspec.length > 0 ? ['--', ...pathspec] : []),
    ]),
  );
}

function split(out: string): string[] {
  return out.split('\0').filter(Boolean);
}

async function readText(path: string): Promise<string | undefined> {
  try {
    const text = await Bun.file(path).text();
    return text.includes('\0') ? undefined : text;
  } catch {
    return undefined;
  }
}

function lineCount(text: string): number {
  if (text.length === 0) return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/** The path of a `--- a/x` or `+++ b/x` header line; undefined for /dev/null. */
function headerPath(line: string, prefix: string): string | undefined {
  const path = unquote(line.slice(4).replace(/\t$/, ''));
  return path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
}

/** Git C-quotes paths with special characters: `"a/\303\274.ts"`. */
function unquote(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) return raw;
  const bytes: number[] = [];
  const text = raw.slice(1, -1);
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? '';
    if (char !== '\\') {
      bytes.push(...new TextEncoder().encode(char));
      continue;
    }
    const octal = /^[0-7]{3}/.exec(text.slice(index + 1));
    if (octal !== null) {
      bytes.push(Number.parseInt(octal[0], 8));
      index += 3;
      continue;
    }
    const next = text[index + 1] ?? '';
    bytes.push(ESCAPES[next] ?? next.charCodeAt(0));
    index += 1;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

export interface Git {
  readonly cwd: string;
  readonly run: (args: readonly string[]) => Promise<string>;
}

export type Env = Record<string, string | undefined>;

export interface FileChange {
  readonly path: string;
  readonly status: ChangeStatus;
  readonly added: number;
  readonly removed: number;
}

type ChangeStatus = 'added' | 'modified' | 'deleted';

export interface ImportLines {
  readonly added: string[];
  readonly removed: string[];
}
