/**
 * The host side of `review-external`: read the PR's metadata, fetch its head
 * into a git folder outside the work folder, and check it out without
 * symlinks, hooks, filters or the user's git config. Nothing from the fork
 * runs here.
 *
 * The git folder stays outside the work folder, because the work folder is
 * mounted into the sandbox: a `.git` the fork could write would let it plant
 * a `core.fsmonitor` command that a later `git status` on the host runs.
 */
import {
  chmod,
  mkdir,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { exec, isRecord } from '../check/shared.ts';

/** Reads the PR with `gh`; a string with the reason when that fails. */
export async function ghPullRequest(
  number: number,
  repo: string | undefined,
  cwd: string,
): Promise<PullRequest | string> {
  const result = await exec(
    [
      'gh',
      'pr',
      'view',
      String(number),
      ...(repo === undefined ? [] : ['--repo', repo]),
      '--json',
      'number,title,url,headRefOid,headRefName,baseRefName,isCrossRepository',
    ],
    { cwd },
  );
  if (result.code !== 0)
    return `gh pr view failed: ${result.stderr.trim().split('\n').at(-1) ?? ''}`;
  return (
    parsePullRequest(result.stdout) ?? 'gh pr view returned an unknown shape'
  );
}

export function parsePullRequest(json: string): PullRequest | undefined {
  const data: unknown = JSON.parse(json);
  if (!isRecord(data)) return undefined;
  const { number, title, url, headRefOid, headRefName, baseRefName } = data;
  if (
    typeof number !== 'number' ||
    typeof title !== 'string' ||
    typeof url !== 'string' ||
    typeof headRefOid !== 'string' ||
    typeof headRefName !== 'string' ||
    typeof baseRefName !== 'string'
  )
    return undefined;
  const repoUrl =
    /^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+)\/pull\/\d+$/u.exec(url)?.[1];
  if (repoUrl === undefined || !/^[0-9a-f]{40}$/u.test(headRefOid))
    return undefined;
  return {
    number,
    title,
    headRefOid,
    headRefName,
    baseRefName,
    fetchUrl: `${repoUrl}.git`,
    crossRepository: data.isCrossRepository === true,
  };
}

/**
 * Fetches the PR head and its base into `gitDir` and checks the head out
 * into `workDir`. Refuses when the fetched head is not the commit `gh`
 * reported (the fork pushed in between).
 *
 * Every git command runs without the user's global and system config and
 * with an environment that holds no token, so no filter driver, hook or
 * helper configured there can run on fork content; `info/attributes` turns
 * every attribute-driven conversion off on top. Only the fetch, which reads
 * no fork file, gets the user's credential helpers back, as `-c` options.
 */
export async function fetchPullRequest(
  pr: PullRequest,
  gitDir: string,
  workDir: string,
  options: FetchOptions = {},
): Promise<string | undefined> {
  const env = hostGitEnv();
  const cwd = dirname(gitDir);
  const git = (...args: string[]) =>
    exec(['git', `--git-dir=${gitDir}`, ...args], { cwd, env });
  const init = await exec(['git', 'init', '--quiet', '--bare', gitDir], {
    cwd,
    env,
  });
  if (init.code !== 0) return `git init failed: ${init.stderr.trim()}`;
  const config = [
    ...SAFE_CONFIG,
    [
      'protocol.file.allow',
      options.allowFileProtocol === true ? 'always' : 'never',
    ],
  ] as const;
  for (const [key, value] of config) {
    const set = await git('config', key, value);
    if (set.code !== 0) return `git config ${key} failed`;
  }
  await mkdir(join(gitDir, 'info'), { recursive: true });
  await writeFile(join(gitDir, 'info', 'attributes'), NO_CONVERSIONS);
  const fetched = await git(
    ...(await credentialArgs(cwd)),
    'fetch',
    '--quiet',
    '--no-tags',
    '--no-recurse-submodules',
    pr.fetchUrl,
    `+refs/pull/${pr.number}/head:refs/review/head`,
    `+refs/heads/${pr.baseRefName}:refs/review/base`,
  );
  if (fetched.code !== 0)
    return `git fetch failed: ${fetched.stderr.trim().split('\n').at(-1) ?? ''}`;
  const head = (await git('rev-parse', 'refs/review/head')).stdout.trim();
  if (head !== pr.headRefOid)
    return `the PR head moved: gh reported ${pr.headRefOid}, the fetch gave ${head}; run again`;
  const checkout = await git(
    `--work-tree=${workDir}`,
    'checkout',
    '--quiet',
    '--force',
    '--detach',
    head,
  );
  if (checkout.code !== 0)
    return `git checkout failed: ${checkout.stderr.trim()}`;
  return undefined;
}

/**
 * Removes every symlink under `root` that does not resolve inside it, so a
 * host session that reads the folder never follows one to the maintainer's
 * files. The walk descends only into real directories and never follows a
 * link, so an alias, a loop or a link to `/` cannot lead it outside; each
 * link is judged by where it finally resolves. A folder it may not read
 * (the fork can drop its own permissions) is deleted whole, as it cannot be
 * checked. Never throws: what it cannot read or delete is reported.
 */
export async function removeEscapingLinks(root: string): Promise<LinkSweep> {
  const base = await realpath(root);
  const removed: string[] = [];
  const errors: string[] = [];
  const pending = [''];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    const entries = await readdir(join(base, dir), {
      withFileTypes: true,
    }).catch(async (error: unknown) => {
      const code = errorCode(error);
      if (dir !== '' && (code === 'EACCES' || code === 'EPERM')) {
        const deleted = await deleteUnreadable(join(base, dir));
        if (deleted === undefined) removed.push(`${dir}/ (unreadable folder)`);
        else errors.push(`${dir}: ${deleted}`);
      } else errors.push(`${dir || '.'}: ${code}`);
      return [];
    });
    for (const entry of entries) {
      const rel = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) pending.push(rel);
      if (!entry.isSymbolicLink()) continue;
      const path = join(base, rel);
      const target = await realpath(path).catch(() => undefined);
      if (target !== undefined && isInside(target, base)) continue;
      await rm(path, { force: true }).then(
        () => removed.push(rel),
        (error: unknown) => errors.push(`${rel}: ${errorCode(error)}`),
      );
    }
  }
  return { removed: removed.toSorted(), errors };
}

/**
 * Deletes a folder tree the owner may not read. Deleting needs a listing,
 * and a listing needs the read bit, so each real folder in the tree gets
 * owner-only access (`0700`) just before it is emptied; links are never
 * followed and nothing is kept readable. Returns the error code on failure.
 */
async function deleteUnreadable(path: string): Promise<string | undefined> {
  try {
    await chmod(path, 0o700);
    for (const entry of await readdir(path, { withFileTypes: true }))
      if (entry.isDirectory()) {
        const failed = await deleteUnreadable(join(path, entry.name));
        if (failed !== undefined) return failed;
      }
    await rm(path, { recursive: true, force: true });
    return undefined;
  } catch (error) {
    return errorCode(error);
  }
}

/**
 * The user's credential settings (system and global), passed back to the
 * fetch only; a fork file never reaches a credential helper.
 */
async function credentialArgs(cwd: string): Promise<string[]> {
  const listed = await exec(
    ['git', 'config', '--get-regexp', String.raw`^credential\.`],
    { cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME } },
  );
  if (listed.code !== 0) return [];
  return listed.stdout
    .split('\n')
    .filter((line) => line !== '')
    .flatMap((line) => {
      const space = line.indexOf(' ');
      const key = space === -1 ? line : line.slice(0, space);
      const value = space === -1 ? '' : line.slice(space + 1);
      return ['-c', `${key}=${value}`];
    });
}

/** Basics only, no token; no global or system git config; no LFS, no prompt. */
function hostGitEnv(): Record<string, string> {
  const passed = Object.fromEntries(
    ['PATH', 'HOME', 'TMPDIR', 'USER', 'LANG'].flatMap((key) => {
      const value = process.env[key];
      return value === undefined ? [] : [[key, value]];
    }),
  );
  return {
    ...passed,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_LFS_SKIP_SMUDGE: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
}

function isInside(path: string, dir: string): boolean {
  const rel = relative(dir, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error)
    return String(error.code);
  return error instanceof Error ? error.message : String(error);
}

/** Highest-precedence attributes: no filter, line-ending, ident or encoding conversion. */
const NO_CONVERSIONS = '* -filter -text -eol -ident -working-tree-encoding\n';

/**
 * Git settings of the fetch folder: no symlinks in the checkout (they become
 * plain files holding the target), no hooks, no LFS filter, no fsmonitor,
 * objects checked on fetch, and only HTTPS (the file protocol only for tests).
 */
const SAFE_CONFIG: readonly (readonly [string, string])[] = [
  ['core.symlinks', 'false'],
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['filter.lfs.smudge', ''],
  ['filter.lfs.process', ''],
  ['filter.lfs.required', 'false'],
  ['fetch.fsckObjects', 'true'],
  ['protocol.allow', 'never'],
  ['protocol.https.allow', 'always'],
];

export interface FetchOptions {
  /** Tests fetch from a local bare repo; production fetches over HTTPS only. */
  readonly allowFileProtocol?: boolean;
}

export interface LinkSweep {
  /** Removed links, relative to the root. */
  readonly removed: readonly string[];
  /** Folders or links that could not be read or removed, with the error code. */
  readonly errors: readonly string[];
}

export interface PullRequest {
  readonly number: number;
  /** Foreign text: shown only as data. */
  readonly title: string;
  readonly headRefOid: string;
  /** Foreign text: shown only as data. */
  readonly headRefName: string;
  readonly baseRefName: string;
  /** The base repository over HTTPS; the host's git credentials answer for it. */
  readonly fetchUrl: string;
  readonly crossRepository: boolean;
}
