/**
 * The files a test leans on besides itself, bound with it by its red record
 * (docs/plan/tdd-loop.md, section 7, step 4): its snapshot file
 * `__snapshots__/<name>.snap` (bound even when absent, so creating it with
 * `bun test -u` counts as a change), and the test support files it imports
 * from the repo (helpers, fixtures, mocks: `isTestSupport`), followed through
 * their own imports. Code under test is never bound: the implementer changes
 * it. Files a test reads at run time without importing them are not seen.
 */
import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { isTestSupport, normalize } from './classify.ts';

const CODE = /\.[cm]?[jt]sx?$/;

export async function supportFiles(
  root: string,
  testFile: string,
): Promise<string[]> {
  const roots = [root, await realpath(root)];
  const found = new Set<string>([snapshotFile(testFile)]);
  const seen = new Set<string>([testFile]);
  const queue = [testFile];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const path of await localImports(roots, next)) {
      if (seen.has(path) || !isTestSupport(path)) continue;
      seen.add(path);
      found.add(path);
      if (CODE.test(path)) queue.push(path);
    }
  }
  return [...found].toSorted();
}

export function snapshotFile(testFile: string): string {
  const dir = dirname(testFile);
  return normalize(
    join(dir === '.' ? '' : dir, '__snapshots__', `${basename(testFile)}.snap`),
  );
}

/** Repo files a source file imports, resolved the way Bun resolves them; packages are left out. */
async function localImports(
  roots: readonly string[],
  file: string,
): Promise<string[]> {
  const root = roots[0] ?? '.';
  let source: string;
  try {
    source = await readFile(join(root, file), 'utf8');
  } catch {
    return [];
  }
  let specifiers: string[];
  try {
    specifiers = new Bun.Transpiler({ loader: 'tsx' })
      .scanImports(source)
      .map((entry) => entry.path);
  } catch {
    return [];
  }
  const paths: string[] = [];
  for (const specifier of specifiers) {
    let resolved: string;
    try {
      resolved = Bun.resolveSync(specifier, join(root, dirname(file)));
    } catch {
      continue;
    }
    if (!isAbsolute(resolved)) continue;
    const path = roots
      .map((base) => normalize(relative(base, resolved)))
      .find((candidate) => !candidate.startsWith('../'));
    if (path === undefined || path.split('/').includes('node_modules'))
      continue;
    paths.push(path);
  }
  return paths;
}
