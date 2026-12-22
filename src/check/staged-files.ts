/**
 * The staged files as they would be committed, written to a directory for a
 * scanner. Read from the index by object id and not from `git diff`, whose
 * text depends on the user's settings and the repo's attributes: colours,
 * path prefixes, `textconv`, an external diff, and "binary files differ" for
 * a `binary` attribute or a NUL byte, each of which can hide a line.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gitPaths, withoutPrivateNames } from './shared.ts';

const SUBMODULE = '160000';

/**
 * Writes every staged file that is not deleted into a directory below `dir`,
 * under its path below `root`, and returns that directory. Throws when git
 * fails or when two names are one on this disk.
 */
export async function writeStagedFiles(
  root: string,
  dir: string,
): Promise<string> {
  const fields = await gitPaths(root, [
    'diff',
    '--staged',
    '--raw',
    '--no-abbrev',
    '--no-renames',
    '--diff-filter=d',
    '--relative',
  ]);
  const files: { id: string; path: string }[] = [];
  for (let index = 0; index < fields.length; index += 2) {
    const [, mode = '', , id = ''] = (fields[index] ?? '').split(' ');
    const path = fields[index + 1] ?? '';
    if (mode !== SUBMODULE) files.push({ id, path });
  }
  const blobs = await readBlobs(
    root,
    join(dir, 'blobs'),
    files.map(({ id }) => id),
  );
  const written = join(dir, 'files');
  await mkdir(written);
  for (const [index, { path }] of files.entries()) {
    const target = join(written, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, blobs[index] ?? '', { flag: 'wx' });
  }
  return written;
}

/** The bytes of each object, through one `git cat-file --batch` that writes to `output`. */
async function readBlobs(
  root: string,
  output: string,
  ids: readonly string[],
): Promise<Uint8Array[]> {
  const child = Bun.spawn(['git', 'cat-file', '--batch'], {
    cwd: root,
    env: withoutPrivateNames(process.env),
    stdin: new TextEncoder().encode(ids.map((id) => `${id}\n`).join('')),
    stdout: Bun.file(output),
    stderr: 'ignore',
  });
  if ((await child.exited) !== 0) throw new Error('git cat-file failed');
  const bytes = await readFile(output);
  let at = 0;
  return ids.map((id) => {
    const end = bytes.indexOf('\n', at);
    const [found, type, size] = bytes.toString('utf8', at, end).split(' ');
    if (found !== id || type !== 'blob')
      throw new Error(`git cat-file cannot read ${id}`);
    const start = end + 1;
    at = start + Number(size) + 1;
    return bytes.subarray(start, at - 1);
  });
}
