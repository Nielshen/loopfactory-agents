/**
 * The staged files as they would be committed, copied for a scanner. Read from the index by object id and not from `git diff`, whose
 * text depends on the user's settings and the repo's attributes: colours,
 * path prefixes, `textconv`, an external diff, and "binary files differ" for
 * a `binary` attribute or a NUL byte, each of which can hide a line.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Copies } from './scan-copies.ts';
import { gitPaths, withoutPrivateNames } from './shared.ts';

const SUBMODULE = '160000';

/** Copies every staged file that is not deleted. Throws when git fails. */
export async function copyStagedFiles(
  root: string,
  copies: Copies,
): Promise<void> {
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
    join(copies.dir, 'blobs'),
    files.map(({ id }) => id),
  );
  for (const [index, { path }] of files.entries())
    await copies.add(path, blobs[index] ?? new Uint8Array());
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
