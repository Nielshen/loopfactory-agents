/**
 * `loopfactory blast-radius` (docs/plan/build/step-13-quality-tools.md): the
 * dependency impact of a change. It walks the importers of the changed
 * TypeScript files, read from source and bounded, so the figure is stable and
 * reproducible; `code-review` runs it before it states a risk.
 *
 *   loopfactory blast-radius [--worktree] [--base <ref> | <ref>]
 *
 * Compares against `origin/main` unless a base is given; a stacked PR passes
 * its parent branch. `--worktree` adds staged, unstaged and untracked files.
 * Prints JSON: changed source files, changed build files, direct and
 * transitive dependents, depth, the number of files with a computed dynamic
 * import (their imports cannot be followed) and a risk of `Low`, `Medium` or
 * `High`. A deleted or renamed module counts the files that still import
 * it. A changed build file (`package.json`, `tsconfig`, a lockfile,
 * `bunfig.toml`) can change how every module resolves: the risk is `High`.
 *
 * Exit codes: 0 the figure is printed; 1 it could not be computed (the risk
 * is `Unavailable` on stderr, never `Low`).
 */
import { join } from 'node:path';
import {
  checkWorkspaceLinks,
  deletedImporters,
} from './blast-radius/deleted.ts';
import type { Io } from './check.ts';
import { buildImportGraph } from './import-graph.ts';
import {
  changedPaths,
  compare,
  gitIn,
  repoTop,
  resolveBase,
} from './quality/git.ts';
import type { Env } from './quality/git.ts';

const USAGE =
  'usage: loopfactory blast-radius [--worktree] [--base <ref> | <ref>]';
const MAX_DEPTH = 10;
const SOURCE_FILES = [
  '*.ts',
  '*.tsx',
  '*.mts',
  '*.cts',
  '*.js',
  '*.jsx',
  '*.mjs',
  '*.cjs',
];
/** Files that change how every module resolves or builds: a change to one is High. */
const BUILD_FILES = [
  'package.json',
  '**/package.json',
  'tsconfig*.json',
  '**/tsconfig*.json',
  'jsconfig*.json',
  '**/jsconfig*.json',
  'bunfig.toml',
  '**/bunfig.toml',
  'bun.lock',
  'bun.lockb',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
];

export async function blastRadiusCommand(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
): Promise<number> {
  try {
    const options = parseBlastArgs(args);
    if (options === undefined) throw new Error(USAGE);
    const git = gitIn(await repoTop(gitIn(cwd, env)), env);
    const base = await resolveBase(git, options.base);
    const changed = await changedPaths(
      git,
      base,
      options.worktree,
      SOURCE_FILES,
    );
    const buildFiles = await changedPaths(
      git,
      base,
      options.worktree,
      BUILD_FILES,
    );
    const graph = await buildImportGraph(git.cwd);
    await checkWorkspaceLinks(git.cwd, graph.unresolved);
    // Without --worktree only committed files count, as importers too.
    const untracked = new Set(
      options.worktree
        ? []
        : (
            await git.run(['ls-files', '-z', '--others', '--exclude-standard'])
          ).split('\0'),
    );
    const deleted: string[] = [];
    for (const path of changed)
      if (!(await Bun.file(join(git.cwd, path)).exists())) deleted.push(path);
    const stale = await deletedImporters(git, deleted, graph.unresolved);
    const radius = blastRadius(changed, (files) =>
      [
        ...new Set([
          ...graph.importersOf(files),
          ...files.flatMap((file) => [...(stale.get(file) ?? [])]),
        ]),
      ]
        .filter((file) => !untracked.has(file))
        .toSorted(compare),
    );
    io.log(
      JSON.stringify(
        {
          changedFiles: changed.length,
          buildFiles: buildFiles.length,
          directDependents: radius.direct,
          transitiveDependents: radius.transitive,
          impactDepth: radius.depth,
          unfollowedImporters: graph.opaque.length,
          risk: buildFiles.length > 0 ? 'High' : radius.risk,
        },
        undefined,
        2,
      ),
    );
    return 0;
  } catch (error) {
    io.error(
      JSON.stringify(
        {
          risk: 'Unavailable',
          error: error instanceof Error ? error.message : String(error),
        },
        undefined,
        2,
      ),
    );
    return 1;
  }
}

export function parseBlastArgs(
  args: readonly string[],
): BlastOptions | undefined {
  const rest = [...args];
  const worktree = rest[0] === '--worktree';
  if (worktree) rest.shift();
  if (rest[0] === '--base') {
    if (rest.length !== 2 || rest[1] === undefined || rest[1].startsWith('-'))
      return undefined;
    rest.shift();
  }
  if (rest.length > 1 || rest[0]?.startsWith('-') === true) return undefined;
  return { worktree, base: rest[0] ?? 'origin/main' };
}

/** Walks the importers of `files` level by level, at most `maxDepth` levels. */
export function blastRadius(
  files: readonly string[],
  importersOf: (files: readonly string[]) => readonly string[],
  maxDepth = MAX_DEPTH,
): BlastRadius {
  let frontier: readonly string[] = files;
  let direct = 0;
  let depth = 0;
  const seen = new Set(files);
  for (let level = 0; frontier.length > 0 && level < maxDepth; level += 1) {
    const next = importersOf(frontier).filter((file) => !seen.has(file));
    if (level === 0) direct = next.length;
    for (const file of next) seen.add(file);
    if (next.length > 0) depth = level + 1;
    frontier = next;
  }
  const transitive = seen.size - files.length;
  return { direct, transitive, depth, risk: riskOf(transitive, depth) };
}

function riskOf(dependents: number, depth: number): Risk {
  if (dependents === 0) return 'Low';
  if (dependents <= 2 && depth <= 1) return 'Medium';
  return 'High';
}

export interface BlastRadius {
  readonly direct: number;
  readonly transitive: number;
  readonly depth: number;
  readonly risk: Risk;
}

type Risk = 'Low' | 'Medium' | 'High';

interface BlastOptions {
  readonly worktree: boolean;
  readonly base: string;
}
