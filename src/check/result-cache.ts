/**
 * The result cache of `loopfactory check`: lint, format, types and tests
 * that passed on the same files are not run again. The key of a tool is the
 * content of every file git sees (tracked, staged, changed and untracked,
 * not ignored), the tool's arguments, the harness version, the Bun version
 * and the platform. Rules always run: they read the branch, the pull
 * request and the private names, which the files do not hold. Only passes
 * are kept; a failure runs again. A pass is kept only when the files have the
 * same key after the tool as before it (`runCached` in `src/check.ts`): an
 * edit during the run records nothing. An edit that is undone before the
 * tool ends goes unseen, so the pass then stands for files the tool may have
 * read half-changed.
 *
 * The cache lives in the repo's git directory (`.git/loopfactory/`, shared
 * by its worktrees, never tracked or scanned). `--no-cache` runs every tool.
 * What a key misses: ignored files a tool reads (`node_modules` that no
 * longer match the lockfile, a locally linked harness), changes inside a
 * submodule, and a test that reads the clock or the network; `--no-cache`
 * covers them.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from './shared.ts';

const FORMAT = 1;
/** Passing keys kept; the oldest go first. */
const KEEP = 500;

/** `<git common dir>/loopfactory`, for the result cache; undefined outside git. */
export async function stateDir(root: string): Promise<string | undefined> {
  const found = await exec(
    ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'],
    { cwd: root },
  );
  const dir = found.stdout.trim();
  return found.code === 0 && dir !== '' ? join(dir, 'loopfactory') : undefined;
}

/**
 * The test times file of the worktree (`bun test --timings`): in its own git
 * directory, as two worktrees would write one file at once. A file Bun
 * cannot read is removed first, since Bun fails on it and never rewrites it.
 */
export async function timingsFile(root: string): Promise<string | undefined> {
  const found = await exec(
    ['git', 'rev-parse', '--path-format=absolute', '--git-dir'],
    { cwd: root },
  );
  const gitDir = found.stdout.trim();
  if (found.code !== 0 || gitDir === '') return undefined;
  const dir = join(gitDir, 'loopfactory');
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'test-timings.json');
  const text = await readFile(file, 'utf8').catch(() => undefined);
  if (text !== undefined && !validTimings(text))
    await rm(file, { force: true });
  return file;
}

function validTimings(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'version' in parsed &&
      typeof parsed.version === 'number' &&
      'files' in parsed &&
      typeof parsed.files === 'object' &&
      parsed.files !== null
    );
  } catch {
    return false;
  }
}

/** The content key of the files git sees under `root`; undefined outside git. */
export async function filesKey(root: string): Promise<string | undefined> {
  const [staged, dirty, untracked] = await Promise.all([
    exec(['git', 'ls-files', '-z', '--stage'], { cwd: root }),
    exec(['git', 'diff', '-z', '--name-only', '--relative'], { cwd: root }),
    exec(['git', 'ls-files', '-z', '--others', '--exclude-standard'], {
      cwd: root,
    }),
  ]);
  if (staged.code !== 0 || dirty.code !== 0 || untracked.code !== 0)
    return undefined;
  const entries = new Map<string, string>();
  for (const line of split(staged.stdout)) {
    const tab = line.indexOf('\t');
    // `<mode> <blob> <stage>\t<path>`; the stage is dropped, so staging keeps the key.
    const [mode = '', blob = ''] = line.slice(0, tab).split(' ');
    entries.set(line.slice(tab + 1), `${mode} ${blob}`);
  }
  const read = [
    ...new Set([...split(dirty.stdout), ...split(untracked.stdout)]),
  ];
  const hashed = await Promise.all(
    read.map(
      async (path) => [path, await contentId(join(root, path))] as const,
    ),
  );
  for (const [path, id] of hashed) entries.set(path, id);
  const hash = createHash('sha256');
  for (const path of [...entries.keys()].toSorted())
    hash.update(`${path}\0${entries.get(path) ?? ''}\n`);
  return hash.digest('hex');
}

/** The key of one tool run on the files of `files`. */
export function toolKey(
  files: string,
  tool: string,
  args: readonly string[],
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        FORMAT,
        files,
        tool,
        args,
        HARNESS_VERSION,
        Bun.version,
        process.platform,
        process.arch,
      ]),
    )
    .digest('hex');
}

/** Whether a run with `key` passed before. */
export async function passedBefore(dir: string, key: string): Promise<boolean> {
  return stat(join(dir, 'check-cache', key)).then(
    () => true,
    () => false,
  );
}

/**
 * The output a run with `key` passed with, kept for a step that shows its
 * output on a pass (a `warn` run's lint findings); undefined when it did not pass.
 */
export async function passedOutput(
  dir: string,
  key: string,
): Promise<string | undefined> {
  return readFile(join(dir, 'check-cache', key), 'utf8').catch(() => undefined);
}

/** Records a passing run with the output to show again; keeps the newest `KEEP` keys. */
export async function recordPass(
  dir: string,
  key: string,
  output = '',
): Promise<void> {
  const cache = join(dir, 'check-cache');
  await mkdir(cache, { recursive: true });
  await writeFile(join(cache, key), output);
  const names = await readdir(cache);
  if (names.length <= KEEP) return;
  const dated = await Promise.all(
    names.map(async (name) => ({
      name,
      time:
        (await stat(join(cache, name)).catch(() => undefined))?.mtimeMs ?? 0,
    })),
  );
  dated.sort((left, right) => left.time - right.time);
  await Promise.all(
    dated
      .slice(0, names.length - KEEP)
      .map(({ name }) => rm(join(cache, name), { force: true })),
  );
}

/** A file's entry as `git ls-files --stage` gives it once staged: mode and blob id. */
async function contentId(path: string): Promise<string> {
  const info = await lstat(path).catch(() => undefined);
  if (info === undefined) return 'deleted';
  if (info.isSymbolicLink())
    return `120000 ${blobId(Buffer.from(await readlink(path)))}`;
  if (!info.isFile()) return 'other';
  const mode = (info.mode & 0o111) === 0 ? '100644' : '100755';
  return `${mode} ${blobId(await readFile(path))}`;
}

/** Git's (SHA-1) blob id; a SHA-256 repo only gets other keys, never a false match. */
function blobId(bytes: Uint8Array): string {
  return createHash('sha1')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex');
}

function split(text: string): string[] {
  return text.split('\0').filter((part) => part !== '');
}

const HARNESS_VERSION: string = (() => {
  const manifest: unknown = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  );
  return typeof manifest === 'object' &&
    manifest !== null &&
    'version' in manifest &&
    typeof manifest.version === 'string'
    ? manifest.version
    : 'unknown';
})();
