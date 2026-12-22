/**
 * The SHA-256 of the plugin tree a release ships (docs/plan/security.md,
 * section 14). The plugin is the whole repo (`"source": "./"`), so the tree
 * is every file of the tagged commit. It is written as a list in
 * `sha256sum` format, one line per file sorted by path, read from git's
 * objects rather than the working tree; `sha256sum -c` checks a checkout
 * against it. The digest of that list is the one number in the release
 * notes, and the list itself is the subject of the artifact attestation.
 */
import { createHash } from 'node:crypto';
import { exec, withoutToken } from '../check/shared.ts';

/** The asset name of the list. */
export const TREE_FILE = 'plugin-tree.sha256';

/** The `sha256sum` list of every file at `ref`, sorted by path. */
export async function treeList(root: string, ref: string): Promise<string> {
  const entries = await treeEntries(root, ref);
  const contents = await blobContents(
    root,
    entries.map((entry) => entry.object),
  );
  return entries
    .map((entry, index) => {
      const content = contents[index];
      if (content === undefined)
        throw new Error(`no content for ${entry.path}`);
      return `${sha256(content)}  ${entry.path}\n`;
    })
    .join('');
}

export function sha256(content: Uint8Array | string): string {
  return createHash('sha256').update(content).digest('hex');
}

async function treeEntries(root: string, ref: string): Promise<TreeEntry[]> {
  const listed = await exec(
    ['git', 'ls-tree', '-r', '-z', '--full-tree', `${ref}^{tree}`],
    { cwd: root },
  );
  if (listed.code !== 0)
    throw new Error(`git ls-tree ${ref} failed: ${listed.stderr.trim()}`);
  const entries = listed.stdout
    .split('\0')
    .filter((line) => line !== '')
    .map((line) => {
      const match = /^(\d{6}) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(line);
      const [, , type, object, path] = match ?? [];
      if (type === undefined || object === undefined || path === undefined)
        throw new Error(`unexpected git ls-tree line: ${line}`);
      if (type !== 'blob')
        throw new Error(
          `${path} is a ${type}, not a file; submodules are not supported`,
        );
      if (path.includes('\n'))
        throw new Error(`a path holds a line break: ${JSON.stringify(path)}`);
      return { object, path };
    });
  return entries.toSorted((a, b) => compareBytes(a.path, b.path));
}

/** The bytes of each blob, in order, from one `git cat-file --batch`. */
async function blobContents(
  root: string,
  objects: readonly string[],
): Promise<Uint8Array[]> {
  const child = Bun.spawn(['git', 'cat-file', '--batch'], {
    cwd: root,
    env: withoutToken(process.env),
    stdin: new TextEncoder().encode(
      objects.map((object) => `${object}\n`).join(''),
    ),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`git cat-file failed: ${err.trim()}`);
  const bytes = new Uint8Array(out);
  const contents: Uint8Array[] = [];
  let offset = 0;
  for (const object of objects) {
    const end = bytes.indexOf(0x0a, offset);
    const header = new TextDecoder().decode(bytes.subarray(offset, end));
    const size = /^([0-9a-f]+) blob (\d+)$/.exec(header);
    if (end < 0 || size?.[1] !== object || size[2] === undefined)
      throw new Error(`git cat-file: unexpected header ${header}`);
    const start = end + 1;
    contents.push(bytes.subarray(start, start + Number(size[2])));
    offset = start + Number(size[2]) + 1;
  }
  return contents;
}

/** Byte order, like `LC_ALL=C sort`, so the list is the same on every machine. */
function compareBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

interface TreeEntry {
  readonly object: string;
  readonly path: string;
}
