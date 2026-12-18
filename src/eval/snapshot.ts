/**
 * Fixed copies of what a live run reads (docs/plan/evals.md, section 9.1): the plugin at
 * the text's source and the case with `evals/lib`, taken once before the
 * run, so a record's hashes name exactly what ran, whatever changes in the
 * working tree while the runs take minutes.
 */
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { exec, repoFiles } from '../check/shared.ts';
import type { Source } from './targets.ts';

/**
 * Copies every file under `prefixes` at `source` into `dest`, at the same
 * relative paths: at a commit from git, in the working tree the tracked and
 * untracked files git does not ignore.
 */
export async function snapshot(
  root: string,
  source: Source,
  prefixes: readonly string[],
  dest: string,
): Promise<void> {
  await mkdir(dest, { recursive: true });
  if (source.kind === 'worktree') {
    const files = (await repoFiles(root)).filter((path) =>
      prefixes.some(
        (prefix) => path === prefix || path.startsWith(`${prefix}/`),
      ),
    );
    for (const path of files) {
      await mkdir(dirname(join(dest, path)), { recursive: true });
      await copyFile(join(root, path), join(dest, path));
    }
    return;
  }
  const listed = await exec(
    ['git', 'ls-tree', '--name-only', source.commit, '--', ...prefixes],
    { cwd: root },
  );
  const paths = listed.stdout.split('\n').filter((path) => path !== '');
  if (paths.length === 0) return;
  // Beside `dest`, not in it: the archive must not land in the snapshot.
  const archive = `${dest}.tar`;
  try {
    const archived = await exec(
      [
        'git',
        'archive',
        '--format=tar',
        '-o',
        archive,
        source.commit,
        '--',
        ...paths,
      ],
      { cwd: root },
    );
    if (archived.code !== 0)
      throw new Error(`git archive failed: ${archived.stderr.trim()}`);
    const unpacked = await exec(['tar', '-xf', archive, '-C', dest], {
      cwd: root,
    });
    if (unpacked.code !== 0)
      throw new Error(`tar failed: ${unpacked.stderr.trim()}`);
  } finally {
    await rm(archive, { force: true });
  }
}
