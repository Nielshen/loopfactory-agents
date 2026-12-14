/**
 * The repo a session's working directory belongs to, and the `package.json`
 * scripts of that repo that run a `loopfactory` verb. A worktree counts for
 * the repo it was added from; a directory that no longer exists counts for
 * the nearest existing repo above it, or for `<name>` when it sat in a
 * `<name>.worktrees` folder.
 */
import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { scriptVerb } from './cli-verbs.ts';
import { safeName } from './transcript.ts';

/** The repo name of a working directory outside every repo. */
export const NO_REPO = '(no repo)';

const WORKTREE_GITDIR = /^gitdir:\s*(.+?)\/\.git\/worktrees\/[^/]+\s*$/m;
const WORKTREES_FOLDER = /^(.+)\.worktrees$/;

/** A cached lookup from working directory to repo; one per run. */
export function repoResolver(): RepoResolver {
  const repos = new Map<string, Repo>();
  const scripts = new Map<string, ReadonlyMap<string, string>>();
  const repoOf = (cwd: string): Repo => {
    const known = repos.get(cwd);
    if (known !== undefined) return known;
    const found = findRepo(cwd);
    repos.set(cwd, found);
    return found;
  };
  return {
    repoOf,
    scriptsFor: (cwd) => {
      const { root } = repoOf(cwd);
      if (root === undefined) return new Map();
      const known = scripts.get(root);
      if (known !== undefined) return known;
      const found = verbScripts(root);
      scripts.set(root, found);
      return found;
    },
  };
}

/**
 * The scripts in `<root>/package.json` whose command runs a `loopfactory`
 * verb, or the CLI without one (`CLI_SCRIPT`).
 */
export function verbScripts(root: string): ReadonlyMap<string, string> {
  const scripts = new Map<string, string>();
  const manifest = readJson(join(root, 'package.json'));
  if (!isRecord(manifest) || !isRecord(manifest.scripts)) return scripts;
  for (const [name, command] of Object.entries(manifest.scripts)) {
    if (typeof command !== 'string') continue;
    const verb = scriptVerb(command);
    if (verb !== undefined) scripts.set(name, verb);
  }
  return scripts;
}

function findRepo(cwd: string): Repo {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const name = gitName(dir);
    if (name !== undefined) return { name: safeName(name), root: dir };
    if (dirname(dir) === dir) break;
  }
  const folder = cwd
    .split('/')
    .map((part) => WORKTREES_FOLDER.exec(part)?.[1])
    .find((name) => name !== undefined);
  return { name: folder === undefined ? NO_REPO : safeName(folder) };
}

function gitName(dir: string): string | undefined {
  const git = join(dir, '.git');
  const kind = entryKind(git);
  if (kind === 'directory') return basename(dir);
  if (kind !== 'file') return undefined;
  const pointer = readText(git);
  const main =
    pointer === undefined ? undefined : WORKTREE_GITDIR.exec(pointer);
  return main?.[1] === undefined ? basename(dir) : basename(main[1]);
}

function entryKind(path: string): 'directory' | 'file' | undefined {
  try {
    const entry = statSync(path);
    if (entry.isDirectory()) return 'directory';
    return entry.isFile() ? 'file' : undefined;
  } catch {
    return undefined;
  }
}

function readJson(path: string): unknown {
  const text = readText(path);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface RepoResolver {
  repoOf: (cwd: string) => Repo;
  scriptsFor: (cwd: string) => ReadonlyMap<string, string>;
}

interface Repo {
  name: string;
  /** The directory that holds the `.git` entry, when one was found. */
  root?: string;
}
